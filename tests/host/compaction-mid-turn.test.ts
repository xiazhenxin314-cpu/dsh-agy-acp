/** Regression tests for mid-turn auto-compaction reconciliation and deferred catch-up state. */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ContentBlock as AcpContentBlock, PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import {
  readAgyHasModelStepAfter,
  type AgyCompactionBaseline,
} from '../../lib/host/acp/conversation-db.js'
import {
  AGY_COMPACT_PROMPT,
  installAcpCompactionInterceptor,
  type AcpCompactionConversation,
  type MidTurnCompactionCandidate,
} from '../../lib/host/adapter/acp-compaction.js'
import { createAgyCompactionTrigger, shouldTriggerAgyCompaction } from '../../lib/host/adapter/compaction-trigger.js'

const known = (index: number, summary?: string): AgyCompactionBaseline => ({
  kind: 'known',
  index,
  ...(summary === undefined ? {} : { summary }),
})

function agent(status: 'idle' | 'running' = 'idle'): Agent {
  return {
    id: 's-agy',
    status,
    session: { id: 's-agy', surface: { replaceGeneration: 1 }, header: { cwd: '/w' } },
  } as unknown as Agent
}

function createTempDb(rows: Array<{ idx: number; stepType: number }>): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'agy-mid-turn-db-'))
  mkdirSync(join(dir, 'conversations'), { recursive: true })
  const dbPath = join(dir, 'conversations', 'sess-1.db')
  const db = new DatabaseSync(dbPath)
  db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, data BLOB)')
  const insert = db.prepare('INSERT INTO steps (idx, step_type, data) VALUES (?, ?, ?)')
  for (const row of rows) insert.run(row.idx, row.stepType, Buffer.alloc(0))
  db.close()
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

