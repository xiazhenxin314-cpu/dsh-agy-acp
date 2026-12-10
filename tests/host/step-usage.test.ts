import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  createStepUsageCursor,
  createStepUsageSource,
} from '../../lib/host/journal/step-usage.js'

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

interface Row { readonly idx: number; readonly type: number; readonly metadata?: Uint8Array }

function makeDb(t: { after(fn: () => void): void }, sid: string, rows: readonly Row[]): { root: string; dbPath: string } {
  const root = mkdtempSync(join(tmpdir(), 'agy-step-usage-'))
  t.after(() => { rmSync(root, { recursive: true, force: true }) })
  mkdirSync(join(root, 'conversations'), { recursive: true })
  const dbPath = join(root, 'conversations', `${sid}.db`)
  const db = new DatabaseSync(dbPath)
  db.exec('create table steps (idx integer primary key, step_type integer, status integer, metadata blob, step_payload blob)')
  const insert = db.prepare('insert into steps (idx, step_type, status, metadata, step_payload) values (?, ?, 0, ?, null)')
  for (const row of rows) insert.run(row.idx, row.type, row.metadata ?? null)
  db.close()
  return { root, dbPath }
}

function appendRow(dbPath: string, row: Row): void {
  const db = new DatabaseSync(dbPath)
  db.prepare('insert into steps (idx, step_type, status, metadata, step_payload) values (?, ?, 0, ?, null)')
    .run(row.idx, row.type, row.metadata ?? null)
  db.close()
}

function promptUsage(input: number, cachedRead: number, output: number, thought: number, cachedWrite = 0) {
  return {
    inputTokens: input,
    outputTokens: output,
    cachedReadTokens: cachedRead,
    cachedWriteTokens: cachedWrite,
    thoughtTokens: thought,
    totalTokens: input + cachedRead + cachedWrite + output,
  }
}

test('attributes each completed model call in order and skips the pre-prompt baseline', (t) => {
  const { root, dbPath } = makeDb(t, 'sid-order', [
    { idx: 1, type: 15, metadata: metadataFor({ input: 999, output: 9 }) },
  ])
  const source = createStepUsageSource()
  const cursor = createStepUsageCursor('sid-order', { dataRoot: root, source })
  assert.equal(cursor.steps, 0)

  appendRow(dbPath, { idx: 3, type: 15, metadata: metadataFor({ input: 1000, cached: 200, output: 50, thought: 10 }) })
  assert.deepEqual(cursor.takeStep(), {
    inputTokens: 1000, outputTokens: 50, totalTokens: 1250,
    cacheReadTokens: 200, reasoningTokens: 10,
  })
  appendRow(dbPath, { idx: 5, type: 15, metadata: metadataFor({ input: 2000, cached: 300, output: 60, thought: 20 }) })
  assert.deepEqual(cursor.takeStep(), {
    inputTokens: 2000, outputTokens: 60, totalTokens: 2360,
    cacheReadTokens: 300, reasoningTokens: 20,
  })
  assert.equal(cursor.steps, 2)
  assert.equal(cursor.takeStep(), undefined)
})

test('a delayed row is never assigned to the next round; response usage still reconciles', (t) => {
  const {root, dbPath} = makeDb(t, 'sid-delayed', [])
  const source = createStepUsageSource()
  const cursor = createStepUsageCursor('sid-delayed', { dataRoot: root, source })
  appendRow(dbPath, { idx: 1, type: 15, metadata: metadataFor({ input: 10, output: 2 }) })
  assert.equal(cursor.takeStep()?.totalTokens, 12)
  assert.equal(cursor.takeStep(), undefined)
  appendRow(dbPath, { idx: 2, type: 15, metadata: metadataFor({ input: 20, output: 3 }) })
  assert.equal(cursor.takeStep(), undefined)
  assert.equal(source.disabled, false)
  assert.deepEqual(cursor.reconcile(promptUsage(30, 0, 5, 0)).remainder, {
    inputTokens: 20, outputTokens: 3, totalTokens: 23, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0,
  })
})

