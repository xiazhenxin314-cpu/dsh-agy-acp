/**
 * Per-ACP-request ledger for AGY's mid-turn per-step token usage.
 *
 * The ACP wire reports consumption once, on the `PromptResponse`; AGY also writes
 * every model call's exact buckets to its local database while the turn is still
 * running (W-14/W-15). This module turns those rows into `TokenUsage` for the step
 * that just completed, then reconciles the sum against the authoritative response:
 *
 * - no row at an observed round boundary -> stop attributing individual steps for this request;
 *   a late write cannot be safely matched to the next round. Totals still reconcile;
 * - malformed row -> the source is disabled and warned, no counts are claimed;
 * - at the end, `reconcile(parsed)` returns only the non-negative remainder for
 *   the turn's accounting message (rule 5 of the approved design).
 *
 * One cursor belongs to one ACP prompt request, not to one DSH turn: after a soft
 * yield the same request resumes in a new turn, and resuming with the same cursor
 * keeps one ledger so steps are never counted twice. Create it before sending the
 * prompt (the baseline skips older model calls), pass it to every turn of that
 * request, and call `reconcile(undefined)` on intermediate turn ends.
 *
 * @module host/journal/step-usage
 */
import type { TokenUsage } from '@deepseek-ai/dsh-llm';
import type { AcpParsedTurnUsage } from '../acp/turn-helpers.js';
/** Why the local per-step source was turned off for a request or shared scope. */
export type StepUsageDisableReason = 'invalid-step' | 'negative-remainder' | 'inconsistent-total';
/**
 * Mutable circuit-breaker switch for the local data source. Each request
 * defaults to its own isolated instance so one anomalous turn never poisons
 * other sessions; callers may still pass a shared instance explicitly.
 */
export interface StepUsageSource {
    disabled: boolean;
    reason?: StepUsageDisableReason;
}
export declare function createStepUsageSource(): StepUsageSource;
export interface StepUsageOptions {
    /** AGY data root, for fixtures; defaults to `~/.gemini/antigravity-cli`. */
    readonly dataRoot?: string;
    /** Optional source switch to share; defaults to a fresh per-request switch. */
    readonly source?: StepUsageSource;
    /** Receives one line when the source is disabled. */
    readonly onWarning?: (message: string) => void;
    /**
     * Set only when the caller knows this ACP request is the session's first:
     * an unreadable pre-prompt baseline then cannot hide older rows, so zero is
     * safe. Without it an unreadable baseline falls back to prompt totals.
     */
    readonly fresh?: boolean;
}
/** Why `reconcile` produced no/partial remainder. */
export type StepUsageReconcileReason = 'source-disabled' | 'no-authoritative' | 'no-steps' | 'unknown-baseline' | 'negative-remainder' | 'inconsistent-total';
export interface StepUsageReconcile {
    /**
     * Usage for the turn's final accounting message, or `undefined` to omit it.
     * When nothing was attributed to a step this is the full prompt response,
     * so a turn never loses its usage because the local source is unavailable.
     */
    readonly remainder: TokenUsage | undefined;
    /** True only when at least one step was attributed and no bucket contradicts the response. */
    readonly matched: boolean;
    readonly disabled: boolean;
    readonly reason?: StepUsageReconcileReason;
}
export interface StepUsageCursor {
    readonly acpSessionId: string;
    /** Model calls attributed so far for this request. */
    readonly steps: number;
    readonly disabled: boolean;
    /** Usage for the next completed model call, or `undefined` when none is available yet. */
    takeStep(): TokenUsage | undefined;
    /** Fold the request's authoritative response buckets into the ledger. */
    reconcile(authoritative: AcpParsedTurnUsage | undefined): StepUsageReconcile;
}
/**
 * Open the ledger for one ACP prompt request.
 *
 * Reads the current model-call high-water mark before the prompt is sent, so
 * steps from earlier requests on the same ACP session are never attributed
 * again. Never throws; an unreadable database simply yields no per-step data.
 */
export declare function createStepUsageCursor(acpSessionId: string, options?: StepUsageOptions): StepUsageCursor;
