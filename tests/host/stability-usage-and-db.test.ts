import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, it } from 'node:test'
import type { ContentBlock, PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk'
import { buildSessionHeader, Session, SessionId } from '@deepseek-ai/dsh-session'
import {
  DEFAULT_SQLITE_READ_TIMEOUT_MS,
  readAgyModelStepAfter,
  readAgyModelStepBaseline,
} from '../../lib/host/acp/conversation-db.js'
import { createStepUsageCursor } from '../../lib/host/journal/step-usage.js'
import { AcpAgentDriver } from '../../lib/host/driver/acp-agent-driver.js'
import {
  harness, messagesOf, prompt, textUpdate, toolCall, toolStatus, validateReleased,
} from '../helpers/acp-recorder.ts'

function varint(value: number): number[] {
  const out: number[] = []
  let rest = value
  while (rest > 0x7f) {
    out.push((rest & 0x7f) | 0x80)
    rest = Math.floor(rest / 128)
  }
  out.push(rest)
  return out
}

function scalar(field: number, value: number): number[] { return [...varint(field * 8), ...varint(value)] }
function bytesField(field: number, body: Uint8Array): number[] {
  return [...varint(field * 8 + 2), ...varint(body.length), ...body]
}

function metadataFor(buckets: { input?: number; cached?: number; output?: number; thought?: number }): Uint8Array {
  const inner: number[] = []
  if (buckets.input !== undefined) inner.push(...scalar(2, buckets.input))
  if (buckets.output !== undefined) inner.push(...scalar(3, buckets.output))
  if (buckets.cached !== undefined) inner.push(...scalar(5, buckets.cached))
  if (buckets.thought !== undefined) inner.push(...scalar(9, buckets.thought))
  return Uint8Array.from([...scalar(1, 1532), ...bytesField(9, Uint8Array.from(inner))])
}

function makeDb(
  t: { after(fn: () => void): void },
  sid: string,
  rows: readonly { idx: number; type: number; metadata?: Uint8Array }[],
): { root: string; dbPath: string } {
  const root = mkdtempSync(join(tmpdir(), 'agy-stability-'))
  t.after(() => { rmSync(root, { recursive: true, force: true }) })
  mkdirSync(join(root, 'conversations'), { recursive: true })
  const dbPath = join(root, 'conversations', `${sid}.db`)
  const db = new DatabaseSync(dbPath)
  db.exec('pragma journal_mode = wal')
  db.exec('create table steps (idx integer primary key, step_type integer, status integer, metadata blob, step_payload blob)')
  const insert = db.prepare('insert into steps (idx, step_type, status, metadata, step_payload) values (?, ?, 0, ?, null)')
  for (const row of rows) insert.run(row.idx, row.type, row.metadata ?? null)
  db.close()
  return { root, dbPath }
}

function appendRow(dbPath: string, idx: number, metadata: Uint8Array): void {
  const db = new DatabaseSync(dbPath)
  db.prepare('insert into steps (idx, step_type, status, metadata, step_payload) values (?, 15, 0, ?, null)')
    .run(idx, metadata)
  db.close()
}

describe('step-usage per-request circuit-breaker isolation', () => {
  it('isolates invalid-step circuit-breaking to the offending request without poisoning other sessions', (t) => {
    const bad = makeDb(t, 'sid-bad', [])
    const good = makeDb(t, 'sid-good', [])

    const badCursor = createStepUsageCursor('sid-bad', { dataRoot: bad.root })
    const goodCursor = createStepUsageCursor('sid-good', { dataRoot: good.root })

    appendRow(bad.dbPath, 1, Uint8Array.from([0xff, 0xff, 0xff]))
    assert.equal(badCursor.takeStep(), undefined)
    assert.equal(badCursor.disabled, true, 'offending request must fail closed')

    appendRow(good.dbPath, 1, metadataFor({ input: 500, cached: 100, output: 40, thought: 10 }))
    assert.equal(goodCursor.disabled, false, 'other sessions must not be poisoned')
    assert.deepEqual(goodCursor.takeStep(), {
      inputTokens: 500,
      outputTokens: 40,
      totalTokens: 640,
      cacheReadTokens: 100,
      reasoningTokens: 10,
    })

    // A subsequent request on the same session also starts fresh.
    const nextCursor = createStepUsageCursor('sid-bad', { dataRoot: bad.root })
    assert.equal(nextCursor.disabled, false)
    appendRow(bad.dbPath, 2, metadataFor({ input: 200, output: 20 }))
    assert.equal(nextCursor.takeStep()?.totalTokens, 220)
  })

  it('isolates negative-remainder and inconsistent-total failures per request', (t) => {
    const dbA = makeDb(t, 'sid-neg', [])
    const dbB = makeDb(t, 'sid-ok', [])

    const cursorA = createStepUsageCursor('sid-neg', { dataRoot: dbA.root })
    appendRow(dbA.dbPath, 1, metadataFor({ input: 500, output: 50 }))
    assert.equal(cursorA.takeStep()?.totalTokens, 550)

    const badRec = cursorA.reconcile({
      inputTokens: 100, outputTokens: 10, totalTokens: 110,
      cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0,
    })
    assert.equal(badRec.disabled, true)
    assert.equal(badRec.reason, 'negative-remainder')
    assert.equal(badRec.remainder, undefined)

    const cursorB = createStepUsageCursor('sid-ok', { dataRoot: dbB.root })
    appendRow(dbB.dbPath, 1, metadataFor({ input: 300, output: 30 }))
    assert.equal(cursorB.disabled, false)
    assert.equal(cursorB.takeStep()?.totalTokens, 330)
  })
})

describe('conversation-db readOnly timeout', () => {
  it('defaults to 100ms and fails closed cleanly under an exclusive lock', (t) => {
    assert.equal(DEFAULT_SQLITE_READ_TIMEOUT_MS, 100)
    const { root, dbPath } = makeDb(t, 'sid-lock', [
      { idx: 1, type: 15, metadata: metadataFor({ input: 100, output: 10 }) },
    ])

    // Normal WAL read works with default timeout.
    assert.deepEqual(readAgyModelStepBaseline('sid-lock', { dataRoot: root }), { kind: 'known', index: 1 })

    // Hold an exclusive transaction in rollback mode to force SQLITE_BUSY and verify fail-closed.
    const blocker = new DatabaseSync(dbPath)
    t.after(() => { try { blocker.exec('rollback'); blocker.close() } catch { /* ignore */ } })
    blocker.exec('pragma journal_mode = delete')
    blocker.exec('begin exclusive')
    blocker.prepare('insert into steps (idx, step_type, status, metadata, step_payload) values (2, 15, 0, ?, null)')
      .run(metadataFor({ input: 200, output: 20 }))

    assert.deepEqual(
      readAgyModelStepBaseline('sid-lock', { dataRoot: root, timeoutMs: 20 }),
      { kind: 'unknown' },
    )
    const lockedStep = readAgyModelStepAfter('sid-lock', 1, { dataRoot: root, timeoutMs: 20 })
    assert.equal(lockedStep.kind, 'unknown')
    assert.match(lockedStep.reason ?? '', /locked|busy/i)
  })
})

describe('softYieldTurn token attribution & parked settlement reconciliation', () => {
  it('attributes the interim text step usage on softYieldTurn without double-counting on reconcile', (t) => {
    const { root, dbPath } = makeDb(t, 'sid-soft-yield', [])
    const cursor = createStepUsageCursor('sid-soft-yield', { dataRoot: root })
    const h = harness('soft-yield-usage', 1, { getStepUsage: () => cursor })

    h.recorder.startTurn(prompt('spawn subagent'))
    // Round 1: invoke_subagent tool call
    appendRow(dbPath, 1, metadataFor({ input: 1000, cached: 200, output: 50, thought: 10 }))
    h.recorder.handleUpdate({ sessionUpdate: 'tool_call', toolCallId: 'tc-sub', name: 'invoke_subagent', title: 'invoke_subagent', kind: 'other', status: 'in_progress', rawInput: { Role: 'worker', Prompt: 'work' } } as SessionUpdate)
    h.recorder.handleUpdate(toolStatus('tc-sub', 'completed', { rawOutput: 'dispatched' }))
    // Round 2: interim text before soft yield
    appendRow(dbPath, 2, metadataFor({ input: 1200, cached: 300, output: 40, thought: 5 }))
    h.recorder.handleUpdate(textUpdate('Worker is running in the background.'))

    assert.equal(h.recorder.canSoftYield(), true)
    assert.equal(h.recorder.softYieldTurn(), true)

    const events = validateReleased(h.session)
    const msgs = messagesOf(events)
    assert.equal(msgs.length, 2)
    assert.deepEqual(msgs[0]!.usage, {
      inputTokens: 1000, outputTokens: 50, totalTokens: 1250, cacheReadTokens: 200, reasoningTokens: 10,
    })
    assert.deepEqual(msgs[1]!.usage, {
      inputTokens: 1200, outputTokens: 40, totalTokens: 1540, cacheReadTokens: 300, reasoningTokens: 5,
    })

    // Reconcile against authoritative prompt response carrying both steps -> zero remainder, zero double counting.
    const rec = cursor.reconcile({
      inputTokens: 2200,
      cachedReadTokens: 500,
      cachedWriteTokens: 0,
      outputTokens: 90,
      thoughtTokens: 15,
      totalTokens: 2790,
    })
    assert.equal(rec.matched, true)
    assert.deepEqual(rec.remainder, {
      inputTokens: 0, outputTokens: 0, totalTokens: 0,
      cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0,
    })
  })

  it('reconciles parked natural settlement cleanly without writing orphan events after turn/end', async (t) => {
    const { root, dbPath } = makeDb(t, 'acp-parked-usage', [])
    const warnings: string[] = []
    const sessionId = SessionId('sess-parked-usage')
    const session = Session.create(sessionId, undefined, { ...buildSessionHeader(sessionId, { cwd: '/tmp' }), delegationDepth: 0 })
    let running = false
    const agent = {
      id: sessionId,
      session,
      get status() { return running ? 'running' : 'idle' },
      async runMaintenance<T>(fn: (s: AbortSignal) => Promise<T>): Promise<T> {
        running = true
        try { return await fn(new AbortController().signal) } finally { running = false }
      },
      whenIdle: async () => {},
      send: () => {},
      model: { current: () => undefined },
    } as never

    let settlePrompt!: (r: PromptResponse) => void
    const promptPromise = new Promise<PromptResponse>((r) => { settlePrompt = r })
    let sessionCallbacks: { onUpdate?: (u: SessionUpdate) => void } | undefined

    const link = {
      identity: 'test-link',
      closed: false,
      supportsLoadSession: false,
      conversationDataRoot: root,
      newSession: async () => ({ sessionId: 'acp-parked-usage' }),
      setSessionModel: async () => {},
      setSessionConfigOption: async () => {},
      registerSession: (_id: string, cb: { onUpdate?: (u: SessionUpdate) => void }) => {
        sessionCallbacks = cb
        return () => { sessionCallbacks = undefined }
      },
      prompt: async (_id: string, _blocks: ContentBlock[]) => promptPromise,
      cancel: async () => {},
    }

    const store = {
      get: () => undefined,
      set: async () => {},
      delete: async () => {},
      serialize: async (_k: string, fn: () => Promise<unknown>) => fn(),
      stateOf: () => ({ family: 'agy-acp' as const, turnStarted: true, model: 'gemini-3-pro' }),
      readEngine: () => ({ family: 'agy-acp' as const, turnStarted: true, model: 'gemini-3-pro' }),
      saveEngine: async () => {},
      hydrateEngine: async () => {},
      isChanging: () => false,
    }
    const ctx = {
      logger: { warn: (msg: string) => warnings.push(msg), debug: () => {}, info: () => {} },
      agents: {
        get: () => agent,
        turnBoundaryOf: (s: Session) => {
          const ends = s.snapshotEvents().filter((e) => e.type === 'turn/end').length
          return { lastTurn: ends }
        },
      },
      attachments: { admitPromptContent: async (parts: unknown[]) => parts },
    } as never

    const driver = new AcpAgentDriver({
      ctx,
      pool: { ensureLink: async () => link } as never,
      sessionStore: store as never,
      config: {} as never,
      mcpBridge: { start: async () => {}, releaseTenant: () => {} } as never,
      mcpCatalog: { describeForAgent: () => [], getImageGenGuidance: () => null } as never,
      quietMs: { withText: 20, withoutText: 40 },
    })
    t.after(async () => { await driver.dispose() })

    await driver.admitPrompt(
      agent,
      { requestId: 'req-1' as never, sessionId, mode: 'queue', content: [{ type: 'text', text: 'go' }] },
      new AbortController().signal,
    )
    // Wait until prompt() is active and callbacks are registered.
    for (let i = 0; i < 40 && !sessionCallbacks; i++) await new Promise((r) => setTimeout(r, 5))
    assert.ok(sessionCallbacks)

    appendRow(dbPath, 1, metadataFor({ input: 400, cached: 0, output: 20, thought: 0 }))
    sessionCallbacks!.onUpdate?.({ sessionUpdate: 'tool_call', toolCallId: 'tc-1', name: 'invoke_subagent', title: 'invoke_subagent', kind: 'other', status: 'in_progress', rawInput: { Role: 'worker', Prompt: 'work' } } as SessionUpdate)
    sessionCallbacks!.onUpdate?.(toolStatus('tc-1', 'completed', { rawOutput: 'ok' }))
    appendRow(dbPath, 2, metadataFor({ input: 500, cached: 0, output: 30, thought: 0 }))
    sessionCallbacks!.onUpdate?.(textUpdate('Waiting for worker.'))

    // Wait for soft-yield to close Turn 1 and park the prompt.
    for (let i = 0; i < 60 && session.snapshotEvents().every((e) => e.type !== 'turn/end'); i++) {
      await new Promise((r) => setTimeout(r, 10))
    }
    const seqAtYield = session.seq
    assert.ok(session.snapshotEvents().some((e) => e.type === 'turn/end'))

    // Settle the parked prompt silently with an extra unattributed remainder (100 input tokens).
    settlePrompt({
      stopReason: 'end_turn',
      usage: { inputTokens: 1000, outputTokens: 50, totalTokens: 1050, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0 },
    } as PromptResponse)

    for (let i = 0; i < 60 && warnings.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 10))
    }

    const afterYield = session.snapshotEvents(seqAtYield)
    assert.equal(
      afterYield.some((e) => e.type === 'assistant/message' || e.type === 'assistant/attempt' || e.type.startsWith('step/') || e.type.startsWith('turn/')),
      false,
      'parked silent settlement must not append orphan turn/step/assistant events after turn/end',
    )
    assert.equal(afterYield.length, 1)
    assert.equal(afterYield[0]!.type, 'plugin:agy-acp/telemetry-turn')
    assert.ok(warnings.some((w) => w.includes('100 unattributed remainder tokens')), `expected remainder warning, got: ${warnings.join('; ')}`)
    validateReleased(session)
  })
})
