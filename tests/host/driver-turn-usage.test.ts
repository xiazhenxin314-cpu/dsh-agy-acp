import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { PromptResponse } from '@agentclientprotocol/sdk'
import {
  assertExactUsage, assistantTranscript, endTurn, exactUsage, harness, kindsOf, messagesOf, prompt,
  textUpdate, toolCall, toolStatus, usageUpdate, validateReleased, type StoredEvent,
} from '../helpers/acp-recorder.ts'

describe('ACP turn token accounting', () => {
  it('carries the exact prompt usage on the single step of a one-round turn', () => {
    const h = harness('single-step-usage')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Hello'))
    h.recorder.completeTurn(endTurn())

    const events = validateReleased(h.session)
    assert.deepEqual(kindsOf(events), ['turn/start', 'step/start:1', 'user/message', 'assistant/message:1', 'step/end:1', 'turn/end'])
    const message = messagesOf(events)[0]!
    assert.deepEqual(message.usage, {
      inputTokens: 1_200, outputTokens: 350, totalTokens: 2_450,
      cacheReadTokens: 800, cacheWriteTokens: 100, reasoningTokens: 50,
    })
    assertExactUsage(h.session)
  })

  it('treats usage_update as context occupancy, never as token consumption', () => {
    const h = harness('occupancy-only')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Hi'))
    h.recorder.handleUpdate(usageUpdate(1_200, 128_000))
    h.recorder.completeTurn(endTurn({ inputTokens: 10, outputTokens: 5, totalTokens: 15 }))

    const events = validateReleased(h.session)
    const message = messagesOf(events)[0]!
    // 1200 is occupancy, not a token total; the peer's own counters are the accounting.
    assert.deepEqual(message.usage, { inputTokens: 10, outputTokens: 5, totalTokens: 15 })
    assert.equal(h.frames.some((frame) => (frame as { type: string }).type === 'usage'), false)
    const usage = exactUsage(h.session)!
    assert.equal(usage.totalTokens, 15)
    assert.equal('cacheReadTokens' in usage, false)
    assert.equal('reasoningTokens' in usage, false)
    assert.deepEqual(usage.routes, [{ provider: 'agy-acp', model: 'gemini-3-pro' }])
  })

  it('preserves known zero cache and reasoning counters instead of dropping them', () => {
    const h = harness('known-zero')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Hi'))
    h.recorder.completeTurn(endTurn({
      inputTokens: 100, outputTokens: 10, totalTokens: 110,
      cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0,
    }))
    validateReleased(h.session)
    const usage = exactUsage(h.session)!
    assert.equal(usage.cacheReadTokens, 0)
    assert.equal(usage.cacheWriteTokens, 0)
    assert.equal(usage.reasoningTokens, 0)
    assert.equal(usage.totalTokens, 110)
  })

  it('keeps absent buckets unknown instead of inventing zeros or cache hits', () => {
    const h = harness('unknown-buckets')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Hi'))
    h.recorder.completeTurn(endTurn({ inputTokens: 100, outputTokens: 10, totalTokens: 110 }))
    validateReleased(h.session)
    const usage = exactUsage(h.session)!
    assert.deepEqual(usage, {
      uncachedInputTokens: 100,
      outputTokens: 10,
      totalTokens: 110,
      routes: [{ provider: 'agy-acp', model: 'gemini-3-pro' }],
    })
  })

  it('refuses unusable or contradictory peer counters instead of reporting zeros', () => {
    const cases: Array<[string, Record<string, unknown> | null]> = [
      ['missing-output', { inputTokens: 5 }],
      ['contradictory-total', { inputTokens: 100, outputTokens: 10, totalTokens: 50 }],
      ['underivable-total', { inputTokens: 100, outputTokens: 10, cachedReadTokens: 3 }],
      ['malformed-cache', { inputTokens: 100, outputTokens: 10, totalTokens: 110, cachedReadTokens: -1 }],
      ['absent-usage', null],
    ]
    for (const [name, usage] of cases) {
      const h = harness(name)
      h.recorder.startTurn(prompt())
      h.recorder.handleUpdate(textUpdate('Hi'))
      h.recorder.completeTurn(endTurn(usage))
      validateReleased(h.session)
      const message = messagesOf((h.session.snapshotEvents() as unknown) as StoredEvent[])[0]!
      if (name === 'malformed-cache') {
        // A malformed optional bucket stays unknown; the authoritative total survives.
        assert.deepEqual(message.usage, { inputTokens: 100, outputTokens: 10, totalTokens: 110 })
      } else {
        assert.equal(message.usage, undefined, `${name} must not fabricate accounting`)
      }
      const usageTotal = exactUsage(h.session)
      if (name === 'malformed-cache') assert.equal(usageTotal?.totalTokens, 110)
      else assert.equal(usageTotal, undefined, `${name} must stay unknown`)
    }
  })

  it('keeps a tool-only final turn unaccounted rather than reporting zero totals', () => {
    const h = harness('tool-only-unknown')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(toolCall('tc-only', 'Read a', 'read', { path: 'a' }))
    h.recorder.handleUpdate(toolStatus('tc-only', 'in_progress'))
    h.recorder.handleUpdate(toolStatus('tc-only', 'completed', { rawOutput: 'body' }))
    h.recorder.completeTurn({ stopReason: 'end_turn' } as PromptResponse)

    const events = validateReleased(h.session)
    const messages = messagesOf(events)
    assert.equal(messages.length, 2)
    assert.deepEqual(messages[0]!.usage, {
      inputTokens: 0, outputTokens: 0, totalTokens: 0,
      cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0,
    })
    // The accounting-only message carries no usage: the turn stays truly unknown.
    assert.equal(messages[1]!.usage, undefined)
    assert.equal(exactUsage(h.session), undefined)
  })
})

