/**
 * Read-only, path-restricted access to AGY's local conversation database.
 *
 * AGY (agy 1.5.27) stores each ACP session in
 * `<dataRoot>/conversations/<acpSessionId>.db` (SQLite). Two facts live only
 * there, never on the ACP wire:
 *
 * - `steps.step_type = 15` is one model call; its `metadata` protobuf carries the
 *   exact token buckets in field 9 (2 = uncached input, 5 = cached read,
 *   3 = output, 9 = thought). Verified equal to `PromptResponse.usage` across
 *   independent runs (W-14/W-15).
 * - `steps.step_type = 23` is a compaction step; its `step_payload` holds
 *   `<summary>...</summary>` (W-20).
 *
 * The database is internal AGY state with no public schema, so every read is
 * small, strictly parsed, and fail-closed: a malformed row reports `invalid`
 * instead of inventing counts, and an unreadable database reports `unknown`.
 * Connections are opened read-only, one query per call, and closed again so a
 * long-lived plugin never holds AGY's writer open.
 *
 * @module host/acp/conversation-db
 */
import { existsSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'

/**
 * Default SQLite busy timeout (ms) for short read-only queries against AGY's local SQLite DB.
 *
 * Measured 2026-12-10 across 200 local `~/.gemini/antigravity-cli/conversations` databases: every
 * non-empty one is `journal_mode = wal`, so readers do not block on writers. The timeout therefore
 * only covers checkpoint / exclusive-lock windows and does not turn the 25 ms tool-flush path into a
 * routine stall; a hit is reported once through the F-04 `unknown` warning.
 */
export const DEFAULT_SQLITE_READ_TIMEOUT_MS = 100

/** The directory that contains `conversations/`; overridable for fixtures. */
export interface AgyConversationDbOptions {
  /** AGY data root. Defaults to `~/.gemini/antigravity-cli`. */
  readonly dataRoot?: string
  /** Read-only SQLite busy timeout in milliseconds. Defaults to {@link DEFAULT_SQLITE_READ_TIMEOUT_MS}. */
  readonly timeoutMs?: number
}

/** One model call's exact token buckets, as AGY recorded them locally. */
export interface AgyModelStepUsage {
  /** `steps.idx` of this model call. */
  readonly index: number
  /** Uncached prompt tokens. */
  readonly inputTokens: number
  /** Prompt tokens served from cache (absent field means the proto3 default, 0). */
  readonly cachedReadTokens: number
  /** Completion tokens. */
  readonly outputTokens: number
  /** Reasoning tokens, already a subset of `outputTokens` (0 when absent). */
  readonly reasoningTokens: number
  /** `inputTokens + cachedReadTokens + outputTokens`, matching `PromptResponse.usage.totalTokens`. */
  readonly totalTokens: number
}

/** Result of looking for the next model-call row after a cursor index. */
export type AgyModelStepRead =
  | { readonly kind: 'step'; readonly step: AgyModelStepUsage }
  | { readonly kind: 'invalid'; readonly index: number }
  | { readonly kind: 'none' }
  | { readonly kind: 'unknown'; readonly reason: string }

/** AGY's own latest compaction step: `undefined` means no compaction step exists. */
export interface AgyCompactionStep {
  readonly index: number
  /** Extracted `<summary>` body; `undefined` when the step exists without one. */
  readonly summary: string | undefined
}

interface SqliteStatement {
  get(...parameters: unknown[]): Record<string, unknown> | undefined
}
interface SqliteDatabase {
  prepare(sql: string): SqliteStatement
  close(): void
}
type SqliteCtor = new (path: string, options?: { readOnly?: boolean; timeout?: number }) => SqliteDatabase

function openReadOnly(Ctor: SqliteCtor, path: string, timeoutMs: number): SqliteDatabase {
  const timeout = Number.isFinite(timeoutMs) && timeoutMs >= 0
    ? Math.trunc(timeoutMs)
    : DEFAULT_SQLITE_READ_TIMEOUT_MS
  try {
    return new Ctor(path, { readOnly: true, timeout })
  } catch (error: unknown) {
    const code = (error as { code?: unknown } | null)?.code
    if (code === 'ERR_INVALID_ARG_VALUE' || (error instanceof TypeError && /timeout|option/i.test(error.message))) {
      return new Ctor(path, { readOnly: true })
    }
    throw error
  }
}

let sqliteCtor: SqliteCtor | null | undefined

function loadSqlite(): SqliteCtor | null {
  if (sqliteCtor !== undefined) return sqliteCtor
  try {
    // Loaded lazily: `node:sqlite` is unavailable (or flagged) on some Node builds,
    // and a missing reader must degrade to "no data", never crash the host.
    const require = createRequire(import.meta.url)
    const mod = require('node:sqlite') as { DatabaseSync?: unknown }
    sqliteCtor = typeof mod.DatabaseSync === 'function' ? (mod.DatabaseSync as SqliteCtor) : null
  } catch {
    sqliteCtor = null
  }
  return sqliteCtor
}

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

type DatabasePathState =
  | { readonly kind: 'ok'; readonly path: string }
  | { readonly kind: 'absent' }
  | { readonly kind: 'invalid' }

/** Resolve the database file, distinguishing "no file yet" from "cannot be trusted". */
function resolveDatabase(acpSessionId: string, options?: AgyConversationDbOptions): DatabasePathState {
  if (typeof acpSessionId !== 'string' || !SESSION_ID.test(acpSessionId)) return { kind: 'invalid' }
  const root = options?.dataRoot ?? join(homedir(), '.gemini', 'antigravity-cli')
  if (!isAbsolute(root)) return { kind: 'invalid' }
  const conversations = resolve(root, 'conversations')
  const candidate = resolve(conversations, `${acpSessionId}.db`)
  // A validated id cannot escape, but keep the containment check explicit.
  if (!candidate.startsWith(conversations + sep)) return { kind: 'invalid' }
  if (!existsSync(candidate)) return { kind: 'absent' }
  try {
    const realRoot = realpathSync(conversations)
    const realFile = realpathSync(candidate)
    if (!realFile.startsWith(realRoot + sep)) return { kind: 'invalid' }
    return { kind: 'ok', path: realFile }
  } catch {
    return { kind: 'invalid' }
  }
}

function databasePath(acpSessionId: string, options?: AgyConversationDbOptions): string | undefined {
  const state = resolveDatabase(acpSessionId, options)
  return state.kind === 'ok' ? state.path : undefined
}

function withDatabase<T>(
  acpSessionId: string,
  options: AgyConversationDbOptions | undefined,
  read: (db: SqliteDatabase) => T | undefined,
): T | undefined {
  const path = databasePath(acpSessionId, options)
  if (path === undefined) return undefined
  const Ctor = loadSqlite()
  if (Ctor === null) return undefined
  let db: SqliteDatabase | undefined
  try {
    db = openReadOnly(Ctor, path, options?.timeoutMs ?? DEFAULT_SQLITE_READ_TIMEOUT_MS)
    return read(db)
  } catch {
    return undefined
  } finally {
    try { db?.close() } catch { /* best effort */ }
  }
}

const MAX_TOKEN_COUNT = 1_000_000_000
const MAX_METADATA_BYTES = 1024 * 1024
const MAX_SUMMARY_BYTES = 4 * 1024 * 1024

interface ProtoScalar { readonly node: 'scalar'; readonly field: number; readonly value: number }
interface ProtoBytes { readonly node: 'bytes'; readonly field: number; readonly bytes: Uint8Array }
type ProtoField = ProtoScalar | ProtoBytes

/** Decode one base-128 varint; refuses truncation and values beyond 2^53. */
function readVarint(bytes: Uint8Array, offset: number): { value: number; next: number } | undefined {
  let value = 0
  let shift = 0
  let index = offset
  while (index < bytes.length && shift <= 49) {
    const byte = bytes[index] as number
    index += 1
    value += (byte & 0x7f) * 2 ** shift
    if ((byte & 0x80) === 0) {
      return Number.isSafeInteger(value) ? { value, next: index } : undefined
    }
    shift += 7
  }
  return undefined
}

/**
 * Linear protobuf walker limited to the wire types AGY uses.
 *
 * Groups (wire 3/4) are refused, lengths must fit the buffer, and field numbers
 * must be legal; anything else is `undefined` so a format change cannot be
 * misread as token counts.
 */
function readFields(bytes: Uint8Array): ProtoField[] | undefined {
  const fields: ProtoField[] = []
  let offset = 0
  while (offset < bytes.length) {
    const key = readVarint(bytes, offset)
    if (key === undefined) return undefined
    offset = key.next
    const field = Math.floor(key.value / 8)
    const wire = key.value % 8
    if (field === 0 || field > 0x1fffffff) return undefined
    if (wire === 0) {
      const scalar = readVarint(bytes, offset)
      if (scalar === undefined) return undefined
      offset = scalar.next
      fields.push({ node: 'scalar', field, value: scalar.value })
    } else if (wire === 1) {
      if (offset + 8 > bytes.length) return undefined
      offset += 8
    } else if (wire === 2) {
      const length = readVarint(bytes, offset)
      if (length === undefined) return undefined
      offset = length.next
      if (!Number.isSafeInteger(length.value) || length.value < 0 || offset + length.value > bytes.length) return undefined
      fields.push({ node: 'bytes', field, bytes: bytes.subarray(offset, offset + length.value) })
      offset += length.value
    } else if (wire === 5) {
      if (offset + 4 > bytes.length) return undefined
      offset += 4
    } else {
      return undefined
    }
  }
  return fields
}

function lastScalar(fields: readonly ProtoField[], field: number): number | undefined {
  let found: number | undefined
  for (const entry of fields) {
    if (entry.field === field && entry.node === 'scalar') found = entry.value
  }
  return found
}

function isTokenCount(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 && value <= MAX_TOKEN_COUNT
}

function toBytes(value: unknown): Uint8Array | undefined {
  return value instanceof Uint8Array ? value : undefined
}

function toIndex(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

/** Parse one `step_type = 15` metadata blob into exact buckets, or `undefined`. */
function parseModelStep(index: number, metadata: Uint8Array): AgyModelStepUsage | undefined {
  const top = readFields(metadata)
  if (top === undefined) return undefined
  const accounting = top.filter((entry): entry is ProtoBytes => entry.field === 9 && entry.node === 'bytes')
  if (accounting.length !== 1) return undefined
  const inner = readFields((accounting[0] as ProtoBytes).bytes)
  if (inner === undefined) return undefined
  const inputTokens = lastScalar(inner, 2)
  const outputTokens = lastScalar(inner, 3)
  if (!isTokenCount(inputTokens) || !isTokenCount(outputTokens)) return undefined
  const cachedReadTokens = lastScalar(inner, 5) ?? 0
  const reasoningTokens = lastScalar(inner, 9) ?? 0
  if (!isTokenCount(cachedReadTokens) || !isTokenCount(reasoningTokens)) return undefined
  const totalTokens = inputTokens + cachedReadTokens + outputTokens
  if (!Number.isSafeInteger(totalTokens)) return undefined
  return { index, inputTokens, cachedReadTokens, outputTokens, reasoningTokens, totalTokens }
}

/** Extract the text of the first `<summary>` block, or `undefined` when absent. */
function extractSummary(value: unknown): string | undefined {
  const bytes = toBytes(value)
  if (bytes === undefined || bytes.byteLength > MAX_SUMMARY_BYTES) return undefined
  const text = Buffer.from(bytes).toString('utf8')
  const match = /<summary>([\s\S]*?)<\/summary>/.exec(text)
  const body = match?.[1]?.trim()
  return body !== undefined && body.length > 0 ? body : undefined
}

/**
 * The model-call high-water mark before a prompt.
 *
 * `absent` means no database file exists at the expected path, so it cannot hide
 * older rows; `unknown` means a file exists but the baseline could not be read
 * (lock, wrong schema, path mismatch) and must never be treated as zero.
 */
export type AgyModelStepBaseline =
  | { readonly kind: 'known'; readonly index: number }
  | { readonly kind: 'absent' }
  | { readonly kind: 'unknown' }

export function readAgyModelStepBaseline(
  acpSessionId: string,
  options?: AgyConversationDbOptions,
): AgyModelStepBaseline {
  const state = resolveDatabase(acpSessionId, options)
  if (state.kind === 'absent') return { kind: 'absent' }
  if (state.kind === 'invalid') return { kind: 'unknown' }
  const Ctor = loadSqlite()
  if (Ctor === null) return { kind: 'unknown' }
  let db: SqliteDatabase | undefined
  try {
    db = openReadOnly(Ctor, state.path, options?.timeoutMs ?? DEFAULT_SQLITE_READ_TIMEOUT_MS)
    const row = db.prepare('select max(idx) as last from steps where step_type = 15').get()
    const value = row?.last
    if (value === null || value === undefined) return { kind: 'known', index: 0 }
    const index = toIndex(value)
    return index === undefined ? { kind: 'unknown' } : { kind: 'known', index }
  } catch {
    return { kind: 'unknown' }
  } finally {
    try { db?.close() } catch { /* best effort */ }
  }
}

/**
 * The first model-call row with `idx > afterIndex`.
 *
 * Returns `none` when the database is absent or holds no newer row, `invalid`
 * when a row exists with malformed metadata, and `unknown` when a present
 * database could not be opened or queried (lock timeout, schema error, path
 * mismatch) so callers can distinguish read failures from missing rows.
 */
export function readAgyModelStepAfter(
  acpSessionId: string,
  afterIndex: number,
  options?: AgyConversationDbOptions,
): AgyModelStepRead {
  if (!Number.isSafeInteger(afterIndex) || afterIndex < 0) return { kind: 'none' }
  const state = resolveDatabase(acpSessionId, options)
  if (state.kind === 'absent') return { kind: 'none' }
  if (state.kind === 'invalid') return { kind: 'unknown', reason: 'invalid-database-path' }
  const Ctor = loadSqlite()
  if (Ctor === null) return { kind: 'unknown', reason: 'sqlite-unavailable' }
  let db: SqliteDatabase | undefined
  try {
    db = openReadOnly(Ctor, state.path, options?.timeoutMs ?? DEFAULT_SQLITE_READ_TIMEOUT_MS)
    const row = db.prepare(
      'select idx, metadata from steps where step_type = 15 and idx > ? order by idx limit 1',
    ).get(afterIndex)
    if (row === undefined) return { kind: 'none' }
    const index = toIndex(row.idx)
    if (index === undefined) return { kind: 'invalid', index: afterIndex }
    const metadata = toBytes(row.metadata)
    if (metadata === undefined || metadata.byteLength > MAX_METADATA_BYTES) return { kind: 'invalid', index }
    const step = parseModelStep(index, metadata)
    return step === undefined ? { kind: 'invalid', index } : { kind: 'step', step }
  } catch (error: unknown) {
    return { kind: 'unknown', reason: error instanceof Error && error.message ? error.message : String(error) }
  } finally {
    try { db?.close() } catch { /* best effort */ }
  }
}

/**
 * AGY's own latest compaction step for an ACP session.
 *
 * `undefined` means the database could not be read or holds no `step_type = 23`
 * row (callers fail closed); a present step with `summary: undefined` means the
 * row exists but carries no parseable `<summary>`.
 */
export function readAgyCompactionStep(
  acpSessionId: string,
  options?: AgyConversationDbOptions,
): AgyCompactionStep | undefined {
  return withDatabase(acpSessionId, options, (db) => {
    const row = db.prepare(
      'select idx, step_payload from steps where step_type = 23 order by idx desc limit 1',
    ).get()
    if (row === undefined) return undefined
    const index = toIndex(row.idx)
    if (index === undefined) return undefined
    return { index, summary: extractSummary(row.step_payload) }
  })
}

/**
 * AGY's compaction high-water mark, distinguishing an empty history from an
 * unreadable database.
 *
 * `known` with `index: 0` means the database was read and holds no compaction
 * step yet; `absent` means no database file exists; `unknown` means a file
 * exists but the read failed (lock, wrong schema, path mismatch). Only `known`
 * may be compared against a later read — treating `unknown` as zero would let a
 * stale summary pass as a fresh one, so compaction fails closed instead.
 */
export type AgyCompactionBaseline =
  | { readonly kind: 'known'; readonly index: number; readonly summary: string | undefined }
  | { readonly kind: 'absent' }
  | { readonly kind: 'unknown' }

/**
 * Read the newest compaction step as a strict baseline (see
 * {@link AgyCompactionBaseline}); an empty history is `known` at index 0.
 */
export function readAgyCompactionBaseline(
  acpSessionId: string,
  options?: AgyConversationDbOptions,
): AgyCompactionBaseline {
  const database = resolveDatabase(acpSessionId, options)
  if (database.kind === 'absent') return { kind: 'absent' }
  if (database.kind === 'invalid') return { kind: 'unknown' }
  const Ctor = loadSqlite()
  if (Ctor === null) return { kind: 'unknown' }
  let db: SqliteDatabase | undefined
  try {
    db = openReadOnly(Ctor, database.path, options?.timeoutMs ?? DEFAULT_SQLITE_READ_TIMEOUT_MS)
    const row = db.prepare(
      'select idx, step_payload from steps where step_type = 23 order by idx desc limit 1',
    ).get()
    if (row === undefined) return { kind: 'known', index: 0, summary: undefined }
    const index = toIndex(row.idx)
    if (index === undefined) return { kind: 'unknown' }
    return { kind: 'known', index, summary: extractSummary(row.step_payload) }
  } catch {
    return { kind: 'unknown' }
  } finally {
    try { db?.close() } catch { /* best effort */ }
  }
}

/**
 * Whether any model call (`step_type = 15`) occurred strictly after `afterIndex`.
 *
 * Returns `false` only when the database was read cleanly and no trailing model
 * step exists; returns `undefined` when the database is absent or unreadable so
 * callers fail closed instead of assuming full span coverage.
 */
export function readAgyHasModelStepAfter(
  acpSessionId: string,
  afterIndex: number,
  options?: AgyConversationDbOptions,
): boolean | undefined {
  if (!Number.isSafeInteger(afterIndex) || afterIndex < 0) return undefined
  return withDatabase<boolean>(acpSessionId, options, (db) => {
    const row = db.prepare(
      'select 1 as found from steps where step_type = 15 and idx > ? limit 1',
    ).get(afterIndex)
    return row !== undefined
  })
}
