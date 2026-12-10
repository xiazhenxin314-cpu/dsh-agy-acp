import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  readAgyCompactionBaseline,
  readAgyCompactionStep,
  readAgyModelStepAfter,
  readAgyModelStepBaseline,
} from '../../lib/host/acp/conversation-db.js'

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

function scalar(field: number, value: number): number[] {
  return [...varint(field * 8), ...varint(value)]
}

function bytesField(field: number, body: Uint8Array): number[] {
  return [...varint(field * 8 + 2), ...varint(body.length), ...body]
}

/** Build the `metadata` protobuf of a `step_type = 15` row like agy 1.5.27. */
function metadataFor(buckets: { input?: number; cached?: number; output?: number; thought?: number }): Uint8Array {
  const inner: number[] = []
  if (buckets.input !== undefined) inner.push(...scalar(2, buckets.input))
  if (buckets.output !== undefined) inner.push(...scalar(3, buckets.output))
  if (buckets.cached !== undefined) inner.push(...scalar(5, buckets.cached))
  if (buckets.thought !== undefined) inner.push(...scalar(9, buckets.thought))
  return Uint8Array.from([
    ...scalar(1, 1532),
    ...bytesField(6, Uint8Array.from([1, 2])),
    ...bytesField(9, Uint8Array.from(inner)),
  ])
}

function makeRoot(t: { after(fn: () => void): void }): string {
  const root = mkdtempSync(join(tmpdir(), 'agy-conversation-db-'))
  t.after(() => { rmSync(root, { recursive: true, force: true }) })
  mkdirSync(join(root, 'conversations'), { recursive: true })
  return root
}

interface Row {
  readonly idx: number
  readonly type: number
  readonly metadata?: Uint8Array
  readonly payload?: Uint8Array
}

function writeDb(root: string, sid: string, rows: readonly Row[]): string {
  const path = join(root, 'conversations', `${sid}.db`)
  const db = new DatabaseSync(path)
  db.exec('create table steps (idx integer primary key, step_type integer, status integer, metadata blob, step_payload blob)')
  const insert = db.prepare('insert into steps (idx, step_type, status, metadata, step_payload) values (?, ?, 0, ?, ?)')
  for (const row of rows) insert.run(row.idx, row.type, row.metadata ?? null, row.payload ?? null)
  db.close()
  return path
}

const SUMMARY = '<summary>\n## 任务概览\nwork\n## 后续步骤\nnext\n</summary>'

