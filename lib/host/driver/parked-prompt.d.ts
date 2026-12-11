/**
 * Parked (detached) ACP prompt state machine for async subagent waits.
 *
 * Measured behaviour (WIRE-FACTS W-9/W-10): `session/prompt` stays open while AGY
 * waits for its subagent, so the DSH turn would look "running" for minutes even
 * after the interim answer landed. This module soft-closes Turn T (reason
 * `completed`, no fabricated settlements), keeps watching the *same* ACP request,
 * registers a native `agy-wait` job row, and opens Turn T+1 when AGY starts
 * speaking again. It never sends a second prompt for the resumed turn.
 *
 * Cancellation is ACP-first: send `session/cancel` (one wire notification), then
 * wait for the peer to settle the prompt. A local SDK abort is never used to
 * pretend settlement happened; it is only the last resort after a timeout, and
 * that path reports {@link AcpCancelUnconfirmedError} so the caller voids the ACP
 * binding instead of reusing it.
 *
 * @module host/driver/parked-prompt
 */
import type { SessionUpdate } from '@agentclientprotocol/sdk';
import type { Context } from '@deepseek-ai/cordis';
import { AcpCancelUnconfirmedError, DEFAULT_CANCEL_ACK_MS } from '../acp/cancel-error.js';
import { AgyWaitJob } from './wait-job.js';
import { isSubstantiveResumeUpdate, type ParkedAcpPrompt, type ParkedDrainOutcome } from './parked-request.js';
/** Bound for letting a resumed turn's native lease close during admission. */
export declare const DEFAULT_RESUME_DRAIN_MS = 30000;
export interface ParkedPromptManagerOptions {
    /** Bound on the peer's settlement after `session/cancel` (default 5000ms). */
    readonly cancelAckTimeoutMs?: number;
    /** Bound for a resumed turn's native lease to close (default 30000ms). */
    readonly resumeDrainTimeoutMs?: number;
    readonly onError?: (error: unknown) => void;
    readonly onStopped?: (sessionId: string) => void;
}
/**
 * Owns every parked prompt of one driver. Admission must drain before a new
 * prompt; nothing here opens a turn for a prompt that was voided.
 */
export declare class ParkedPromptManager {
    private readonly ctx;
    private readonly parked;
    private readonly cancelAckTimeoutMs;
    private readonly resumeDrainTimeoutMs;
    private readonly report;
    private readonly onStopped?;
    constructor(ctx: Context, options?: ParkedPromptManagerOptions);
    has(sessionId: string): boolean;
    get(sessionId: string): ParkedAcpPrompt | undefined;
    /** Register one soft-yielded prompt; the same ACP request stays live for the resume. */
    park(entry: ParkedAcpPrompt): void;
    /** Create the native waiting row for one parked prompt (fail-open). */
    createWaitJob(sessionId: string, role?: string): AgyWaitJob | undefined;
    /** Route one frame while parked; only evidence-bearing frames start the resume. */
    handleParkedUpdate(sessionId: string, update: SessionUpdate): boolean;
    /** A permission request while parked proves AGY is active; resume immediately. */
    ensureResumed(sessionId: string): void;
    /** Route a frame after the parked entry was created; buffers until the recorder exists. */
    dispatchResumedUpdate(sessionId: string, update: SessionUpdate): boolean;
    failResumedUpdate(sessionId: string, error: unknown): boolean;
    private recordResumedUpdate;
    private finishNaturally;
    private reportParkedFailure;
    private resume;
    private drainBuffered;
    private dispatchCancel;
    private dropEntry;
    /**
     * Drain a parked prompt before a new prompt is admitted. While draining the
     * entry stays in the map, so a concurrent admission coalesces on the same
     * promise instead of slipping past the invalidation fence.
     */
    cancelAndDrain(sessionId: string, options?: {
        readonly reason?: string;
    }): Promise<ParkedDrainOutcome>;
    private performDrain;
    /**
     * Void one prompt. The hook is invoked synchronously (caller fences at once)
     * and then awaited; only afterwards is the local SDK request aborted as the
     * last resort. The same error is reported once per entry.
     */
    private ensureInvalidated;
    /** Session teardown: ACP-first cancel; a timeout voids the binding. Never awaited. */
    release(sessionId: string): void;
    /** Backwards-compatible alias of {@link release}. */
    abort(sessionId: string): void;
    /** Driver shutdown: drain every entry, then detach any job controller we attached. */
    disposeAll(): Promise<void>;
}
export { DEFAULT_PROGRESS_POLL_MS, DEFAULT_SOFT_YIELD_MS, runPromptWithSoftYield } from './parked-request.js';
export type { ParkedRunResumedTurn, RunPromptWithSoftYieldParams, SoftYieldPromptResult, } from './parked-request.js';
export { AcpCancelUnconfirmedError, DEFAULT_CANCEL_ACK_MS, isSubstantiveResumeUpdate };
