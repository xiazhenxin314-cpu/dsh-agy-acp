/**
 * Native `ctx.jobs` record for a parked ACP prompt.
 *
 * While a prompt waits for AGY's background subagent, the DSH turn is already
 * closed, so the UI would show nothing at all. This module registers one owned
 * background job (kind `agy-wait`) so the native jobs panel and
 * `DSH-better-sidebar` carry the wait row, show live waiting progress in the
 * output window, let the user stop it, and clean up the row on settlement.
 *
 * Access control is the registry's: the job is owned by the DSH session id, and
 * `kill`/`remove` are fenced to that owner. This module exposes no kill API of
 * its own and never lets another session (or a copied history) cancel it.
 *
 * Fails open when no jobs registry is mounted: the ACP turn still works, it just
 * has no waiting row. The record is removed after settlement because its id is
 * never handed to the model (the documented removable case).
 *
 * @module host/driver/wait-job
 */
import type { Context } from '@deepseek-ai/cordis';
export type WaitJobStatus = 'completed' | 'killed' | 'failed';
export interface AgyWaitJobOptions {
    readonly ctx: Context;
    /** DSH session id; also the native ACL owner of the job. */
    readonly sessionId: string;
    /** Role AGY reported for the settled `invoke_subagent`, when any. */
    readonly role?: string | undefined;
    /** Stop the parked prompt; resolves only after the peer confirmed settlement. */
    readonly onStop: (reason?: string) => void | Promise<void>;
    /** Non-fatal reporting (registration/removal/cancel failures). */
    readonly onError?: (error: unknown) => void;
}
/** Detach every controller this module attached (driver teardown). */
export declare function releaseAgyWaitJobControllers(): void;
/** One registered waiting row. `undefined` from {@link start} means no registry. */
export declare class AgyWaitJob {
    private readonly jobs;
    private readonly options;
    private readonly done;
    private resolveDone;
    private handle;
    private id;
    private settled;
    private stopping;
    private constructor();
    /** Register the row; the job is owned by `sessionId` and shows `agyWaitJobLabel`. */
    static start(options: AgyWaitJobOptions): AgyWaitJob | undefined;
    /** Registry-issued id (diagnostics/tests only; never handed to the model). */
    get jobId(): string | undefined;
    /** Append one progress line to the job's output stream and update its live status line. */
    log(line: string, progress?: string): void;
    private register;
    private registerOnce;
    /** A human/teardown stop: cancel the parked prompt, then release the row. */
    private requestStop;
    /** Settle the row once and drop it from the visible set (id was never handed out). */
    settle(status?: WaitJobStatus, detail?: string): void;
    /** Driver teardown; idempotent with a normal resume/cancel settlement. */
    dispose(): void;
    private scheduleRemove;
    private report;
}
