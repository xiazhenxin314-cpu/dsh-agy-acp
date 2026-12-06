/**
 * Canonical DSH V4 history for one ACP prompt, verified with the pinned released
 * format validators: every tool/call is advertised by an assistant/message
 * tool-call block first, unknown or abandoned calls settle as explicit failures,
 * cancelled visible prefixes stay interrupted, and live frames are dense and
 * settle only with a real committed Session seq.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk'
import { createAssistantMessage, createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { KNOWN_SESSION_EVENT_TYPES, Session, SessionId, validateSessionLog } from '@deepseek-ai/dsh-session'
import { createAcpTurnRecorder } from '../../lib/host/driver/driver-stream.js'
import { isTurnLeftOpen } from '../../lib/host/driver/driver-native-events.js'
import { planFailedTail } from '../../lib/host/driver/driver-failed-tail.js'
import { artifactOf, loadPinnedFormatValidators } from '../helpers/pinned-dsh.ts'

const require = createRequire(import.meta.url)
const controllerRoot = dirname(require.resolve('@deepseek-ai/dsh-api-session-controller/package.json'))
const controllerModule = await import(
  pathToFileURL(join(controllerRoot, 'lib/types/assistant-stream.js')).href,
) as {
  SessionAssistantStreamAccumulator: new () => {
    accept(frame: unknown, durableCursor: unknown): void
    snapshot(): { revision: number; activeAttempt?: { attemptId: unknown; nextIndex: number } }
  }
}

const validators = await loadPinnedFormatValidators()

interface LiveFrame {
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

function makeSession(name: string): Session {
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

function harness(name: string, turn = 1, overrides: Record<string, unknown> = {}): Harness {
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
function reuse(h: Harness, turn: number): ReturnType<typeof createAcpTurnRecorder> {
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

function prompt(text = 'do the task'): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

function textUpdate(text: string, thought = false): SessionUpdate {
  return {
    sessionUpdate: thought ? 'agent_thought_chunk' : 'agent_message_chunk',
    content: { type: 'text', text },
  } as SessionUpdate
}

function toolCall(toolCallId: string, title: string, kind: string, rawInput: unknown): SessionUpdate {
  return { sessionUpdate: 'tool_call', toolCallId, title, kind, status: 'pending', rawInput } as SessionUpdate
}

function toolStatus(toolCallId: string, status: string, extra: Record<string, unknown> = {}): SessionUpdate {
  return { sessionUpdate: 'tool_call_update', toolCallId, status, ...extra } as SessionUpdate
}

function validateReleased(session: Session): readonly { type: string; data: unknown; seq: number }[] {
  const artifact = artifactOf(session)
  validateSessionLog(artifact.header as never, artifact.events as never, artifact.inheritedEventCount)
  validators.restoreReleasedV4Artifact(artifact, KNOWN_SESSION_EVENT_TYPES)
  validators.assertReleasedV4Relationships(artifact, KNOWN_SESSION_EVENT_TYPES)
  return (artifact.events as unknown) as readonly { type: string; data: unknown; seq: number }[]
}

const kindsOf = (events: readonly { type: string; data: unknown }[]): string[] => events.map((event) => {
  const step = (event.data as { step?: unknown } | undefined)?.step
  return typeof step === 'number' ? `${event.type}:${step}` : event.type
})

describe('ACP turn recorder native V4 history', () => {
  it('advertises every batch call first, then tool calls, results, and one step', () => {
    const h = harness('canonical')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Thinking about it.', true))
    h.recorder.handleUpdate(textUpdate('Reading the file.'))
    h.recorder.handleUpdate(toolCall('tc-read', 'Read a.txt', 'read', { path: 'a.txt' }))
    h.recorder.handleUpdate(toolCall('tc-run', 'Run echo', 'execute', { command: 'echo hi' }))
    // The first tool-call update closes the lazy batch: one assistant message, then both calls.
    h.recorder.handleUpdate(toolStatus('tc-read', 'in_progress'))
    h.recorder.handleUpdate(toolStatus('tc-read', 'completed', {
      rawOutput: 'file body',
      content: [{ type: 'content', content: { type: 'text', text: 'file body' } }],
    }))
    // Duplicate terminal updates are sticky and settle nothing twice.
    h.recorder.handleUpdate(toolStatus('tc-read', 'completed', { rawOutput: 'file body' }))
    h.recorder.handleUpdate(textUpdate('All done.'))
    h.recorder.handleUpdate({ sessionUpdate: 'usage_update', used: 1200, size: 128000 } as SessionUpdate)
    h.recorder.completeTurn({ stopReason: 'end_turn' } as PromptResponse, { startedAt: Date.now() })

    const events = validateReleased(h.session)
    assert.deepEqual(kindsOf(events), [
      'turn/start', 'step/start:1', 'user/message',
      'assistant/message:1', 'tool/call:1', 'tool/call:1', 'tool/result:1',
      'assistant/message:1', 'tool/result:1', 'step/end:1', 'turn/end',
    ])

    const assistants = events.filter((event) => event.type === 'assistant/message')
      .map((event) => event.data as { message: { content: { type: string; id?: string; name?: string; arguments?: string; text?: string }[] }; usage?: { inputTokens: number }; stream: unknown[] })
    assert.equal(assistants.length, 2)
    assert.deepEqual(assistants[0].message.content.map((block) => block.type), ['reasoning', 'text', 'tool-call', 'tool-call'])
    const calls = events.filter((event) => event.type === 'tool/call')
      .map((event) => event.data as { callId: string; name: string; arguments: string })
    assert.deepEqual(
      calls.map((call) => [call.callId, call.name, call.arguments]),
      assistants[0].message.content.slice(2).map((block) => [block.id, block.name, block.arguments]),
    )
    assert.ok(assistants[0].stream.length > 0)
    assert.equal(assistants[1].message.content[0].text, 'All done.')
    assert.equal(assistants[1].usage?.inputTokens, 1200)

    const results = events.filter((event) => event.type === 'tool/result')
      .map((event) => event.data as { message: { isError?: boolean; content: { text: string }[] }; error?: { code: string } })
    assert.equal(results.length, 2)
    const failed = results.filter((result) => result.message.isError === true)
    assert.equal(failed.length, 1)
    assert.equal(failed[0].error?.code, 'ACP_TOOL_UNREPORTED')
    assert.ok(results.find((result) => result.message.isError !== true)?.message.content[0].text.includes('file body'))
    assert.deepEqual((events.at(-1)?.data as { reason: unknown }).reason, { kind: 'completed' })
  })

  it('never reports an unreported or abandoned tool call as completed', () => {
    const h = harness('missing-update')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Running a tool.'))
    h.recorder.handleUpdate(toolCall('tc-orphan', 'Read b.txt', 'read', { path: 'b.txt' }))
    h.recorder.handleUpdate(toolStatus('tc-orphan', 'in_progress'))
    h.recorder.completeTurn({ stopReason: 'end_turn' } as PromptResponse)

    const events = validateReleased(h.session)
    const results = events.filter((event) => event.type === 'tool/result')
      .map((event) => event.data as { message: { isError?: boolean; content: { text: string }[] }; error?: { code: string } })
    assert.equal(results.length, 1)
    assert.equal(results[0].message.isError, true)
    assert.equal(results[0].error?.code, 'ACP_TOOL_UNREPORTED')
    assert.match(results[0].message.content[0].text, /without reporting this tool call/)
    assert.equal(events.filter((event) => event.type === 'tool/call').length, 1)
  })
  it('keeps a cancelled visible prefix interrupted and drops undispatched calls', () => {
    const h = harness('cancel-prefix')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Considering the request.', true))
    h.recorder.handleUpdate(textUpdate('Partial answer'))
    // This call is never advertised because the batch never closed.
    h.recorder.handleUpdate(toolCall('tc-undispatched', 'Read x', 'read', { path: 'x' }))
    h.recorder.completeTurn({ stopReason: 'cancelled' } as PromptResponse, { aborted: true })

    const events = validateReleased(h.session)
    assert.deepEqual(kindsOf(events), [
      'turn/start', 'step/start:1', 'user/message', 'assistant/message:1', 'step/end:1', 'turn/end',
    ])
    const message = events[3].data as {
      interrupted?: boolean
      message: { content: { type: string; text?: string }[] }
      stream: unknown[]
    }
    assert.equal(message.interrupted, true)
    assert.deepEqual(
      message.message.content.map((block) => [block.type, block.text]),
      [['reasoning', 'Considering the request.'], ['text', 'Partial answer']],
    )
    assert.ok(message.stream.length > 0)
    assert.equal(events.some((event) => event.type === 'tool/call'), false)
    assert.deepEqual((events.at(-1)?.data as { reason: unknown }).reason, { kind: 'aborted', reason: { kind: 'user' } })
  })

  it('settles an advertised call as a failed result when the turn is cancelled', () => {
    const h = harness('cancel-after-batch')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Calling the tool.'))
    h.recorder.handleUpdate(toolCall('tc-live', 'Read a', 'read', { path: 'a' }))
    h.recorder.handleUpdate(toolStatus('tc-live', 'in_progress'))
    h.recorder.completeTurn({ stopReason: 'cancelled' } as PromptResponse, { aborted: true })

    const events = validateReleased(h.session)
    const results = events.filter((event) => event.type === 'tool/result')
      .map((event) => event.data as { message: { isError?: boolean }; error?: { code: string } })
    assert.equal(results.length, 1)
    assert.equal(results[0].message.isError, true)
    assert.equal(results[0].error?.code, 'ACP_TOOL_ABORTED')
    assert.equal(events.filter((event) => event.type === 'assistant/message').length, 1)
    assert.deepEqual((events.at(-1)?.data as { reason: unknown }).reason, { kind: 'aborted', reason: { kind: 'user' } })
  })

  it('rejects the old tool/call-before-assistant/message order with the pinned validator', () => {
    const session = makeSession('old-order')
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('user/message', prompt(), { surfaceOp: 'append' })
    session.append('tool/call', { turn: 1, step: 1, callId: 'x', name: 'read', arguments: '{}' })
    session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: createAssistantMessage({
        content: [{ type: 'tool-call', id: 'x', name: 'read', arguments: '{}' }],
        source: { provider: 'agy-acp', model: 'gemini-3-pro' },
      }),
      stream: [],
    }, { surfaceOp: 'append' })
    const artifact = artifactOf(session)
    assert.throws(
      () => validators.restoreReleasedV4Artifact(artifact, KNOWN_SESSION_EVENT_TYPES),
      /tool\/call x has no advertised tool lifecycle/,
    )
    assert.throws(
      () => validators.assertReleasedV4Relationships(artifact, KNOWN_SESSION_EVENT_TYPES),
      /tool\/call x has no advertised tool lifecycle/,
    )
  })

  it('publishes dense live frames and resets its revision allocator on release', async () => {
    const h = harness('live-frames')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Hi '))
    h.recorder.handleUpdate(textUpdate('there'))
    h.recorder.completeTurn({ stopReason: 'end_turn' } as PromptResponse)

    assert.equal(h.frames[0].type, 'start')
    assert.equal(h.frames[0].revision, 1)
    assert.equal(String(h.frames[0].attemptId), 'live-frames:1')
    const chunks = h.frames.filter((frame) => frame.type === 'chunk')
    assert.deepEqual(chunks.map((frame) => frame.revision), [2, 3])
    assert.deepEqual(chunks.map((frame) => frame.index), [0, 1])
    const end = h.frames.at(-1)
    assert.equal(end?.type, 'end')
    assert.equal(end?.revision, 4)
    assert.equal(end?.index, 2)

    // The committed seq is the real Session seq of the appended assistant message.
    const assistant = h.session.snapshotEvents().find((event) => event.type === 'assistant/message')
    assert.ok(assistant !== undefined)
    assert.equal(end?.outcome?.kind, 'committed')
    assert.equal(end?.outcome?.eventType, 'assistant/message')
    assert.equal(end?.outcome?.seq, assistant.seq)
    assert.notEqual(end?.outcome?.seq, 0)

    // The real reconnecting follower accepts the dense frames without losing the attempt.
    const accumulator = new controllerModule.SessionAssistantStreamAccumulator()
    let cursor: unknown = 0
    for (const frame of h.frames) {
      accumulator.accept(frame, cursor)
      cursor = h.session.seq
    }
    assert.equal(accumulator.snapshot().revision, 4)
    assert.equal(accumulator.snapshot().activeAttempt, undefined)

    // Driver releaseSession clears the allocators; the follower resets on revision 1.
    const filled = h.frames.length
    const second = reuse(h, 2)
    second.startTurn(prompt('second turn'))
    const secondStart = h.frames[filled]
    assert.equal(secondStart.type, 'start')
    assert.equal(secondStart.revision, 1)
    assert.equal(String(secondStart.attemptId), 'live-frames:1')
    accumulator.accept(secondStart, h.session.seq)
    const afterReset = accumulator.snapshot()
    assert.equal(afterReset.revision, 1)
    assert.equal(afterReset.activeAttempt?.attemptId, secondStart.attemptId)
    assert.equal(afterReset.activeAttempt?.nextIndex, 0)
  })

  it('throws after closing a failed turn validly when the assistant message cannot commit', () => {
    const real = makeSession('append-failure')
    const frames: LiveFrame[] = []
    let revision = 0
    const failingSession = {
      append(type: string, data: unknown, options?: { surfaceOp?: 'append' }) {
        if (type === 'assistant/message') throw new Error('append boom')
        return options === undefined ? real.append(type as never, data as never) : real.append(type as never, data as never, options as never)
      },
    }
    const recorder = createAcpTurnRecorder({
      ctx: { logger: { warn: () => {} } },
      agent: { id: real.id, session: real, ctx: { emit: (_name: string, payload: { frame: LiveFrame }) => frames.push(payload.frame) } },
      session: failingSession,
      dshSessionId: String(real.id),
      turn: 1,
      firstStep: 1,
      modelId: 'gemini-3-pro',
      nextRevision: () => { revision += 1; return revision },
      nextAttempt: () => 1,
    } as never)
    recorder.startTurn(prompt())
    recorder.handleUpdate(textUpdate('x'))
    assert.throws(() => recorder.completeTurn({ stopReason: 'end_turn' } as PromptResponse), /append boom/)
    const end = frames.at(-1)
    assert.equal(end?.type, 'end')
    assert.deepEqual(end?.outcome, { kind: 'abandoned' })
    assert.equal(frames.some((frame) => frame.outcome?.kind === 'committed'), false)
    // The batch never landed, so no call is unresolved: step/end and the one error
    // turn/end are legal, and the pinned reader accepts the closed turn.
    const events = validateReleased(real)
    assert.deepEqual(kindsOf(events), [
      'turn/start', 'step/start:1', 'user/message', 'step/end:1', 'turn/end',
    ])
    const reason = events.at(-1)?.data as { reason: { kind?: string; error?: { code?: string; message?: string } } }
    assert.equal(reason.reason.kind, 'error')
    assert.equal(reason.reason.error?.code, 'ACP_APPEND_FAILED')
    assert.equal(reason.reason.error?.message, 'Antigravity turn events could not be persisted.')
    // A failed append whose event never committed and whose turn then closed validly
    // leaves a healthy session: there is no open tail to remember.
    assert.equal(isTurnLeftOpen(failingSession), false)
  })

  it('leaves the tail open when a failed tool result append leaves its call unresolved', () => {
    const real = makeSession('result-append-failure')
    const frames: LiveFrame[] = []
    let revision = 0
    let failedOnce = false
    const failingSession = {
      append(type: string, data: unknown, options?: { surfaceOp?: 'append' }) {
        if (type === 'tool/result' && !failedOnce) {
          failedOnce = true
          throw new Error('result append boom')
        }
        return options === undefined
          ? real.append(type as never, data as never)
          : real.append(type as never, data as never, options as never)
      },
    }
    const recorder = createAcpTurnRecorder({
      ctx: { logger: { warn: () => {} } },
      agent: { id: real.id, session: real, ctx: { emit: (_name: string, payload: { frame: LiveFrame }) => frames.push(payload.frame) } },
      session: failingSession,
      dshSessionId: String(real.id),
      turn: 1,
      firstStep: 1,
      modelId: 'gemini-3-pro',
      nextRevision: () => { revision += 1; return revision },
      nextAttempt: () => 1,
    } as never)
    recorder.startTurn(prompt())
    recorder.handleUpdate(textUpdate('Calling the tool.'))
    recorder.handleUpdate(toolCall('tc-retry', 'Read a', 'read', { path: 'a' }))
    recorder.handleUpdate(toolStatus('tc-retry', 'in_progress'))
    assert.throws(
      () => recorder.handleUpdate(toolStatus('tc-retry', 'completed', { rawOutput: 'body' })),
      /result append boom/,
    )
    // The failed append must not settle the call, and after it no further event may be
    // fabricated: a step/end with that call still open would be rejected by the pinned
    // reader, so the whole tail is left open instead.
    assert.throws(
      () => recorder.completeTurn({ stopReason: 'end_turn' } as PromptResponse),
      /result append boom/,
    )
    const events = validateReleased(real)
    assert.deepEqual(kindsOf(events), [
      'turn/start', 'step/start:1', 'user/message', 'assistant/message:1', 'tool/call:1',
    ])
    assert.equal(events.some((event) => event.type === 'tool/result'), false)
    assert.equal(events.some((event) => event.type === 'step/end'), false)
    assert.equal(events.some((event) => event.type === 'turn/end'), false)
    assert.equal(isTurnLeftOpen(failingSession), true)
  })

  it('leaves the tail open instead of fabricating turn/end when a batch tool/call append fails', () => {
    const real = makeSession('batch-append-failure')
    let toolCalls = 0
    const failingSession = {
      append(type: string, data: unknown, options?: { surfaceOp?: 'append' }) {
        // The assistant message already advertises BOTH calls; the second tool/call
        // append fails, so everything after it never reaches the log.
        if (type === 'tool/call' && ++toolCalls === 2) throw new Error('tool/call append boom')
        return options === undefined
          ? real.append(type as never, data as never)
          : real.append(type as never, data as never, options as never)
      },
    }
    let revision = 0
    const recorder = createAcpTurnRecorder({
      ctx: { logger: { warn: () => {} } },
      agent: { id: real.id, session: real, ctx: { emit: () => {} } },
      session: failingSession,
      dshSessionId: String(real.id),
      turn: 1,
      firstStep: 1,
      modelId: 'gemini-3-pro',
      nextRevision: () => { revision += 1; return revision },
      nextAttempt: () => 1,
    } as never)
    recorder.startTurn(prompt())
    recorder.handleUpdate(toolCall('tc-a', 'Read a', 'read', { path: 'a' }))
    recorder.handleUpdate(toolCall('tc-b', 'Read b', 'read', { path: 'b' }))
    assert.throws(
      () => recorder.completeTurn({ stopReason: 'end_turn' } as PromptResponse),
      /tool\/call append boom/,
    )
    const appended = real.snapshotEvents().map((event) => ({
      type: event.type,
      data: event.data as Record<string, unknown>,
    }))
    // The assistant message advertises both calls; only tc-a's tool/call committed.
    // No fabricated step boundary, no fabricated result, and above all no turn/end:
    // turn/end while the step is open is exactly what the pinned reader rejects.
    assert.deepEqual(appended.map((event) => event.type), [
      'turn/start', 'step/start', 'user/message', 'assistant/message', 'tool/call',
    ])
    assert.equal(appended.some((event) => event.type === 'tool/result'), false)
    assert.equal(appended.some((event) => event.type === 'step/end'), false)
    assert.equal(appended.some((event) => event.type === 'turn/end'), false)
    // The open tail is remembered, so no later turn may extend this session.
    assert.equal(isTurnLeftOpen(failingSession), true)
    // The pinned reader itself retains this open tail, including the advertised but
    // unresolved second call; nothing about it is rejected or rewritten.
    const events = validateReleased(real)
    assert.equal(events.filter((event) => event.type === 'tool/call').length, 1)
  })

  it('leaves a session whose turn was fully persisted unmarked', () => {
    const h = harness('trajectory-intact')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('All done.'))
    h.recorder.completeTurn({ stopReason: 'end_turn' } as PromptResponse)
    validateReleased(h.session)
    assert.equal(isTurnLeftOpen(h.session), false)
  })

  it('leaves no mark when turn/start itself could not be appended', () => {
    const real = makeSession('turn-start-failure')
    let revision = 0
    const failingSession = {
      append(type: string, data: unknown, options?: { surfaceOp?: 'append' }) {
        if (type === 'turn/start') throw new Error('turn/start boom')
        return options === undefined
          ? real.append(type as never, data as never)
          : real.append(type as never, data as never, options as never)
      },
    }
    const recorder = createAcpTurnRecorder({
      ctx: { logger: { warn: () => {} } },
      agent: { id: real.id, session: real, ctx: { emit: () => {} } },
      session: failingSession,
      dshSessionId: String(real.id),
      turn: 1,
      firstStep: 1,
      modelId: 'gemini-3-pro',
      nextRevision: () => { revision += 1; return revision },
      nextAttempt: () => 1,
    } as never)
    assert.throws(() => recorder.startTurn(prompt()), /turn\/start boom/)
    // Zero events committed: there is no turn to close and nothing to remember.
    assert.deepEqual(validateReleased(real), [])
    assert.equal(isTurnLeftOpen(failingSession), false)
    // A later finish call must not fabricate a turn/end for a turn that never opened.
    recorder.completeTurn({ stopReason: 'end_turn' } as PromptResponse)
    assert.deepEqual(real.snapshotEvents(), [])
    assert.equal(isTurnLeftOpen(failingSession), false)
  })

  it('attaches one usage_update to the one message that received it, never to later steps', () => {
    const h = harness('usage-once')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate({ sessionUpdate: 'usage_update', used: 1200, size: 128000 } as SessionUpdate)
    h.recorder.handleUpdate(textUpdate('Step one.'))
    h.recorder.handleUpdate(toolCall('tc-usage', 'Read a', 'read', { path: 'a' }))
    h.recorder.handleUpdate(toolStatus('tc-usage', 'in_progress'))
    h.recorder.handleUpdate(toolStatus('tc-usage', 'completed', { rawOutput: 'body' }))
    h.recorder.handleUpdate(textUpdate('Step two.'))
    h.recorder.completeTurn({ stopReason: 'end_turn' } as PromptResponse)
    const events = validateReleased(h.session)
    const assistants = events.filter((event) => event.type === 'assistant/message')
      .map((event) => event.data as { step?: number; usage?: { inputTokens?: number; totalTokens?: number } })
    assert.equal(assistants.length, 2)
    assert.equal(assistants.filter((message) => message.usage?.inputTokens === 1200).length, 1)
    assert.equal(assistants[0].usage?.totalTokens, 1200)
    assert.equal(assistants[1].usage, undefined)
  })

  it('treats a user Stop that rejects the prompt as aborted without publishing agent/error', () => {
    const h = harness('fail-aborted')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Partial answer'))
    h.recorder.failTurn(new Error('aborted by cancellation'), { aborted: true })
    const events = validateReleased(h.session)
    assert.equal(h.events.some((event) => event.name === 'agent/error'), false)
    const message = events.find((event) => event.type === 'assistant/message')?.data as { interrupted?: boolean } | undefined
    assert.equal(message?.interrupted, true)
    assert.deepEqual((events.at(-1)?.data as { reason: unknown }).reason, { kind: 'aborted', reason: { kind: 'user' } })

    // A real failure still reports itself; only the cancellation path is silent.
    const failed = harness('fail-error')
    failed.recorder.startTurn(prompt())
    failed.recorder.failTurn(new Error('driver boom'), {})
    validateReleased(failed.session)
    assert.equal(failed.events.some((event) => event.name === 'agent/error'), true)
  })
})

describe('failed tail policy', () => {
  it('never plans a turn/end while an advertised call is unsettled, even with no open step', () => {
    const failure = { error: new Error('disk full'), type: 'assistant/message' }
    assert.equal(planFailedTail({ failure, turnCommitted: true, stepOpen: false, unresolvedCall: false }), 'close-turn')
    assert.equal(planFailedTail({ failure, turnCommitted: true, stepOpen: false, unresolvedCall: true }), 'left-open')
    assert.equal(planFailedTail({ failure, turnCommitted: false, stepOpen: false, unresolvedCall: false }), 'nothing')
  })
})