test('reads the latest compaction step and its summary by idx', (t) => {
  const root = makeRoot(t)
  writeDb(root, 'sid-a', [
    { idx: 2, type: 15, metadata: metadataFor({ input: 1, output: 2 }) },
    { idx: 5, type: 23, payload: Uint8Array.from(Buffer.from('<summary>old</summary>')) },
    { idx: 9, type: 23, payload: Uint8Array.from(Buffer.from(SUMMARY)) },
  ])
  const step = readAgyCompactionStep('sid-a', { dataRoot: root })
  assert.ok(step)
  assert.equal(step.index, 9)
  assert.match(step.summary ?? '', /## 任务概览/)
})

test('a compaction step without a parseable summary keeps the index and reports no summary', (t) => {
  const root = makeRoot(t)
  writeDb(root, 'sid-b', [{ idx: 4, type: 23, payload: Uint8Array.from(Buffer.from('not a summary')) }])
  assert.deepEqual(readAgyCompactionStep('sid-b', { dataRoot: root }), { index: 4, summary: undefined })
  writeDb(root, 'sid-c', [{ idx: 4, type: 23, payload: Uint8Array.from(Buffer.from('<summary>   </summary>')) }])
  assert.deepEqual(readAgyCompactionStep('sid-c', { dataRoot: root }), { index: 4, summary: undefined })
})

test('returns undefined when the database or the compaction step is absent', (t) => {
  const root = makeRoot(t)
  assert.equal(readAgyCompactionStep('missing', { dataRoot: root }), undefined)
  assert.deepEqual(readAgyModelStepBaseline('missing', { dataRoot: root }), { kind: 'absent' })
  writeDb(root, 'sid-d', [{ idx: 1, type: 15, metadata: metadataFor({ input: 1, output: 1 }) }])
  assert.equal(readAgyCompactionStep('sid-d', { dataRoot: root }), undefined)
})

test('rejects unsafe session ids and database files outside the data root', (t) => {
  const root = makeRoot(t)
  assert.equal(readAgyCompactionStep('../../etc/passwd', { dataRoot: root }), undefined)
  assert.deepEqual(readAgyModelStepBaseline('..', { dataRoot: root }), { kind: 'unknown' })
  assert.equal(readAgyModelStepAfter('a/b', 0, { dataRoot: root }).kind, 'unknown')
  const outside = join(root, 'outside.db')
  const db = new DatabaseSync(outside)
  db.exec('create table steps (idx integer, step_type integer, metadata blob, step_payload blob)')
  db.prepare('insert into steps values (1, 23, null, ?)').run(Uint8Array.from(Buffer.from(SUMMARY)))
  db.close()
  symlinkSync(outside, join(root, 'conversations', 'sid-e.db'))
  assert.equal(readAgyCompactionStep('sid-e', { dataRoot: root }), undefined)
})

function appendRow(root: string, sid: string, row: Row): void {
  const db = new DatabaseSync(join(root, 'conversations', `${sid}.db`))
  db.prepare('insert into steps (idx, step_type, status, metadata, step_payload) values (?, ?, 0, ?, ?)')
    .run(row.idx, row.type, row.metadata ?? null, row.payload ?? null)
  db.close()
}

test('baseline skips earlier model calls and later rows map to exact buckets', (t) => {
  const root = makeRoot(t)
  writeDb(root, 'sid-model', [
    { idx: 1, type: 15, metadata: metadataFor({ input: 100, output: 7 }) },
    { idx: 3, type: 23, payload: Uint8Array.from(Buffer.from(SUMMARY)) },
  ])
  assert.deepEqual(readAgyModelStepBaseline('sid-model', { dataRoot: root }), { kind: 'known', index: 1 })
  assert.deepEqual(readAgyModelStepAfter('sid-model', 1, { dataRoot: root }), { kind: 'none' })
  appendRow(root, 'sid-model', {
    idx: 4,
    type: 15,
    metadata: metadataFor({ input: 200, cached: 30, output: 9, thought: 5 }),
  })
  assert.deepEqual(readAgyModelStepAfter('sid-model', 1, { dataRoot: root }), {
    kind: 'step',
    step: { index: 4, inputTokens: 200, cachedReadTokens: 30, outputTokens: 9, reasoningTokens: 5, totalTokens: 239 },
  })
  assert.deepEqual(readAgyModelStepAfter('sid-model', 4, { dataRoot: root }), { kind: 'none' })
})

test('an absent optional bucket is the proto3 default zero', (t) => {
  const root = makeRoot(t)
  // agy 1.5.27 run-4 first model call (W-14): 10854 input, 26 output, 23 thought.
  writeDb(root, 'sid-zero', [{ idx: 1, type: 15, metadata: metadataFor({ input: 10854, output: 26, thought: 23 }) }])
  assert.deepEqual(readAgyModelStepAfter('sid-zero', 0, { dataRoot: root }), {
    kind: 'step',
    step: { index: 1, inputTokens: 10854, cachedReadTokens: 0, outputTokens: 26, reasoningTokens: 23, totalTokens: 10880 },
  })
})

test('malformed protobuf metadata is invalid instead of invented counts', (t) => {
  const root = makeRoot(t)
  writeDb(root, 'sid-bad', [
    // Field 9 claims five bytes but only one follows.
    { idx: 2, type: 15, metadata: Uint8Array.from([0x4a, 0x05, 0x10]) },
    // Field 9 present without the required input/output scalars.
    { idx: 3, type: 15, metadata: Uint8Array.from([...varint(9 * 8 + 2), 0x00]) },
    // Unknown wire type 3 (group) must be refused.
    { idx: 4, type: 15, metadata: Uint8Array.from([0x1b]) },
  ])
  assert.deepEqual(readAgyModelStepAfter('sid-bad', 0, { dataRoot: root }), { kind: 'invalid', index: 2 })
  assert.deepEqual(readAgyModelStepAfter('sid-bad', 2, { dataRoot: root }), { kind: 'invalid', index: 3 })
  assert.deepEqual(readAgyModelStepAfter('sid-bad', 3, { dataRoot: root }), { kind: 'invalid', index: 4 })
})

test('a present but unreadable database reports an unknown baseline, never zero', (t) => {
  const root = makeRoot(t)
  const path = join(root, 'conversations', 'sid-no-table.db')
  const db = new DatabaseSync(path)
  db.exec('create table other (x integer)')
  db.close()
  assert.deepEqual(readAgyModelStepBaseline('sid-no-table', { dataRoot: root }), { kind: 'unknown' })
})

const REAL_ROOT = join(homedir(), '.gemini', 'antigravity-cli')
const RUN4 = '30e1a137-8248-4622-8f8e-4df3eb02dc6f'
const RUN9 = '4107b404-1288-451d-9cf0-d06c1c0e56a9'

test('real agy 1.5.27 run-4 sample reconciles to the recorded response buckets', (t) => {
  if (!existsSync(join(REAL_ROOT, 'conversations', `${RUN4}.db`))) {
    t.skip('real run-4 database is not present on this machine')
    return
  }
  const read = readAgyModelStepAfter(RUN4, 0, { dataRoot: REAL_ROOT })
  assert.equal(read.kind, 'step')
  if (read.kind !== 'step') return
  // PromptResponse for this call (run-4): 10854/0/26/0/23, total 10880.
  assert.deepEqual(read.step, {
    index: 1, inputTokens: 10854, cachedReadTokens: 0, outputTokens: 26, reasoningTokens: 23, totalTokens: 10880,
  })
})

test('real agy 1.5.27 run-9 sample exposes the compaction summary shape', (t) => {
  if (!existsSync(join(REAL_ROOT, 'conversations', `${RUN9}.db`))) {
    t.skip('real run-9 database is not present on this machine')
    return
  }
  const step = readAgyCompactionStep(RUN9, { dataRoot: REAL_ROOT })
  assert.ok(step)
  assert.equal(step.index, 5)
  assert.ok(step.summary !== undefined)
  assert.ok((step.summary ?? '').length > 1000)
})
test('strict baseline distinguishes an empty history from an unreadable database', (t) => {
  const root = makeRoot(t)
  assert.deepEqual(readAgyCompactionBaseline('missing', { dataRoot: root }), { kind: 'absent' })
  assert.deepEqual(readAgyCompactionBaseline('../escape', { dataRoot: root }), { kind: 'unknown' })

  // A readable database with no compaction step is a truthful baseline of zero.
  writeDb(root, 'sid-empty', [{ idx: 1, type: 15, metadata: metadataFor({ input: 1, output: 1 }) }])
  assert.deepEqual(
    readAgyCompactionBaseline('sid-empty', { dataRoot: root }),
    { kind: 'known', index: 0, summary: undefined },
  )

  writeDb(root, 'sid-steps', [
    { idx: 5, type: 23, payload: Uint8Array.from(Buffer.from('<summary>old</summary>')) },
    { idx: 9, type: 23, payload: Uint8Array.from(Buffer.from(SUMMARY)) },
  ])
  const known = readAgyCompactionBaseline('sid-steps', { dataRoot: root })
  assert.equal(known.kind, 'known')
  if (known.kind !== 'known') return
  assert.equal(known.index, 9)
  assert.match(known.summary ?? '', /## 任务概览/)

  // A database without the expected schema is unreadable, never an empty baseline.
  const broken = new DatabaseSync(join(root, 'conversations', 'sid-broken.db'))
  broken.exec('create table other (x integer)')
  broken.close()
  assert.deepEqual(readAgyCompactionBaseline('sid-broken', { dataRoot: root }), { kind: 'unknown' })
})

test('readAgyModelStepAfter distinguishes absent/empty (none) from unreadable database (unknown)', (t) => {
  const root = makeRoot(t)
  assert.deepEqual(readAgyModelStepAfter('missing', 0, { dataRoot: root }), { kind: 'none' })
  const invalidPath = readAgyModelStepAfter('../escape', 0, { dataRoot: root })
  assert.equal(invalidPath.kind, 'unknown')

  const broken = new DatabaseSync(join(root, 'conversations', 'sid-broken-after.db'))
  broken.exec('create table other (x integer)')
  broken.close()
  const brokenRead = readAgyModelStepAfter('sid-broken-after', 0, { dataRoot: root })
  assert.equal(brokenRead.kind, 'unknown')
  if (brokenRead.kind === 'unknown') {
    assert.ok(typeof brokenRead.reason === 'string' && brokenRead.reason.length > 0)
  }
})