test('reconcile turns an exact response into a zero remainder on the final message', (t) => {
  const { root, dbPath } = makeDb(t, 'sid-match', [])
  const source = createStepUsageSource()
  const cursor = createStepUsageCursor('sid-match', { dataRoot: root, source })
  appendRow(dbPath, { idx: 1, type: 15, metadata: metadataFor({ input: 1000, cached: 200, output: 50, thought: 10 }) })
  assert.ok(cursor.takeStep())
  const result = cursor.reconcile(promptUsage(1000, 200, 50, 10))
  assert.equal(result.matched, true)
  assert.equal(result.disabled, false)
  assert.equal(result.reason, undefined)
  assert.deepEqual(result.remainder, {
    inputTokens: 0, outputTokens: 0, totalTokens: 0,
    cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0,
  })
})

test('a negative bucket disables the source and never patches the final message', (t) => {
  const { root, dbPath } = makeDb(t, 'sid-neg', [])
  const source = createStepUsageSource()
  const warnings: string[] = []
  const cursor = createStepUsageCursor('sid-neg', { dataRoot: root, source, onWarning: (m) => warnings.push(m) })
  appendRow(dbPath, { idx: 1, type: 15, metadata: metadataFor({ input: 1000, cached: 200, output: 50, thought: 10 }) })
  assert.ok(cursor.takeStep())
  const result = cursor.reconcile(promptUsage(500, 200, 50, 10))
  assert.deepEqual({ matched: result.matched, disabled: result.disabled, reason: result.reason }, {
    matched: false, disabled: true, reason: 'negative-remainder',
  })
  assert.equal(result.remainder, undefined)
  assert.equal(source.disabled, true)
  assert.equal(source.reason, 'negative-remainder')
  assert.equal(warnings.length, 1)
  appendRow(dbPath, { idx: 3, type: 15, metadata: metadataFor({ input: 1, output: 1 }) })
  assert.equal(cursor.takeStep(), undefined, 'a disabled source never resumes')
})

test('a contradictory total disables the source instead of writing an oversized remainder', (t) => {
  const { root, dbPath } = makeDb(t, 'sid-total', [])
  const source = createStepUsageSource()
  const cursor = createStepUsageCursor('sid-total', { dataRoot: root, source })
  appendRow(dbPath, { idx: 1, type: 15, metadata: metadataFor({ input: 10, output: 5 }) })
  assert.ok(cursor.takeStep())
  const result = cursor.reconcile({
    inputTokens: 20, outputTokens: 5, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 20,
  })
  assert.deepEqual({ disabled: result.disabled, reason: result.reason, remainder: result.remainder }, {
    disabled: true, reason: 'inconsistent-total', remainder: undefined,
  })
  assert.equal(source.reason, 'inconsistent-total')
})

test('a soft-yield turn end keeps one ledger and the next turn reconciles both steps', (t) => {
  const { root, dbPath } = makeDb(t, 'sid-yield', [])
  const source = createStepUsageSource()
  const cursor = createStepUsageCursor('sid-yield', { dataRoot: root, source })
  appendRow(dbPath, { idx: 1, type: 15, metadata: metadataFor({ input: 1000, cached: 200, output: 50, thought: 10 }) })
  assert.ok(cursor.takeStep())
  const mid = cursor.reconcile(undefined)
  assert.deepEqual({ matched: mid.matched, disabled: mid.disabled, reason: mid.reason, remainder: mid.remainder }, {
    matched: false, disabled: false, reason: 'no-authoritative', remainder: undefined,
  })
  appendRow(dbPath, { idx: 3, type: 15, metadata: metadataFor({ input: 2000, cached: 300, output: 60, thought: 20 }) })
  assert.ok(cursor.takeStep())
  const final = cursor.reconcile(promptUsage(3000, 500, 110, 30))
  assert.equal(cursor.steps, 2)
  assert.equal(final.matched, true)
  assert.equal(final.disabled, false)
  assert.deepEqual(final.remainder, {
    inputTokens: 0, outputTokens: 0, totalTokens: 0,
    cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0,
  })
})

