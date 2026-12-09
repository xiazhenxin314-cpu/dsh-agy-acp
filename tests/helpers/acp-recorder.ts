/** Native ACP recorder fixture, released-format validators, and real token accounting. */
import assert from 'node:assert/strict'
import type { PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { KNOWN_SESSION_EVENT_TYPES, Session, SessionId, validateSessionLog } from '@deepseek-ai/dsh-session'
import { createAcpTurnRecorder } from '../../lib/host/journal/journal.js'
import { artifactOf, loadPinnedFormatValidators, loadPinnedTurnUsage, type TurnTokenUsage } from './pinned-dsh.ts'

export const validators = await loadPinnedFormatValidators()
const tokenUsage = await loadPinnedTurnUsage()

export interface LiveFrame {
  readonly type: 'start' | 'chunk' | 'end'
  readonly attemptId: unknown
  readonly revision: number
  readonly index?: number
  readonly outcome?: { readonly kind: string; readonly eventType?: string; readonly seq?: number }
}

interface Harness {
  readonly session: Session
  readonly recorder: ReturnType<typeof createAcpTurnRecorder>
  readonly frames: LiveFrame[]
  /** Agent-scoped notifications the recorder published, in order. */
  readonly events: Array<{ readonly name: string; readonly payload: Record<string, unknown> }>
}

export interface StoredEvent { readonly type: string; readonly data: any; readonly seq: number }

export function makeSession(name: string): Session {
  const id = SessionId(name)
  // The durable V4 header always carries delegationDepth; a released artifact requires it.
  return Session.create(id, undefined, {
    version: 4,
    id,
    createdAt: Date.now(),
    isSeeded: false,
    delegationDepth: 0,
  } as never)
}

export function harness(name: string, turn = 1, overrides: Record<string, unknown> = {}): Harness {
  const session = makeSession(name)
  const frames: LiveFrame[] = []
  const events: Array<{ readonly name: string; readonly payload: Record<string, unknown> }> = []
  const agent = {
    id: session.id,
    session,
    ctx: {
      emit: (name: string, payload: Record<string, unknown> & { frame?: LiveFrame }) => {
        events.push({ name, payload })
        if (payload.frame !== undefined) frames.push(payload.frame)
      },
    },
  }
  const ctx = { logger: { warn: () => {} } }
  let revision = 0
  let attempt = 0
  const recorder = createAcpTurnRecorder({
    ctx,
    agent,
    session,
    dshSessionId: String(session.id),
    turn,
    firstStep: 1,
    modelId: 'gemini-3-pro',
    nextRevision: () => { revision += 1; return revision },
    nextAttempt: () => { attempt += 1; return attempt },
    ...overrides,
  } as never)
  return { session, recorder, frames, events }
}

/** A later turn reusing the same session after the driver released its allocators. */
export function reuse(h: Harness, turn: number): ReturnType<typeof createAcpTurnRecorder> {
  let revision = 0
  let attempt = 0
  return createAcpTurnRecorder({
    ctx: { logger: { warn: () => {} } },
    agent: { id: h.session.id, session: h.session, ctx: { emit: (_name: string, payload: { frame: LiveFrame }) => h.frames.push(payload.frame) } },
    session: h.session,
    dshSessionId: String(h.session.id),
    turn,
    firstStep: 1,
    modelId: 'gemini-3-pro',
    nextRevision: () => { revision += 1; return revision },
    nextAttempt: () => { attempt += 1; return attempt },
  } as never)
}

export function prompt(text = 'do the task'): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

export function textUpdate(text: string, thought = false): SessionUpdate {
  return {
    sessionUpdate: thought ? 'agent_thought_chunk' : 'agent_message_chunk',
    content: { type: 'text', text },
  } as SessionUpdate
}

export function toolCall(toolCallId: string, title: string, kind: string, rawInput: unknown, status = 'pending'): SessionUpdate {
  return { sessionUpdate: 'tool_call', toolCallId, title, kind, status, rawInput } as SessionUpdate
}

export function toolStatus(toolCallId: string, status: string, extra: Record<string, unknown> = {}): SessionUpdate {
  return { sessionUpdate: 'tool_call_update', toolCallId, status, ...extra } as SessionUpdate
}

export function usageUpdate(used: number, size: number): SessionUpdate {
  return { sessionUpdate: 'usage_update', used, size } as SessionUpdate
}

/** A response with every token bucket reported by the peer. */
export const EXACT_USAGE = {
  inputTokens: 1_200,
  outputTokens: 350,
  cachedReadTokens: 800,
  cachedWriteTokens: 100,
  thoughtTokens: 50,
  totalTokens: 2_450,
}

export function endTurn(usage: Record<string, unknown> | null = EXACT_USAGE): PromptResponse {
  return { stopReason: 'end_turn', ...(usage === null ? {} : { usage }) } as PromptResponse
}


/** Every step holds at most one assistant/message and ends only after its own calls. */
function assertStepInvariants(events: readonly StoredEvent[], options: { readonly openTail?: boolean } = {}): void {
  let turn: number | null = null
  let step: number | null = null
  let nextStep = 1
  let messagesInStep = 0
  const advertised = new Set<string>()
  const started = new Set<string>()
  for (const event of events) {
    const data = event.data as Record<string, unknown>
    if (event.type === 'turn/start') {
      assert.equal(turn, null, 'turn/start inside an open turn')
      turn = data.turn as number
      nextStep = 1
      continue
    }
    if (event.type === 'step/start') {
      assert.equal(step, null, 'step/start inside an open step')
      assert.equal(data.step, nextStep, 'step numbers must be sequential')
      step = nextStep
      messagesInStep = 0
      advertised.clear()
      started.clear()
      continue
    }
    if (event.type === 'step/end') {
      assert.equal(data.step, step, 'step/end must close the open step')
      assert.ok(messagesInStep <= 1, `step ${String(step)} holds ${messagesInStep} assistant messages`)
      assert.equal(started.size, 0, `step ${String(step)} ends with unresolved tool calls`)
      step = null
      nextStep += 1
      continue
    }
    if (event.type === 'turn/end') {
      assert.equal(step, null, 'turn/end while a step is open')
      turn = null
      continue
    }
    if (event.type === 'assistant/message') {
      assert.equal(data.step, step, 'assistant/message outside its step')
      messagesInStep += 1
      assert.ok(messagesInStep <= 1, `step ${String(step)} holds more than one assistant/message`)
      for (const block of data.message.content as Array<Record<string, unknown>>) {
        if (block.type === 'tool-call') advertised.add(block.id as string)
      }
      continue
    }
    if (event.type === 'tool/call') {
      assert.equal(data.step, step, 'tool/call outside its step')
      assert.ok(advertised.has(data.callId as string), `tool/call ${String(data.callId)} was not advertised`)
      started.add(data.callId as string)
      continue
    }
    if (event.type === 'tool/result') {
      const callId = (data.message as { toolCallId: string }).toolCallId
      assert.ok(started.has(callId), `tool/result ${callId} before its tool/call`)
      started.delete(callId)
    }
  }
  if (options.openTail !== true) assert.equal(turn, null, 'the turn never closed')
}

/** Validate one session with all three pinned released-format validators. */
export function validateReleased(session: Session, options: { readonly openTail?: boolean } = {}): readonly StoredEvent[] {
  const artifact = artifactOf(session)
  validateSessionLog(artifact.header as never, artifact.events as never, artifact.inheritedEventCount)
  validators.restoreReleasedV4Artifact(artifact, KNOWN_SESSION_EVENT_TYPES)
  validators.assertReleasedV4Relationships(artifact, KNOWN_SESSION_EVENT_TYPES)
  // Plugin records (telemetry) are durable but not native V4 lifecycle events.
  const events = ((artifact.events as unknown) as readonly StoredEvent[]).filter((event) => !event.type.startsWith('plugin:'))
  assertStepInvariants(events, options)
  return events
}

export const kindsOf = (events: readonly { type: string; data: unknown }[]): string[] => events.map((event) => {
  const step = (event.data as { step?: unknown } | undefined)?.step
  return typeof step === 'number' ? `${event.type}:${step}` : event.type
})

export const messagesOf = (events: readonly StoredEvent[]): Array<Record<string, unknown>> => events
  .filter((event) => event.type === 'assistant/message')
  .map((event) => event.data as Record<string, unknown>)

export const resultsOf = (events: readonly StoredEvent[]): Array<Record<string, any>> => events
  .filter((event) => event.type === 'tool/result')
  .map((event) => event.data as Record<string, any>)

/** The real native accounting of one turn's durable events. */
export function exactUsage(session: Session): TurnTokenUsage | undefined {
  return tokenUsage.deriveTurnTokenUsage(session.snapshotEvents())
}

/** Assert the pinned native derivation discloses exactly the peer's prompt usage. */
export function assertExactUsage(session: Session): void {
  assert.deepEqual(exactUsage(session), {
    uncachedInputTokens: 1_200,
    outputTokens: 350,
    totalTokens: 2_450,
    cacheReadTokens: 800,
    cacheWriteTokens: 100,
    reasoningTokens: 50,
    routes: [{ provider: 'agy-acp', model: 'gemini-3-pro' }],
  })
}

/** Assistant rows the transcript actually renders (an accounting-only message is invisible). */
export function assertResponseTotalsWithUnknownSteps(session: Session): void {
  const usage = messagesOf(session.snapshotEvents()).map(message => message.usage).filter(value => value !== undefined)
  assert.deepEqual(usage, [{
    inputTokens: 1200, outputTokens: 350, totalTokens: 2450,
    cacheReadTokens: 800, cacheWriteTokens: 100, reasoningTokens: 50,
  }])
  assert.equal(exactUsage(session), undefined, 'DSH does not call a turn fully metered when some steps are unknown')
}

/** Assistant rows the transcript actually renders (an accounting-only message is invisible). */
export function assistantTranscript(session: Session): Array<{ content: readonly unknown[] }> {
  return session.deriveMessages().filter((message) => message.role === 'assistant')
}
