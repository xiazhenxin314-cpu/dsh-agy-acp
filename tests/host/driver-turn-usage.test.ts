import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { ContentBlock, PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk'
import { buildSessionHeader, Session, SessionId } from '@deepseek-ai/dsh-session'
import { AcpAgentDriver } from '../../lib/host/driver/acp-agent-driver.js'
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

describe('ACP empty end_turn rejection', () => {
  it('fails an end_turn with 0 text, 0 thought, and 0 tool calls instead of silently completing', () => {
    const h = harness('empty-end-turn')
    h.recorder.startTurn(prompt())
    h.recorder.completeTurn({ stopReason: 'end_turn' } as PromptResponse)

    const events = validateReleased(h.session)
    assert.deepEqual(kindsOf(events), ['turn/start', 'step/start:1', 'user/message', 'step/end:1', 'turn/end'])
    const ended = events.at(-1)!.data as { reason: { kind: string; error?: { code?: string; message?: string } } }
    assert.equal(ended.reason.kind, 'error')
    assert.equal(ended.reason.error?.code, 'ACP_EMPTY_RESPONSE')
    assert.match(String(ended.reason.error?.message), /no response content/)
    assert.equal(messagesOf(events).length, 0)
  })

  async function runDriver(output?: ContentBlock) {
    const id = SessionId('empty-driver-turn')
    const session = Session.create(id, undefined, { ...buildSessionHeader(id, { cwd: '/repo' }), delegationDepth: 0 })
    const records = new Map<string, any>()
    records.set(String(id), {
      acpSessionId: 'acp-reused',
      cwd: '/repo',
      syncedMessageCount: 3,
      lastSurfaceReplaceGeneration: 0,
      linkIdentity: 'link-empty',
    })
    let writes = 0
    const ctx: any = {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      agents: { turnBoundaryOf: () => ({ lastTurn: 0 }) },
    }
    let onUpdate: ((update: SessionUpdate) => void) | undefined
    const link: any = {
      identity: 'link-empty',
      supportsLoadSession: true,
      loadSession: async () => ({}),
      newSession: async () => ({ sessionId: 'acp-new' }),
      registerSession: (_id: string, callbacks: { onUpdate: typeof onUpdate }) => {
        onUpdate = callbacks.onUpdate
        return () => { onUpdate = undefined }
      },
      prompt: async () => {
        if (output) onUpdate!({ sessionUpdate: 'agent_message_chunk', content: output })
        return { stopReason: 'end_turn' }
      },
      cancel: async () => {},
      getDiagnosticSummary: () => 'exited with code 1; stderr: upstream reset',
    }
    const agent: any = {
      id,
      session,
      status: 'idle',
      ctx,
      runMaintenance: (task: (signal: AbortSignal) => Promise<unknown>) => task(new AbortController().signal),
    }
    const driver = new AcpAgentDriver({
      ctx,
      pool: { ensureLink: async () => link } as any,
      sessionStore: {
        stateOf: () => ({ family: 'agy-acp', turnStarted: true, model: 'gemini-4-hydrogen' }),
        isChanging: () => false,
        saveEngine: async () => {},
        get: (k: string) => records.get(k),
        serialize: async (_k: string, fn: () => Promise<unknown>) => fn(),
        set: async (k: string, v: any) => { writes += 1; records.set(k, v) },
      } as any,
      mcpBridge: { start: async () => {}, releaseTenant: () => {} } as any,
      mcpCatalog: { describeForAgent: () => [], getImageGenGuidance: () => null } as any,
      config: {} as any,
      brainReader: { recordToolUpdate: () => {} } as any,
    })

    try {
      await driver.admitMessage(agent, prompt('hello?'), new AbortController().signal)
      const deadline = Date.now() + 2000
      while ((writes === 0 || driver.isActive(agent)) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5))
      return { session, syncedMessageCount: records.get(String(id)).syncedMessageCount }
    } finally {
      await driver.dispose()
    }
  }

  it('AcpAgentDriver fails an empty end_turn with diagnostics and does not advance syncedMessageCount', async () => {
    const { session, syncedMessageCount } = await runDriver()
    const ended = session.snapshotEvents().at(-1)!
    assert.equal(ended.type, 'turn/end')
    const reason = (ended.data as any).reason
    assert.equal(reason.kind, 'error')
    assert.equal(reason.error.code, 'ACP_EMPTY_RESPONSE')
    assert.match(String(reason.error.message), /no response content/)
    assert.match(String(reason.error.message), /upstream reset/)
    assert.equal(syncedMessageCount, 3, 'empty error turn must not advance syncedMessageCount')
  })

  for (const [output, text] of [
    [{ type: 'resource_link', name: 'report', uri: 'file:///report' }, '[resource: report]'],
    [{ type: 'resource', resource: { uri: 'file:///report', text: 'report text' } }, 'report text'],
  ] satisfies Array<[ContentBlock, string]>) {
    it(`completes a standalone ACP turn containing only ${output.type}`, async () => {
      const { session } = await runDriver(output)
      const events = validateReleased(session)
      assert.deepEqual((events.at(-1)!.data as any).reason, { kind: 'completed' })
      assert.deepEqual(assistantTranscript(session).flatMap(message => message.content), [{ type: 'text', text }])
    })
  }
})