describe('readAgyHasModelStepAfter', () => {
  it('returns false when no step_type = 15 exists after the compaction index and true when one exists', () => {
    const clean = createTempDb([
      { idx: 1, stepType: 15 },
      { idx: 2, stepType: 23 },
      { idx: 3, stepType: 7 },
    ])
    try {
      assert.equal(readAgyHasModelStepAfter('sess-1', 2, { dataRoot: clean.dir }), false)
      assert.equal(readAgyHasModelStepAfter('sess-1', 0, { dataRoot: clean.dir }), true)
    } finally {
      clean.cleanup()
    }

    const withTrailingModel = createTempDb([
      { idx: 1, stepType: 15 },
      { idx: 2, stepType: 23 },
      { idx: 4, stepType: 15 },
    ])
    try {
      assert.equal(readAgyHasModelStepAfter('sess-1', 2, { dataRoot: withTrailingModel.dir }), true)
    } finally {
      withTrailingModel.cleanup()
    }
  })

  it('returns undefined when the database is absent or stepIndex is invalid', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-mid-turn-missing-'))
    try {
      assert.equal(readAgyHasModelStepAfter('missing-session', 2, { dataRoot: dir }), undefined)
      assert.equal(readAgyHasModelStepAfter('missing-session', -1, { dataRoot: dir }), undefined)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('createAgyCompactionTrigger deferred mid-turn catch-up', () => {
  it('preserves mid-turn pending catch-up across a transient non-idle settlement and retries when idle', async () => {
    let stepIndex = 10
    const seenCandidates: Array<MidTurnCompactionCandidate | undefined> = []
    let activeCandidate: MidTurnCompactionCandidate | undefined
    const compactCalls: number[] = []

    const trigger = createAgyCompactionTrigger({
      isAgySession: (id) => id === 's-agy',
      readCompactionStepIndex: () => stepIndex,
      setMidTurnCandidate: (_id, candidate) => { activeCandidate = candidate },
      compactNow: async () => {
        compactCalls.push(1)
        seenCandidates.push(activeCandidate)
      },
    })

    trigger.noteTurnStarted(agent('running'), { acpSessionId: 'acp-1', cwd: '/w' })
    stepIndex = 15 // AGY self-compacted mid-turn
    // Transient non-idle settlement must defer without losing the mid-turn candidate.
    trigger.noteTurnSettled(agent('running'))
    await Promise.resolve()
    assert.equal(compactCalls.length, 0)

    // Next idle settlement (even without a new turn starting) must run the deferred catch-up.
    trigger.noteTurnSettled(agent('idle'))
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    assert.equal(compactCalls.length, 1)
    assert.deepEqual(seenCandidates, [{ acpSessionId: 'acp-1', baselineStepIndex: 10, stepIndex: 15 }])
    assert.equal(activeCandidate, undefined)
  })

  it('preserves mid-turn pending catch-up when compactNow rejects with busy', async () => {
    let stepIndex = 4
    let attempt = 0
    const seenCandidates: Array<MidTurnCompactionCandidate | undefined> = []
    let activeCandidate: MidTurnCompactionCandidate | undefined

    const trigger = createAgyCompactionTrigger({
      isAgySession: (id) => id === 's-agy',
      readCompactionStepIndex: () => stepIndex,
      setMidTurnCandidate: (_id, candidate) => { activeCandidate = candidate },
      compactNow: async () => {
        attempt += 1
        seenCandidates.push(activeCandidate)
        if (attempt === 1) throw Object.assign(new Error('busy'), { code: 'busy' })
      },
    })

    trigger.noteTurnStarted(agent('idle'), { acpSessionId: 'acp-2', cwd: '/w' })
    stepIndex = 9
    trigger.noteTurnSettled(agent('idle'))
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    assert.equal(attempt, 1)

    // Next idle window retries the mid-turn catch-up with the same candidate.
    trigger.noteTurnSettled(agent('idle'))
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    assert.equal(attempt, 2)
    assert.deepEqual(seenCandidates, [
      { acpSessionId: 'acp-2', baselineStepIndex: 4, stepIndex: 9 },
      { acpSessionId: 'acp-2', baselineStepIndex: 4, stepIndex: 9 },
    ])
  })
})

describe('installAcpCompactionInterceptor mid-turn adoption', () => {
  function runInterceptor(input: {
    readonly baselines: AgyCompactionBaseline[]
    readonly hasModelStepAfter?: boolean | undefined
    readonly candidate?: MidTurnCompactionCandidate
  }) {
    const prompts: AcpContentBlock[][] = []
    let readIndex = 0
    let candidate = input.candidate
    const conversation: AcpCompactionConversation = {
      acpSessionId: 'acp-live-1',
      async prompt(prompt): Promise<PromptResponse> {
        prompts.push([...prompt])
        return { stopReason: 'end_turn' }
      },
      async cancel() {},
      registerSession() { return () => {} },
      readCompactionBaseline() {
        const step = input.baselines[Math.min(readIndex, input.baselines.length - 1)]
        readIndex += 1
        return step ?? { kind: 'unknown' }
      },
      hasModelStepAfter: () => input.hasModelStepAfter,
      async retire() {},
      release() {},
    }

    let listener: ((opts: GenerateOptions, next: () => AsyncIterable<StreamChunk>) => AsyncIterable<StreamChunk>) | undefined
    const ctx = {
      on(_event: string, fn: typeof listener) {
        listener = fn
        return () => { listener = undefined }
      },
    } as unknown as Context

    installAcpCompactionInterceptor({
      ctx,
      isAgySession: (id) => id === 's-agy',
      getAgent: () => agent('idle'),
      resolveConversation: async () => conversation,
      consumeMidTurnCandidate: () => {
        const current = candidate
        candidate = undefined
        return current
      },
    })

    return async (): Promise<{ chunks: StreamChunk[]; prompts: AcpContentBlock[][] }> => {
      assert.ok(listener)
      const chunks: StreamChunk[] = []
      const opts = {
        provider: 'agy-acp',
        model: 'gemini-3-pro',
        purpose: 'compaction',
        sessionId: 's-agy',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'history' }] }],
      } as unknown as GenerateOptions
      for await (const chunk of listener(opts, () => (async function* () {})())) chunks.push(chunk)
      return { chunks, prompts }
    }
  }

  it('adopts a verified mid-turn step_type=23 summary without sending a redundant /compact', async () => {
    const run = runInterceptor({
      baselines: [known(42, '## Mid-turn summary\nAlready compacted by AGY.')],
      hasModelStepAfter: false,
      candidate: { acpSessionId: 'acp-live-1', baselineStepIndex: 10, stepIndex: 42 },
    })
    const { chunks, prompts } = await run()
    assert.deepEqual(prompts, [], 'must not send redundant /compact when mid-turn summary is verified')
    assert.deepEqual(
      chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => (chunk as { text: string }).text),
      ['## Mid-turn summary\nAlready compacted by AGY.'],
    )
  })

  it('falls back to /compact when trailing model steps exist after the mid-turn compaction', async () => {
    const run = runInterceptor({
      baselines: [
        known(42, '## Older mid-turn summary'),
        known(55, '## Fresh compaction summary covering trailing steps'),
      ],
      hasModelStepAfter: true,
      candidate: { acpSessionId: 'acp-live-1', baselineStepIndex: 10, stepIndex: 42 },
    })
    const { chunks, prompts } = await run()
    assert.deepEqual(prompts, [[{ type: 'text', text: AGY_COMPACT_PROMPT }]])
    assert.deepEqual(
      chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => (chunk as { text: string }).text),
      ['## Fresh compaction summary covering trailing steps'],
    )
  })

  it('still requires a strictly newer compaction step on manual /compact without a mid-turn candidate', async () => {
    const run = runInterceptor({
      baselines: [known(42, '## Existing summary'), known(42, '## Existing summary')],
      hasModelStepAfter: false,
      candidate: undefined,
    })
    await assert.rejects(run, /produced no NEW compaction step/u)
  })

  it('prioritizes mid-turn over pressure when occupancy is also above 38% and drops superseded catch-up after manual compact', async () => {
    assert.deepEqual(
      shouldTriggerAgyCompaction({
        occupancy: { used: 500_000, size: 1_000_000 },
        baselineStepIndex: 10,
        currentStepIndex: 15,
        turnStarted: true,
      }),
      { compact: true, reason: 'mid-turn' },
    )

    let stepIndex = 10
    let compactCalls = 0
    const trigger = createAgyCompactionTrigger({
      isAgySession: (id) => id === 's-agy',
      readCompactionStepIndex: () => stepIndex,
      compactNow: async () => { compactCalls += 1 },
    })
    trigger.noteTurnStarted(agent('idle'), { acpSessionId: 'acp-sup', cwd: '/w' })
    stepIndex = 15
    // Deferred while queue drains next prompt: records pending without starting compactNow.
    trigger.noteTurnSettled(agent('idle'), { deferStart: true })
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(compactCalls, 0)

    // Manual /compact advances step index to 20 -> preserved mid-turn catch-up for 15 is dropped.
    stepIndex = 20
    trigger.noteTurnSettled(agent('idle'))
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(compactCalls, 0)
  })
})