test('no database yields no per-step claims and never a fabricated zero', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agy-step-empty-'))
  t.after(() => { rmSync(root, { recursive: true, force: true }) })
  const source = createStepUsageSource()
  const cursor = createStepUsageCursor('sid-none', { dataRoot: root, source })
  assert.equal(cursor.takeStep(), undefined)
  const result = cursor.reconcile(promptUsage(100, 0, 20, 5))
  assert.deepEqual({ matched: result.matched, disabled: result.disabled, reason: result.reason }, {
    matched: false, disabled: false, reason: 'no-steps',
  })
  assert.deepEqual(result.remainder, {
    inputTokens: 100, outputTokens: 20, totalTokens: 120,
    cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 5,
  })
})

test('a malformed step disables the source at once and warns once', (t) => {
  const { root, dbPath } = makeDb(t, 'sid-bad', [])
  const source = createStepUsageSource()
  const warnings: string[] = []
  const cursor = createStepUsageCursor('sid-bad', { dataRoot: root, source, onWarning: (m) => warnings.push(m) })
  // Written after the baseline, like a row AGY persists during the turn.
  appendRow(dbPath, { idx: 1, type: 15, metadata: Uint8Array.from([0x4a, 0x05, 0x10]) })
  assert.equal(cursor.takeStep(), undefined)
  assert.equal(source.disabled, true)
  assert.equal(source.reason, 'invalid-step')
  assert.equal(warnings.length, 1)
  appendRow(dbPath, { idx: 3, type: 15, metadata: metadataFor({ input: 1, output: 1 }) })
  assert.equal(cursor.takeStep(), undefined)
  // Nothing was attributed, so the final message still gets the full prompt usage.
  const result = cursor.reconcile(promptUsage(7, 0, 3, 1))
  assert.deepEqual({ disabled: result.disabled, reason: result.reason }, { disabled: true, reason: 'source-disabled' })
  assert.deepEqual(result.remainder, {
    inputTokens: 7, outputTokens: 3, totalTokens: 10,
    cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 1,
  })
})

test('an unknown baseline never consumes older rows and falls back to prompt totals', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agy-step-locked-'))
  t.after(() => { rmSync(root, { recursive: true, force: true }) })
  mkdirSync(join(root, 'conversations'), { recursive: true })
  const dbPath = join(root, 'conversations', 'sid-locked.db')
  const seed = new DatabaseSync(dbPath)
  seed.exec('create table other (x integer)')
  seed.close()
  const source = createStepUsageSource()
  const cursor = createStepUsageCursor('sid-locked', { dataRoot: root, source })
  // The table appears afterwards with a row an earlier request could have written.
  const db = new DatabaseSync(dbPath)
  db.exec('create table steps (idx integer primary key, step_type integer, status integer, metadata blob, step_payload blob)')
  db.prepare('insert into steps (idx, step_type, status, metadata, step_payload) values (1, 15, 0, ?, null)')
    .run(metadataFor({ input: 111, output: 11 }))
  db.close()
  assert.equal(cursor.takeStep(), undefined)
  const result = cursor.reconcile(promptUsage(50, 0, 5, 1))
  assert.deepEqual({ matched: result.matched, disabled: result.disabled, reason: result.reason }, {
    matched: false, disabled: false, reason: 'unknown-baseline',
  })
  assert.deepEqual(result.remainder, {
    inputTokens: 50, outputTokens: 5, totalTokens: 55,
    cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 1,
  })
  assert.equal(source.disabled, false, 'an unknown baseline is per cursor, not a broken source')
})

