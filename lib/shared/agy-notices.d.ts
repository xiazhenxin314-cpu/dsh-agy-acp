/**
 * Shared contract between the host and the client for the AGY resume notice and
 * the native background wait job.
 *
 * The notice row answers only "why did this turn start": AGY emitted updates
 * again while a parked prompt waited for background work. It deliberately does
 * NOT claim that a subagent finished — the measured wire facts (W-9) show the
 * main agent resumes from a quiet wait without any subagent-settled frame.
 *
 * The host writes it as the first `user/message` of the resumed turn with
 * `source.kind === AGY_NOTICE_SOURCE`; history seeding for AGY must filter that
 * kind out so the notice is never forwarded to AGY.
 *
 * @module shared/agy-notices
 */
/** Producer kind of the plugin's resume notice (`user/message.source.kind`). */
export declare const AGY_NOTICE_SOURCE = "agy-acp/notice";
/** Same bound as DSH's `CONTEXT_SUMMARY_MAX_CHARS`: the durable one-line account. */
export declare const AGY_NOTICE_MAX_CHARS = 120;
/** Native `ctx.jobs` producer kind of the "still waiting" background job. */
export declare const AGY_WAIT_JOB_KIND = "agy-wait";
/** Fallback label of the wait job when AGY reported no subagent role. */
export declare const AGY_WAIT_JOB_LABEL = "\u7B49\u5F85\u540E\u53F0\u5B50\u4EE3\u7406";
/** Source shape written on the resumed turn's first user message. */
export interface AgyNoticeSource {
    readonly kind: typeof AGY_NOTICE_SOURCE;
    readonly form: 'notice';
    /** One-line account (<= {@link AGY_NOTICE_MAX_CHARS}). */
    readonly summary: string;
    /** Subagent role AGY reported for the settled `invoke_subagent`, when any. */
    readonly role?: string;
    /** How long the parked prompt waited, for the notice's second half. */
    readonly waitDurationMs?: number;
}
/** Optional facts a caller may put in the notice; both are untrusted AGY text / a host measurement. */
export interface AgyNoticeInput {
    readonly role?: string | undefined;
    readonly waitDurationMs?: number | undefined;
}
/** Collapse control characters/newlines and bound an AGY-supplied role. */
export declare function normalizeAgyRole(role: string | undefined): string | undefined;
/** Clamp a summary to the durable bound without splitting a surrogate pair. */
export declare function clampAgySummary(summary: string): string;
/** `1 分 20 秒` / `8 秒` / `2 小时 5 分`; negative or NaN input reads as `0 秒`. */
export declare function formatAgyWaitDuration(waitDurationMs: number): string;
/**
 * The notice's one-line account: why the resumed turn exists.
 * "AGY 已恢复响应" states the measured fact (updates resumed); "有更新" avoids
 * claiming that the subagent itself completed.
 */
export declare function agyNoticeSummary(input?: AgyNoticeInput): string;
/** Build the resume notice source (the caller still supplies the message content). */
export declare function agyNoticeSource(input?: AgyNoticeInput): AgyNoticeSource;
/** Native job label shown while the parked prompt waits. */
export declare function agyWaitJobLabel(role?: string): string;
/** Type guard for consumers that only have `unknown` source data. */
export declare function isAgyNoticeSource(value: unknown): value is AgyNoticeSource;
