/**
 * Canonical DSH V4 history for one ACP prompt, verified with the pinned released
 * format validators and the real pinned turn-token derivation: every step holds at
 * most one assistant/message, every advertised call resolves before step/end, the
 * next model round opens the next sequential step, and the turn's exact
 * PromptResponse usage is disclosed once instead of being fabricated per step.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { PromptResponse } from '@agentclientprotocol/sdk'
import { createAssistantMessage } from '@deepseek-ai/dsh-llm'
import { KNOWN_SESSION_EVENT_TYPES, Session } from '@deepseek-ai/dsh-session'
import { createAcpTurnRecorder } from '../../lib/host/driver/driver-stream.js'
import { isTurnLeftOpen } from '../../lib/host/driver/driver-native-events.js'
import { planFailedTail } from '../../lib/host/driver/driver-failed-tail.js'
import {
  assertExactUsage, assistantTranscript, endTurn, EXACT_USAGE, exactUsage, harness, kindsOf,
  makeSession, messagesOf, prompt, resultsOf, reuse, textUpdate, toolCall, toolStatus,
  validateReleased, validators, type LiveFrame,
} from '../helpers/acp-recorder.ts'
import { artifactOf } from '../helpers/pinned-dsh.ts'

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

describe('ACP turn recorder native V4 history', () => {
  const zero = { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }
  const exact = { inputTokens: 1_200, outputTokens: 350, totalTokens: 2_450, cacheReadTokens: 800, cacheWriteTokens: 100, reasoningTokens: 50 }

  it('keeps one assistant/message per step, closes every call, and opens the next round sequentially', () => {
    const h = harness('multi-tool')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Thinking about it.', true))
    h.recorder.handleUpdate(textUpdate('Reading the file.'))
    h.recorder.handleUpdate(toolCall('tc-read', 'Read a.txt', 'read', { path: 'a.txt' }))
    h.recorder.handleUpdate(toolCall('tc-run', 'Run echo', 'execute', { command: 'echo hi' }))
    // The first update closes the lazy batch: one message advertises both ready calls.
    h.recorder.handleUpdate(toolStatus('tc-read', 'in_progress'))
    h.recorder.handleUpdate(toolStatus('tc-read', 'completed', {
      rawOutput: 'file body',
      content: [{ type: 'content', content: { type: 'text', text: 'file body' } }],
    }))
    // Duplicate terminal updates are sticky and settle nothing twice.
    h.recorder.handleUpdate(toolStatus('tc-read', 'completed', { rawOutput: 'file body' }))
    h.recorder.handleUpdate(toolStatus('tc-run', 'completed', { rawOutput: 'hi' }))
    h.recorder.handleUpdate(textUpdate('All done.'))
    h.recorder.completeTurn(endTurn(), { startedAt: Date.now() })

    const events = validateReleased(h.session)
    assert.deepEqual(kindsOf(events), [
      'turn/start', 'step/start:1', 'user/message',
      'assistant/message:1', 'tool/call:1', 'tool/call:1', 'tool/result:1', 'tool/result:1',
      'step/end:1', 'step/start:2', 'assistant/message:2', 'step/end:2', 'turn/end',
    ])
    const messages = messagesOf(events)
    assert.equal(messages.length, 2)
    assert.deepEqual(
      (messages[0]!.message as { content: Array<{ type: string }> }).content.map((block) => block.type),
      ['reasoning', 'text', 'tool-call', 'tool-call'],
    )
    // The live round accounts zero here; the turn's exact usage lands once, on the final round.
    assert.deepEqual(messages[0]!.usage, zero)
    assert.deepEqual(messages[1]!.usage, exact)
    assert.equal(
      (messages[1]!.message as { content: Array<{ text?: string }> }).content[0]!.text,
      'All done.',
    )
    const calls = events.filter((event) => event.type === 'tool/call').map((event) => event.data as { callId: string; name: string; arguments: string })
    assert.deepEqual(
      calls.map((call) => [call.callId, call.name, call.arguments]),
      (messages[0]!.message as { content: Array<{ id?: string; name?: string; arguments?: string }> }).content.slice(2).map((block) => [block.id, block.name, block.arguments]),
    )
    const results = resultsOf(events)
    assert.equal(results.length, 2)
    assert.equal(results.some((result) => result.message.isError === true), false)
    assert.ok(String(results[0]!.message.content[0].text).includes('file body'))
    assert.deepEqual((events.at(-1)!.data as { reason: unknown }).reason, { kind: 'completed' })
    assertExactUsage(h.session)
  })

  it('settles parallel calls across overlapping updates before closing the step', () => {
    const h = harness('parallel')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(toolCall('tc-a', 'Read a', 'read', { path: 'a' }))
    h.recorder.handleUpdate(toolCall('tc-b', 'Read b', 'read', { path: 'b' }))
    // Updates overlap and arrive out of declaration order; both stay in one step.
    h.recorder.handleUpdate(toolStatus('tc-b', 'in_progress'))
    h.recorder.handleUpdate(toolStatus('tc-a', 'in_progress'))
    h.recorder.handleUpdate(toolStatus('tc-b', 'completed', { rawOutput: 'b done' }))
    h.recorder.handleUpdate(toolStatus('tc-a', 'completed', { rawOutput: 'a done' }))
    h.recorder.handleUpdate(textUpdate('Both done.'))
    h.recorder.completeTurn(endTurn())

    const events = validateReleased(h.session)
    assert.deepEqual(kindsOf(events), [
      'turn/start', 'step/start:1', 'user/message',
      'assistant/message:1', 'tool/call:1', 'tool/call:1', 'tool/result:1', 'tool/result:1',
      'step/end:1', 'step/start:2', 'assistant/message:2', 'step/end:2', 'turn/end',
    ])
    const results = resultsOf(events)
    assert.deepEqual(
      results.map((result) => (result.message as { toolCallId: string }).toolCallId),
      ['tc-b', 'tc-a'],
    )
    assert.equal(results.some((result) => result.message.isError === true), false)
    assert.deepEqual(messagesOf(events)[0]!.usage, zero)
    assertExactUsage(h.session)
  })

  it('preserves a queued terminal result when the prompt ends before the previous call settles', () => {
    const h = harness('queued-final-result')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(toolCall('a', 'Read a', 'read', { path: 'a' }))
    h.recorder.handleUpdate(toolStatus('a', 'in_progress'))
    h.recorder.handleUpdate(toolCall('b', 'Read b', 'read', { path: 'b' }))
    h.recorder.handleUpdate(toolStatus('b', 'completed', { rawOutput: 'read contents' }))
    h.recorder.completeTurn(endTurn())

    const results = resultsOf(validateReleased(h.session))
    assert.deepEqual(results.map(result => result.message.isError), [true, false])
    assert.match(JSON.stringify(results[1]!.message.content), /read contents/)
    assertExactUsage(h.session)
  })

  it('gives an already-terminal call its own step, message, tool/call, and result', () => {
    const h = harness('terminal-first')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(toolCall('tc-one', 'Read x', 'read', { path: 'x' }, 'completed'))
    h.recorder.handleUpdate(toolCall('tc-two', 'Read y', 'read', { path: 'y' }, 'completed'))
    h.recorder.completeTurn(endTurn())

    const events = validateReleased(h.session)
    assert.deepEqual(kindsOf(events), [
      'turn/start', 'step/start:1', 'user/message',
      'assistant/message:1', 'tool/call:1', 'tool/result:1', 'step/end:1',
      'step/start:2', 'assistant/message:2', 'tool/call:2', 'tool/result:2', 'step/end:2',
      'step/start:3', 'assistant/message:3', 'step/end:3', 'turn/end',
    ])
    const messages = messagesOf(events)
    assert.deepEqual(messages[0]!.usage, zero)
    assert.deepEqual(messages[1]!.usage, zero)
    assert.deepEqual(messages[2]!.usage, exact)
    assert.deepEqual((messages[2]!.message as { content: unknown[] }).content, [])
    assertExactUsage(h.session)
  })

  it('accounts a tool-only final turn once, on an invisible empty-content message', () => {
    const h = harness('tool-only-final')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(toolCall('tc-only', 'Read a', 'read', { path: 'a' }))
    h.recorder.handleUpdate(toolStatus('tc-only', 'in_progress'))
    h.recorder.handleUpdate(toolStatus('tc-only', 'completed', { rawOutput: 'body' }))
    h.recorder.completeTurn(endTurn())

    const events = validateReleased(h.session)
    assert.deepEqual(kindsOf(events), [
      'turn/start', 'step/start:1', 'user/message',
      'assistant/message:1', 'tool/call:1', 'tool/result:1', 'step/end:1',
      'step/start:2', 'assistant/message:2', 'step/end:2', 'turn/end',
    ])
    const messages = messagesOf(events)
    assert.deepEqual(messages[0]!.usage, zero)
    assert.deepEqual(messages[1]!.usage, exact)
    assert.deepEqual((messages[1]!.message as { content: unknown[] }).content, [])
    // The accounting-only message derives to no transcript row: no duplicate bubble.
    const transcript = assistantTranscript(h.session)
    assert.equal(transcript.length, 1)
    assert.ok(transcript.every((message) => message.content.length > 0))
    assertExactUsage(h.session)
  })
})


describe('ACP turn cancellation and failure tails', () => {
  it('keeps a cancelled visible prefix interrupted and drops undispatched calls', () => {
    const h = harness('cancel-prefix')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Considering the request.', true))
    h.recorder.handleUpdate(textUpdate('Partial answer'))
    // This call was never dispatched: a cancelled round keeps no trace of it.
    h.recorder.handleUpdate(toolCall('tc-undispatched', 'Read x', 'read', { path: 'x' }))
    h.recorder.completeTurn({ stopReason: 'cancelled' } as PromptResponse, { aborted: true })

    const events = validateReleased(h.session)
    assert.deepEqual(kindsOf(events), [
      'turn/start', 'step/start:1', 'user/message', 'assistant/message:1', 'step/end:1', 'turn/end',
    ])
    const message = messagesOf(events)[0]!
    assert.equal(message.interrupted, true)
    assert.deepEqual(
      (message.message as { content: Array<{ type: string; text?: string }> }).content.map((block) => [block.type, block.text]),
      [['reasoning', 'Considering the request.'], ['text', 'Partial answer']],
    )
    assert.equal(events.some((event) => event.type === 'tool/call'), false)
    assert.deepEqual((events.at(-1)!.data as { reason: unknown }).reason, { kind: 'aborted', reason: { kind: 'user' } })
  })

  it('settles an advertised call as an aborted failure before closing the step', () => {
    const h = harness('cancel-after-batch')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Calling the tool.'))
    h.recorder.handleUpdate(toolCall('tc-live', 'Read a', 'read', { path: 'a' }))
    h.recorder.handleUpdate(toolStatus('tc-live', 'in_progress'))
    h.recorder.completeTurn({ stopReason: 'cancelled' } as PromptResponse, { aborted: true })

    const events = validateReleased(h.session)
    const results = resultsOf(events)
    assert.equal(results.length, 1)
    assert.equal(results[0]!.message.isError, true)
    assert.equal(results[0]!.error?.code, 'ACP_TOOL_ABORTED')
    assert.deepEqual(kindsOf(events), [
      'turn/start', 'step/start:1', 'user/message', 'assistant/message:1',
      'tool/call:1', 'tool/result:1', 'step/end:1', 'step/start:2', 'step/end:2', 'turn/end',
    ])
    assert.equal(exactUsage(h.session), undefined)
  })

  it('attaches a cancellation usage to the interrupted prefix exactly once', () => {
    const h = harness('cancel-usage')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Partial answer'))
    h.recorder.completeTurn({ stopReason: 'cancelled', usage: EXACT_USAGE } as PromptResponse, { aborted: true })

    const events = validateReleased(h.session)
    assert.deepEqual(kindsOf(events), [
      'turn/start', 'step/start:1', 'user/message', 'assistant/message:1', 'step/end:1', 'turn/end',
    ])
    assert.equal(messagesOf(events)[0]!.interrupted, true)
    assertExactUsage(h.session)
  })

  it('ends an unexpected stop reason as a mapped error without fabricating usage', () => {
    const h = harness('stop-refusal')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('I cannot.'))
    h.recorder.completeTurn({ stopReason: 'refusal' } as PromptResponse)

    const events = validateReleased(h.session)
    assert.equal(h.events.some((event) => event.name === 'agent/error'), true)
    const reason = events.at(-1)!.data as { reason: { kind?: string; error?: { code?: string } } }
    assert.equal(reason.reason.kind, 'error')
    assert.equal(reason.reason.error?.code, 'ACP_REFUSAL')
    assert.equal(messagesOf(events)[0]!.usage, undefined)
    assert.equal(exactUsage(h.session), undefined)
  })

  it('settles a failed turn as a log-only attempt, never a visible message', () => {
    const h = harness('fail-attempt')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Partial answer'))
    h.recorder.failTurn(new Error('driver boom'), {})

    const events = validateReleased(h.session)
    assert.deepEqual(kindsOf(events), [
      'turn/start', 'step/start:1', 'user/message', 'assistant/attempt:1', 'step/end:1', 'turn/end',
    ])
    assert.equal(h.events.some((event) => event.name === 'agent/error'), true)
    const reason = events.at(-1)!.data as { reason: { kind: string; error?: { code?: string } } }
    assert.equal(reason.reason.kind, 'error')
    assert.equal(reason.reason.error?.code, 'ACP_DRIVER_ERROR')
    assert.equal(isTurnLeftOpen(h.session), false)
  })

  it('settles an advertised call as a failed result when the turn fails', () => {
    const h = harness('fail-call')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Calling the tool.'))
    h.recorder.handleUpdate(toolCall('tc-fail', 'Read a', 'read', { path: 'a' }))
    h.recorder.handleUpdate(toolStatus('tc-fail', 'in_progress'))
    h.recorder.failTurn(new Error('driver boom'), {})

    const events = validateReleased(h.session)
    const results = resultsOf(events)
    assert.equal(results.length, 1)
    assert.equal(results[0]!.message.isError, true)
    assert.equal(results[0]!.error?.code, 'ACP_TOOL_FAILED')
    assert.deepEqual(kindsOf(events).slice(0, 6), [
      'turn/start', 'step/start:1', 'user/message', 'assistant/message:1', 'tool/call:1', 'tool/result:1',
    ])
    assert.equal(exactUsage(h.session), undefined)
    assert.equal(isTurnLeftOpen(h.session), false)
  })

  it('treats a user Stop that rejects the prompt as aborted without publishing agent/error', () => {
    const h = harness('fail-aborted')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Partial answer'))
    h.recorder.failTurn(new Error('aborted by cancellation'), { aborted: true })
    const events = validateReleased(h.session)
    assert.equal(h.events.some((event) => event.name === 'agent/error'), false)
    assert.equal(messagesOf(events)[0]!.interrupted, true)
    assert.deepEqual((events.at(-1)!.data as { reason: unknown }).reason, { kind: 'aborted', reason: { kind: 'user' } })
  })
})

describe('ACP turn persistence failure tails', () => {
  /** A recorder over a session whose matching append throws like a full disk. */
  function failingRecorder(name: string, session: Session, throws: (type: string, count: number) => boolean) {
    const frames: LiveFrame[] = []
    const counts = new Map<string, number>()
    let revision = 0
    const failingSession = {
      append(type: string, data: unknown, options?: { surfaceOp?: 'append' }) {
        const count = (counts.get(type) ?? 0) + 1
        counts.set(type, count)
        if (throws(type, count)) throw new Error(`${type} append boom`)
        return options === undefined
          ? session.append(type as never, data as never)
          : session.append(type as never, data as never, options as never)
      },
    }
    const recorder = createAcpTurnRecorder({
      ctx: { logger: { warn: () => {} } },
      agent: { id: session.id, session, ctx: { emit: (_name: string, payload: { frame: LiveFrame }) => frames.push(payload.frame) } },
      session: failingSession,
      dshSessionId: String(session.id),
      turn: 1,
      firstStep: 1,
      modelId: 'gemini-3-pro',
      nextRevision: () => { revision += 1; return revision },
      nextAttempt: () => 1,
    } as never)
    return { recorder, frames, session: failingSession }
  }

  it('closes a failed turn validly when its assistant message cannot commit', () => {
    const session = makeSession('append-failure')
    const { recorder, frames, session: failing } = failingRecorder('append-failure', session, (type) => type === 'assistant/message')
    recorder.startTurn(prompt())
    recorder.handleUpdate(textUpdate('x'))
    assert.throws(() => recorder.completeTurn(endTurn()), /assistant\/message append boom/)
    const end = frames.at(-1)
    assert.equal(end?.type, 'end')
    assert.deepEqual(end?.outcome, { kind: 'abandoned' })
    assert.equal(frames.some((frame) => frame.outcome?.kind === 'committed'), false)
    const events = validateReleased(session)
    assert.deepEqual(kindsOf(events), ['turn/start', 'step/start:1', 'user/message', 'step/end:1', 'turn/end'])
    const reason = events.at(-1)!.data as { reason: { kind: string; error?: { code?: string; message?: string } } }
    assert.equal(reason.reason.kind, 'error')
    assert.equal(reason.reason.error?.code, 'ACP_APPEND_FAILED')
    assert.match(String(reason.reason.error?.message), /could not be persisted/)
    assert.equal(isTurnLeftOpen(failing), false)
  })

  it('leaves the tail open when a failed tool result append leaves its call unresolved', () => {
    const session = makeSession('result-append-failure')
    const { recorder, session: failing } = failingRecorder('result-append-failure', session, (type, count) => type === 'tool/result' && count === 1)
    recorder.startTurn(prompt())
    recorder.handleUpdate(textUpdate('Calling the tool.'))
    recorder.handleUpdate(toolCall('tc-retry', 'Read a', 'read', { path: 'a' }))
    recorder.handleUpdate(toolStatus('tc-retry', 'in_progress'))
    assert.throws(() => recorder.handleUpdate(toolStatus('tc-retry', 'completed', { rawOutput: 'body' })), /tool\/result append boom/)
    assert.throws(() => recorder.completeTurn(endTurn()), /tool\/result append boom/)
    const events = validateReleased(session, { openTail: true })
    assert.deepEqual(kindsOf(events), [
      'turn/start', 'step/start:1', 'user/message', 'assistant/message:1', 'tool/call:1',
    ])
    assert.equal(events.some((event) => event.type === 'step/end'), false)
    assert.equal(events.some((event) => event.type === 'turn/end'), false)
    assert.equal(isTurnLeftOpen(failing), true)
  })

  it('leaves the tail open instead of fabricating turn/end when a batch tool/call append fails', () => {
    const session = makeSession('batch-append-failure')
    const { recorder, session: failing } = failingRecorder('batch-append-failure', session, (type, count) => type === 'tool/call' && count === 2)
    recorder.startTurn(prompt())
    recorder.handleUpdate(toolCall('tc-a', 'Read a', 'read', { path: 'a' }))
    recorder.handleUpdate(toolCall('tc-b', 'Read b', 'read', { path: 'b' }))
    assert.throws(() => recorder.completeTurn(endTurn()), /tool\/call append boom/)
    assert.deepEqual(validateReleased(session, { openTail: true }).map((event) => event.type), [
      'turn/start', 'step/start', 'user/message', 'assistant/message', 'tool/call',
    ])
    assert.equal(isTurnLeftOpen(failing), true)
  })

  it('leaves no mark when turn/start itself could not be appended', () => {
    const session = makeSession('turn-start-failure')
    const { recorder, session: failing } = failingRecorder('turn-start-failure', session, (type) => type === 'turn/start')
    assert.throws(() => recorder.startTurn(prompt()), /turn\/start append boom/)
    assert.deepEqual(validateReleased(session), [])
    assert.equal(isTurnLeftOpen(failing), false)
    // A later finish call must not fabricate a turn/end for a turn that never opened.
    recorder.completeTurn(endTurn())
    assert.deepEqual(session.snapshotEvents(), [])
    assert.equal(isTurnLeftOpen(failing), false)
  })

  it('leaves a fully persisted session unmarked and keeps its transcript intact', () => {
    const h = harness('trajectory-intact')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('All done.'))
    h.recorder.completeTurn(endTurn())
    validateReleased(h.session)
    assert.equal(isTurnLeftOpen(h.session), false)
    assert.deepEqual(assistantTranscript(h.session).map((message) => (message.content[0] as { text?: string }).text), ['All done.'])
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
})

describe('ACP live assistant stream', () => {
  it('publishes dense live frames and resets its revision allocator on release', async () => {
    const h = harness('live-frames')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Hi '))
    h.recorder.handleUpdate(textUpdate('there'))
    h.recorder.completeTurn(endTurn())

    assert.equal(h.frames[0]!.type, 'start')
    assert.equal(h.frames[0]!.revision, 1)
    assert.equal(String(h.frames[0]!.attemptId), 'live-frames:1')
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
    assert.equal(secondStart!.type, 'start')
    assert.equal(secondStart!.revision, 1)
    assert.equal(String(secondStart!.attemptId), 'live-frames:1')
    accumulator.accept(secondStart, h.session.seq)
    const afterReset = accumulator.snapshot()
    assert.equal(afterReset.revision, 1)
    assert.equal(afterReset.activeAttempt?.attemptId, secondStart!.attemptId)
    assert.equal(afterReset.activeAttempt?.nextIndex, 0)
    second.completeTurn(endTurn())
    validateReleased(h.session)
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
