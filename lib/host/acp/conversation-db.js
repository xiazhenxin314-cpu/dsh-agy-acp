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
import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve, sep } from 'node:path';
/**
 * Default SQLite busy timeout (ms) for short read-only queries against AGY's local SQLite DB.
 *
 * Measured 2026-12-10 across 200 local `~/.gemini/antigravity-cli/conversations` databases: every
 * non-empty one is `journal_mode = wal`, so readers do not block on writers. The timeout therefore
 * only covers checkpoint / exclusive-lock windows and does not turn the 25 ms tool-flush path into a
 * routine stall; a hit is reported once through the F-04 `unknown` warning.
 */
export const DEFAULT_SQLITE_READ_TIMEOUT_MS = 100;
function openReadOnly(Ctor, path, timeoutMs) {
    const timeout = Number.isFinite(timeoutMs) && timeoutMs >= 0
        ? Math.trunc(timeoutMs)
        : DEFAULT_SQLITE_READ_TIMEOUT_MS;
    try {
        return new Ctor(path, { readOnly: true, timeout });
    }
    catch (error) {
        const code = error?.code;
        if (code === 'ERR_INVALID_ARG_VALUE' || (error instanceof TypeError && /timeout|option/i.test(error.message))) {
            return new Ctor(path, { readOnly: true });
        }
        throw error;
    }
}
let sqliteCtor;
function loadSqlite() {
    if (sqliteCtor !== undefined)
        return sqliteCtor;
    try {
        // Loaded lazily: `node:sqlite` is unavailable (or flagged) on some Node builds,
        // and a missing reader must degrade to "no data", never crash the host.
        const require = createRequire(import.meta.url);
        const mod = require('node:sqlite');
        sqliteCtor = typeof mod.DatabaseSync === 'function' ? mod.DatabaseSync : null;
    }
    catch {
        sqliteCtor = null;
    }
    return sqliteCtor;
}
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/** Resolve the database file, distinguishing "no file yet" from "cannot be trusted". */
function resolveDatabase(acpSessionId, options) {
    if (typeof acpSessionId !== 'string' || !SESSION_ID.test(acpSessionId))
        return { kind: 'invalid' };
    const root = options?.dataRoot ?? join(homedir(), '.gemini', 'antigravity-cli');
    if (!isAbsolute(root))
        return { kind: 'invalid' };
    const conversations = resolve(root, 'conversations');
    const candidate = resolve(conversations, `${acpSessionId}.db`);
    // A validated id cannot escape, but keep the containment check explicit.
    if (!candidate.startsWith(conversations + sep))
        return { kind: 'invalid' };
    if (!existsSync(candidate))
        return { kind: 'absent' };
    try {
        const realRoot = realpathSync(conversations);
        const realFile = realpathSync(candidate);
        if (!realFile.startsWith(realRoot + sep))
            return { kind: 'invalid' };
        return { kind: 'ok', path: realFile };
    }
    catch {
        return { kind: 'invalid' };
    }
}
function databasePath(acpSessionId, options) {
    const state = resolveDatabase(acpSessionId, options);
    return state.kind === 'ok' ? state.path : undefined;
}
function withDatabase(acpSessionId, options, read) {
    const path = databasePath(acpSessionId, options);
    if (path === undefined)
        return undefined;
    const Ctor = loadSqlite();
    if (Ctor === null)
        return undefined;
    let db;
    try {
        db = openReadOnly(Ctor, path, options?.timeoutMs ?? DEFAULT_SQLITE_READ_TIMEOUT_MS);
        return read(db);
    }
    catch {
        return undefined;
    }
    finally {
        try {
            db?.close();
        }
        catch { /* best effort */ }
    }
}
const MAX_TOKEN_COUNT = 1_000_000_000;
const MAX_METADATA_BYTES = 1024 * 1024;
const MAX_SUMMARY_BYTES = 4 * 1024 * 1024;
/** Decode one base-128 varint; refuses truncation and values beyond 2^53. */
function readVarint(bytes, offset) {
    let value = 0;
    let shift = 0;
    let index = offset;
    while (index < bytes.length && shift <= 49) {
        const byte = bytes[index];
        index += 1;
        value += (byte & 0x7f) * 2 ** shift;
        if ((byte & 0x80) === 0) {
            return Number.isSafeInteger(value) ? { value, next: index } : undefined;
        }
        shift += 7;
    }
    return undefined;
}
/**
 * Linear protobuf walker limited to the wire types AGY uses.
 *
 * Groups (wire 3/4) are refused, lengths must fit the buffer, and field numbers
 * must be legal; anything else is `undefined` so a format change cannot be
 * misread as token counts.
 */