describe('ACP multi-round sequencing', () => {
  it('opens one sequential step per round and keeps the totals on the final round', () => {
    const h = harness('three-rounds')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(toolCall('tc-a', 'Read a', 'read', { path: 'a' }))
    h.recorder.handleUpdate(toolStatus('tc-a', 'in_progress'))
    h.recorder.handleUpdate(toolStatus('tc-a', 'completed', { rawOutput: 'a' }))
    h.recorder.handleUpdate(toolCall('tc-b', 'Read b', 'read', { path: 'b' }))
    h.recorder.handleUpdate(toolStatus('tc-b', 'in_progress'))
    h.recorder.handleUpdate(toolStatus('tc-b', 'completed', { rawOutput: 'b' }))
    h.recorder.handleUpdate(textUpdate('Done.'))
    h.recorder.completeTurn(endTurn())

    const events = validateReleased(h.session)
    assert.deepEqual(kindsOf(events), [
      'turn/start', 'step/start:1', 'user/message', 'assistant/message:1', 'tool/call:1', 'tool/result:1', 'step/end:1',
      'step/start:2', 'assistant/message:2', 'tool/call:2', 'tool/result:2', 'step/end:2',
      'step/start:3', 'assistant/message:3', 'step/end:3', 'turn/end',
    ])
    const messages = messagesOf(events)
    assert.deepEqual(messages.map((message) => message.usage), [
      { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 },
      { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 },
      { inputTokens: 1_200, outputTokens: 350, totalTokens: 2_450, cacheReadTokens: 800, cacheWriteTokens: 100, reasoningTokens: 50 },
    ])
    assertExactUsage(h.session)
    assert.equal(assistantTranscript(h.session).length, 3)
  })

  it('advertises a call first seen through a terminal update, then results it', () => {
    const h = harness('terminal-update-only')
    h.recorder.startTurn(prompt())
    h.recorder.handleUpdate(textUpdate('Checking.'))
    h.recorder.handleUpdate(toolStatus('tc-ghost', 'completed', { rawOutput: 'ghost body' }))
    h.recorder.completeTurn(endTurn())

    const events = validateReleased(h.session)
    assert.deepEqual(kindsOf(events), [
      'turn/start', 'step/start:1', 'user/message', 'assistant/message:1',
      'tool/call:1', 'tool/result:1', 'step/end:1',
      'step/start:2', 'assistant/message:2', 'step/end:2', 'turn/end',
    ])
    const message = messagesOf(events)[0]!
    assert.deepEqual(
      (message.message as { content: Array<{ type: string; id?: string }> }).content.map((block) => [block.type, block.id]),
      [['text', undefined], ['tool-call', 'tc-ghost']],
    )
    assert.deepEqual(messagesOf(events)[1]!.usage, {
      inputTokens: 1_200, outputTokens: 350, totalTokens: 2_450,
      cacheReadTokens: 800, cacheWriteTokens: 100, reasoningTokens: 50,
    })
    assertExactUsage(h.session)
  })
})
