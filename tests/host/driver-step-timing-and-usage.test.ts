import test from 'node:test'
import assert from 'node:assert/strict'
import type { PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createAcpTurnRecorder } from '../../lib/host/journal/journal.js'

interface RecordedEvent {
  readonly seq: number
  readonly type: string
  readonly time: number
  readonly data: Record<string, unknown>
}

function makeRecorder(opts?: { toolCallFlushMs?: number }) {
  const events: RecordedEvent[] = []
  let seq = 0
  let rev = 0
  const session = {
    append(type: string, data: unknown) {
      const ev: RecordedEvent = { seq: ++seq, type, time: Date.now(), data: data as Record<string, unknown> }
      events.push(ev)
      return ev
    },
  }
  const ctx = { emit() {} } as unknown as Context
  const agent = { id: 'sess-timing-1' } as unknown as Agent
  const recorder = createAcpTurnRecorder({
    ctx,
    agent,
    session,
    dshSessionId: 'sess-timing-1',
    turn: 1,
    modelId: 'gemini-4-pro',
    nextRevision: () => ++rev,
    toolCallFlushMs: opts?.toolCallFlushMs ?? 15,
  })
  return { recorder, events }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('opens step 2 only once its first actual content arrives', () => {
  const { recorder, events } = makeRecorder({ toolCallFlushMs: 0 })
  recorder.startTurn(createUserMessage([{ type: 'text', text: 'run' }], { kind: 'human' }))

  recorder.handleUpdate({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc-1',
    title: 'Read file',
    kind: 'read',
    status: 'completed',
    rawInput: { file_path: '/tmp/a.ts' },
  } as SessionUpdate)

  const step1End = events.find((e) => e.type === 'step/end' && e.data.step === 1)
  assert.ok(step1End, 'step 1 must close once tool_call settles')
  assert.equal(events.some((e) => e.type === 'step/start' && e.data.step === 2), false)
  recorder.handleUpdate({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Done.' },
  })
  recorder.completeTurn({ stopReason: 'end_turn' } as PromptResponse)

  const step2Msg = events.find((e) => e.type === 'assistant/message' && e.data.step === 2)
  const step2Start = events.find((e) => e.type === 'step/start' && e.data.step === 2)
  assert.ok(step2Msg, 'step 2 assistant/message must be recorded')
  assert.ok(step2Start && step2Start.seq < step2Msg.seq)
})

test('flushes non-terminal tool_call after coalesce window so tool/call timestamp precedes tool/result', async () => {
  const { recorder, events } = makeRecorder({ toolCallFlushMs: 15 })
  recorder.startTurn(createUserMessage([{ type: 'text', text: 'run bash' }], { kind: 'human' }))

  recorder.handleUpdate({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc-slow',
    title: 'Run command',
    kind: 'execute',
    status: 'in_progress',
    rawInput: { command: 'sleep 1' },
  } as SessionUpdate)

  await sleep(60)
  recorder.handleUpdate({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc-slow',
    status: 'completed',
    rawOutput: { output: 'ok' },
  } as SessionUpdate)
  recorder.completeTurn({ stopReason: 'end_turn' } as PromptResponse)

  const toolCallEv = events.find((e) => e.type === 'tool/call')
  const toolResultEv = events.find((e) => e.type === 'tool/result')
  assert.ok(toolCallEv && toolResultEv)
  assert.ok(
    toolResultEv.time - toolCallEv.time >= 30,
    `expected tool duration >= 30ms, got ${toolResultEv.time - toolCallEv.time}ms`,
  )
})

test('occupation updates never supply consumption, even with a speculative _meta counter', () => {
  const { recorder, events } = makeRecorder({ toolCallFlushMs: 0 })
  recorder.startTurn(createUserMessage([{ type: 'text', text: 'multi-step' }], { kind: 'human' }))

  // Only the ACP response can supply totals when the database is not available.
  recorder.handleUpdate({
    sessionUpdate: 'usage_update',
    used: 1000,
    size: 100000,
    _meta: {
      usage: { inputTokens: 200, cachedReadTokens: 800, outputTokens: 50, totalTokens: 1050 },
    },
  } as unknown as SessionUpdate)
  recorder.handleUpdate({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc-1',
    title: 'Read',
    kind: 'read',
    status: 'completed',
    rawInput: { file_path: '/tmp/x.ts' },
  } as SessionUpdate)

  // Step 2 final text + authoritative PromptResponse total (cumulative 300 in, 1600 cached, 120 out, 2020 total)
  recorder.handleUpdate({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'All done.' },
  })
  recorder.completeTurn({
    stopReason: 'end_turn',
    usage: { inputTokens: 300, cachedReadTokens: 1600, outputTokens: 120, totalTokens: 2020 },
  } as PromptResponse)

  const msgs = events.filter((e) => e.type === 'assistant/message')
  assert.equal(msgs.length, 2)
  assert.equal(msgs[0].data.usage, undefined)
  assert.deepEqual(msgs[1].data.usage, { inputTokens: 300, cacheReadTokens: 1600, outputTokens: 120, totalTokens: 2020 })
})