test('a bridged isolated data root under the isolated HOME is honored', (t) => {
  const isolatedHome = mkdtempSync(join(tmpdir(), 'agy-bridged-home-'))
  t.after(() => { rmSync(isolatedHome, { recursive: true, force: true }) })
  // What bridged-pool injects into AcpAgentLink: <isolatedHome>/.gemini/antigravity-cli
  const dataRoot = join(isolatedHome, '.gemini', 'antigravity-cli')
  mkdirSync(join(dataRoot, 'conversations'), { recursive: true })
  const dbPath = join(dataRoot, 'conversations', 'sid-bridged.db')
  const seed = new DatabaseSync(dbPath)
  seed.exec('create table steps (idx integer primary key, step_type integer, status integer, metadata blob, step_payload blob)')
  seed.close()
  const cursor = createStepUsageCursor('sid-bridged', { dataRoot, source: createStepUsageSource() })
  const db = new DatabaseSync(dbPath)
  db.prepare('insert into steps (idx, step_type, status, metadata, step_payload) values (1, 15, 0, ?, null)')
    .run(metadataFor({ input: 42, cached: 7, output: 3, thought: 1 }))
  db.close()
  assert.deepEqual(cursor.takeStep(), {
    inputTokens: 42, outputTokens: 3, totalTokens: 52,
    cacheReadTokens: 7, reasoningTokens: 1,
  })
})
test('fresh:true trusts zero when the caller owns the first request', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agy-step-fresh-'))
  t.after(() => { rmSync(root, { recursive: true, force: true }) })
  mkdirSync(join(root, 'conversations'), { recursive: true })
  const dbPath = join(root, 'conversations', 'sid-fresh.db')
  const seed = new DatabaseSync(dbPath)
  seed.exec('create table other (x integer)')
  seed.close()
  const cursor = createStepUsageCursor('sid-fresh', { dataRoot: root, source: createStepUsageSource(), fresh: true })
  const db = new DatabaseSync(dbPath)
  db.exec('create table steps (idx integer primary key, step_type integer, status integer, metadata blob, step_payload blob)')
  db.prepare('insert into steps (idx, step_type, status, metadata, step_payload) values (1, 15, 0, ?, null)')
    .run(metadataFor({ input: 111, output: 11 }))
  db.close()
  assert.deepEqual(cursor.takeStep(), {
    inputTokens: 111, outputTokens: 11, totalTokens: 122,
    cacheReadTokens: 0, reasoningTokens: 0,
  })
})
test('real agy 1.5.27 run-4 sample: 10854/0/26/23 attributes and reconciles exactly', (t) => {
  // Fixed numbers from the recorded probe: PromptResponse 10854 input, 0 cached,
  // 26 output, 23 thought, total 10880; the database row carries the same buckets.
  const { root, dbPath } = makeDb(t, 'sid-w14', [])
  const source = createStepUsageSource()
  const cursor = createStepUsageCursor('sid-w14', { dataRoot: root, source })
  appendRow(dbPath, { idx: 1, type: 15, metadata: metadataFor({ input: 10854, output: 26, thought: 23 }) })
  assert.deepEqual(cursor.takeStep(), {
    inputTokens: 10854, outputTokens: 26, totalTokens: 10880,
    cacheReadTokens: 0, reasoningTokens: 23,
  })
  const result = cursor.reconcile(promptUsage(10854, 0, 26, 23))
  assert.equal(result.matched, true)
  assert.deepEqual(result.remainder, {
    inputTokens: 0, outputTokens: 0, totalTokens: 0,
    cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0,
  })
})

test('unreadable database during takeStep warns once, stops per-step claims, and keeps reconcile authoritative', (t) => {
  const { root, dbPath } = makeDb(t, 'sid-unreadable-mid', [])
  const warnings: string[] = []
  const source = createStepUsageSource()
  const cursor = createStepUsageCursor('sid-unreadable-mid', {
    dataRoot: root,
    source,
    onWarning: (msg) => warnings.push(msg),
  })
  // Corrupt the schema mid-request so readAgyModelStepAfter returns kind: 'unknown'.
  const db = new DatabaseSync(dbPath)
  db.exec('drop table steps')
  db.close()

  assert.equal(cursor.takeStep(), undefined)
  assert.equal(cursor.disabled, false)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0] ?? '', /per-step usage read failed/)
  // Subsequent calls are latched by missedRound without repeating warnings.
  assert.equal(cursor.takeStep(), undefined)
  assert.equal(warnings.length, 1)

  const reconciled = cursor.reconcile(promptUsage(500, 100, 50, 10))
  assert.equal(reconciled.disabled, false)
  assert.deepEqual(reconciled.remainder, {
    inputTokens: 500,
    outputTokens: 50,
    totalTokens: 650,
    cacheReadTokens: 100,
    cacheWriteTokens: 0,
    reasoningTokens: 10,
  })
})
