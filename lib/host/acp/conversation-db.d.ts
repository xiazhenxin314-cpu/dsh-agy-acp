/**
 * Default SQLite busy timeout (ms) for short read-only queries against AGY's local SQLite DB.
 *
 * Measured 2026-12-10 across 200 local `~/.gemini/antigravity-cli/conversations` databases: every
 * non-empty one is `journal_mode = wal`, so readers do not block on writers. The timeout therefore
 * only covers checkpoint / exclusive-lock windows and does not turn the 25 ms tool-flush path into a
 * routine stall; a hit is reported once through the F-04 `unknown` warning.
 */
export declare const DEFAULT_SQLITE_READ_TIMEOUT_MS = 100;
/** The directory that contains `conversations/`; overridable for fixtures. */
export interface AgyConversationDbOptions {
    /** AGY data root. Defaults to `~/.gemini/antigravity-cli`. */
    readonly dataRoot?: string;
    /** Read-only SQLite busy timeout in milliseconds. Defaults to {@link DEFAULT_SQLITE_READ_TIMEOUT_MS}. */
    readonly timeoutMs?: number;
}
/** One model call's exact token buckets, as AGY recorded them locally. */
export interface AgyModelStepUsage {
    /** `steps.idx` of this model call. */
    readonly index: number;
    /** Uncached prompt tokens. */
    readonly inputTokens: number;
    /** Prompt tokens served from cache (absent field means the proto3 default, 0). */
    readonly cachedReadTokens: number;
    /** Completion tokens. */
    readonly outputTokens: number;
    /** Reasoning tokens, already a subset of `outputTokens` (0 when absent). */
    readonly reasoningTokens: number;
    /** `inputTokens + cachedReadTokens + outputTokens`, matching `PromptResponse.usage.totalTokens`. */
    readonly totalTokens: number;
}
/** Result of looking for the next model-call row after a cursor index. */
export type AgyModelStepRead = {
    readonly kind: 'step';
    readonly step: AgyModelStepUsage;
} | {
    readonly kind: 'invalid';
    readonly index: number;
} | {
    readonly kind: 'none';
} | {
    readonly kind: 'unknown';
    readonly reason: string;
};
/** AGY's own latest compaction step: `undefined` means no compaction step exists. */
export interface AgyCompactionStep {
    readonly index: number;
    /** Extracted `<summary>` body; `undefined` when the step exists without one. */
    readonly summary: string | undefined;
}
/**
 * The model-call high-water mark before a prompt.
 *
 * `absent` means no database file exists at the expected path, so it cannot hide
 * older rows; `unknown` means a file exists but the baseline could not be read
 * (lock, wrong schema, path mismatch) and must never be treated as zero.
 */
export type AgyModelStepBaseline = {
    readonly kind: 'known';
    readonly index: number;
} | {
    readonly kind: 'absent';
} | {
    readonly kind: 'unknown';
};
export declare function readAgyModelStepBaseline(acpSessionId: string, options?: AgyConversationDbOptions): AgyModelStepBaseline;
/**
 * The first model-call row with `idx > afterIndex`.
 *
 * Returns `none` when the database is absent or holds no newer row, `invalid`
 * when a row exists with malformed metadata, and `unknown` when a present
 * database could not be opened or queried (lock timeout, schema error, path
 * mismatch) so callers can distinguish read failures from missing rows.
 */
export declare function readAgyModelStepAfter(acpSessionId: string, afterIndex: number, options?: AgyConversationDbOptions): AgyModelStepRead;
/**
 * AGY's own latest compaction step for an ACP session.
 *
 * `undefined` means the database could not be read or holds no `step_type = 23`
 * row (callers fail closed); a present step with `summary: undefined` means the
 * row exists but carries no parseable `<summary>`.
 */
export declare function readAgyCompactionStep(acpSessionId: string, options?: AgyConversationDbOptions): AgyCompactionStep | undefined;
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
export type AgyCompactionBaseline = {
    readonly kind: 'known';
    readonly index: number;
    readonly summary: string | undefined;
} | {
    readonly kind: 'absent';
} | {
    readonly kind: 'unknown';
};
/**
 * Read the newest compaction step as a strict baseline (see
 * {@link AgyCompactionBaseline}); an empty history is `known` at index 0.
 */
export declare function readAgyCompactionBaseline(acpSessionId: string, options?: AgyConversationDbOptions): AgyCompactionBaseline;
/**
 * Whether any model call (`step_type = 15`) occurred strictly after `afterIndex`.
 *
 * Returns `false` only when the database was read cleanly and no trailing model
 * step exists; returns `undefined` when the database is absent or unreadable so
 * callers fail closed instead of assuming full span coverage.
 */
export declare function readAgyHasModelStepAfter(acpSessionId: string, afterIndex: number, options?: AgyConversationDbOptions): boolean | undefined;