function readFields(bytes) {
    const fields = [];
    let offset = 0;
    while (offset < bytes.length) {
        const key = readVarint(bytes, offset);
        if (key === undefined)
            return undefined;
        offset = key.next;
        const field = Math.floor(key.value / 8);
        const wire = key.value % 8;
        if (field === 0 || field > 0x1fffffff)
            return undefined;
        if (wire === 0) {
            const scalar = readVarint(bytes, offset);
            if (scalar === undefined)
                return undefined;
            offset = scalar.next;
            fields.push({ node: 'scalar', field, value: scalar.value });
        }
        else if (wire === 1) {
            if (offset + 8 > bytes.length)
                return undefined;
            offset += 8;
        }
        else if (wire === 2) {
            const length = readVarint(bytes, offset);
            if (length === undefined)
                return undefined;
            offset = length.next;
            if (!Number.isSafeInteger(length.value) || length.value < 0 || offset + length.value > bytes.length)
                return undefined;
            fields.push({ node: 'bytes', field, bytes: bytes.subarray(offset, offset + length.value) });
            offset += length.value;
        }
        else if (wire === 5) {
            if (offset + 4 > bytes.length)
                return undefined;
            offset += 4;
        }
        else {
            return undefined;
        }
    }
    return fields;
}
function lastScalar(fields, field) {
    let found;
    for (const entry of fields) {
        if (entry.field === field && entry.node === 'scalar')
            found = entry.value;
    }
    return found;
}
function isTokenCount(value) {
    return value !== undefined && Number.isSafeInteger(value) && value >= 0 && value <= MAX_TOKEN_COUNT;
}
function toBytes(value) {
    return value instanceof Uint8Array ? value : undefined;
}
function toIndex(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
/** Parse one `step_type = 15` metadata blob into exact buckets, or `undefined`. */
function parseModelStep(index, metadata) {
    const top = readFields(metadata);
    if (top === undefined)
        return undefined;
    const accounting = top.filter((entry) => entry.field === 9 && entry.node === 'bytes');
    if (accounting.length !== 1)
        return undefined;
    const inner = readFields(accounting[0].bytes);
    if (inner === undefined)
        return undefined;
    const inputTokens = lastScalar(inner, 2);
    const outputTokens = lastScalar(inner, 3);
    if (!isTokenCount(inputTokens) || !isTokenCount(outputTokens))
        return undefined;
    const cachedReadTokens = lastScalar(inner, 5) ?? 0;
    const reasoningTokens = lastScalar(inner, 9) ?? 0;
    if (!isTokenCount(cachedReadTokens) || !isTokenCount(reasoningTokens))
        return undefined;
    const totalTokens = inputTokens + cachedReadTokens + outputTokens;
    if (!Number.isSafeInteger(totalTokens))
        return undefined;
    return { index, inputTokens, cachedReadTokens, outputTokens, reasoningTokens, totalTokens };
}
/** Extract the text of the first `<summary>` block, or `undefined` when absent. */
function extractSummary(value) {
    const bytes = toBytes(value);
    if (bytes === undefined || bytes.byteLength > MAX_SUMMARY_BYTES)
        return undefined;
    const text = Buffer.from(bytes).toString('utf8');
    const match = /<summary>([\s\S]*?)<\/summary>/.exec(text);
    const body = match?.[1]?.trim();
    return body !== undefined && body.length > 0 ? body : undefined;
}
export function readAgyModelStepBaseline(acpSessionId, options) {
    const state = resolveDatabase(acpSessionId, options);
    if (state.kind === 'absent')
        return { kind: 'absent' };
    if (state.kind === 'invalid')
        return { kind: 'unknown' };
    const Ctor = loadSqlite();
    if (Ctor === null)
        return { kind: 'unknown' };
    let db;
    try {
        db = openReadOnly(Ctor, state.path, options?.timeoutMs ?? DEFAULT_SQLITE_READ_TIMEOUT_MS);
        const row = db.prepare('select max(idx) as last from steps where step_type = 15').get();
        const value = row?.last;
        if (value === null || value === undefined)
            return { kind: 'known', index: 0 };
        const index = toIndex(value);
        return index === undefined ? { kind: 'unknown' } : { kind: 'known', index };
    }
    catch {
        return { kind: 'unknown' };
    }
    finally {
        try {
            db?.close();
        }
        catch { /* best effort */ }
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
export function readAgyModelStepAfter(acpSessionId, afterIndex, options) {
    if (!Number.isSafeInteger(afterIndex) || afterIndex < 0)
        return { kind: 'none' };
    const state = resolveDatabase(acpSessionId, options);
    if (state.kind === 'absent')
        return { kind: 'none' };
    if (state.kind === 'invalid')
        return { kind: 'unknown', reason: 'invalid-database-path' };
    const Ctor = loadSqlite();
    if (Ctor === null)
        return { kind: 'unknown', reason: 'sqlite-unavailable' };
    let db;
    try {
        db = openReadOnly(Ctor, state.path, options?.timeoutMs ?? DEFAULT_SQLITE_READ_TIMEOUT_MS);
        const row = db.prepare('select idx, metadata from steps where step_type = 15 and idx > ? order by idx limit 1').get(afterIndex);
        if (row === undefined)
            return { kind: 'none' };
        const index = toIndex(row.idx);
        if (index === undefined)
            return { kind: 'invalid', index: afterIndex };
        const metadata = toBytes(row.metadata);
        if (metadata === undefined || metadata.byteLength > MAX_METADATA_BYTES)
            return { kind: 'invalid', index };
        const step = parseModelStep(index, metadata);
        return step === undefined ? { kind: 'invalid', index } : { kind: 'step', step };
    }
    catch (error) {
        return { kind: 'unknown', reason: error instanceof Error && error.message ? error.message : String(error) };
    }
    finally {
        try {
            db?.close();
        }
        catch { /* best effort */ }
    }
}
/**
 * AGY's own latest compaction step for an ACP session.
 *
 * `undefined` means the database could not be read or holds no `step_type = 23`
 * row (callers fail closed); a present step with `summary: undefined` means the
 * row exists but carries no parseable `<summary>`.
 */
export function readAgyCompactionStep(acpSessionId, options) {
    return withDatabase(acpSessionId, options, (db) => {
        const row = db.prepare('select idx, step_payload from steps where step_type = 23 order by idx desc limit 1').get();
        if (row === undefined)
            return undefined;
        const index = toIndex(row.idx);
        if (index === undefined)
            return undefined;
        return { index, summary: extractSummary(row.step_payload) };
    });
}
/**
 * Read the newest compaction step as a strict baseline (see
 * {@link AgyCompactionBaseline}); an empty history is `known` at index 0.
 */
export function readAgyCompactionBaseline(acpSessionId, options) {
    const database = resolveDatabase(acpSessionId, options);
    if (database.kind === 'absent')
        return { kind: 'absent' };
    if (database.kind === 'invalid')
        return { kind: 'unknown' };
    const Ctor = loadSqlite();
    if (Ctor === null)
        return { kind: 'unknown' };
    let db;
    try {
        db = openReadOnly(Ctor, database.path, options?.timeoutMs ?? DEFAULT_SQLITE_READ_TIMEOUT_MS);
        const row = db.prepare('select idx, step_payload from steps where step_type = 23 order by idx desc limit 1').get();
        if (row === undefined)
            return { kind: 'known', index: 0, summary: undefined };
        const index = toIndex(row.idx);
        if (index === undefined)
            return { kind: 'unknown' };
        return { kind: 'known', index, summary: extractSummary(row.step_payload) };
    }
    catch {
        return { kind: 'unknown' };
    }
    finally {
        try {
            db?.close();
        }
        catch { /* best effort */ }
    }
}
/**
 * Whether any model call (`step_type = 15`) occurred strictly after `afterIndex`.
 *
 * Returns `false` only when the database was read cleanly and no trailing model
 * step exists; returns `undefined` when the database is absent or unreadable so
 * callers fail closed instead of assuming full span coverage.
 */
export function readAgyHasModelStepAfter(acpSessionId, afterIndex, options) {
    if (!Number.isSafeInteger(afterIndex) || afterIndex < 0)
        return undefined;
    return withDatabase(acpSessionId, options, (db) => {
        const row = db.prepare('select 1 as found from steps where step_type = 15 and idx > ? limit 1').get(afterIndex);
        return row !== undefined;
    });
}
//# sourceMappingURL=conversation-db.js.map