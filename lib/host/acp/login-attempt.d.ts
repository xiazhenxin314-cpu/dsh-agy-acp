/**
 * One cancellable `agy acp --login` attempt: the child process, its exit
 * promise, decoded and bounded output tails, the redirect_uri-derived callback
 * port, and every timer the attempt owns (login-URL timeout, partial-line
 * parse, process lifetime).
 *
 * The attempt is the single writer of its own state; the manager snapshots it
 * and treats any callback from an older attempt as stale. Invalidation (a new
 * login, logout, dispose) and failure both funnel through one shutdown routine
 * that owns the timers and the child, escalating SIGTERM -> SIGKILL once the
 * child is observed gone rather than trusting `child.killed`.
 *
 * @module host/acp/login-attempt
 */
import type { ChildProcess } from 'node:child_process';
/** Stable, API-safe login failure messages (never child output). */
export declare const LOGIN_FAILURE: {
    readonly urlTimeout: "Timed out waiting for the OAuth login URL from agy acp --login.";
    readonly unrecognizedUrl: "agy acp --login printed a sign-in URL that is not an official Antigravity sign-in page.";
    readonly expired: "OAuth login timed out waiting for completion.";
    readonly spawnFailed: "Failed to start agy acp --login.";
    readonly childError: "agy acp --login failed to start or crashed.";
};
/** Public failure text for a non-zero login exit: a fixed sentence + the code. */
export declare function loginExitFailureMessage(code: number | null): string;
/**
 * SIGTERM -> SIGKILL escalation keyed on the child's own 'close' event. The
 * first observed absence is final: it cancels any pending escalation so stale
 * identity can never signal a recycled pid.
 */
export declare class ChildShutdown {
    private readonly child;
    private readonly graceMs;
    private closed;
    private escalation;
    constructor(child: ChildProcess | undefined, graceMs?: number);
    get isClosed(): boolean;
    noteClosed(): void;
    terminate(): void;
}
/** What the child reported when it settled (all fields are API-safe). */
export interface LoginAttemptOutcome {
    readonly code: number | null;
    readonly email: string | null;
    /** Redacted, bounded stderr tail: local diagnostics only, never published. */
    readonly diagnostic: string;
    readonly sawUnrecognizedUrl: boolean;
    /** True when the attempt had already failed on its own before exiting. */
    readonly failedEarly: boolean;
}
export interface LoginAttemptInit {
    /** Monotonic login epoch; a callback carrying an older id is stale. */
    readonly id: number;
    readonly child: ChildProcess;
    readonly loginUrlTimeoutMs: number;
    readonly maxLifetimeMs: number;
    readonly killGraceMs?: number;
    readonly onAuthorizeUrl: (attempt: LoginAttempt, url: string, expectedPort: number | null) => void;
    readonly onFailure: (attempt: LoginAttempt, message: string) => void;
    readonly onSettled: (attempt: LoginAttempt, outcome: LoginAttemptOutcome) => void;
}
export declare class LoginAttempt {
    private readonly init;
    readonly id: number;
    readonly child: ChildProcess;
    readonly exitPromise: Promise<number | null>;
    private readonly shutdown;
    private readonly stdoutDecoder;
    private readonly stderrDecoder;
    private readonly urlReady;
    private markUrlReady;
    private resolveExit;
    private active;
    private failedEarly;
    private authUrlValue;
    private expectedPortValue;
    private unrecognizedSeen;
    private combinedTail;
    private stderrTail;
    private urlTimer;
    private lifetimeTimer;
    private partialTimer;
    constructor(init: LoginAttemptInit);
    get isActive(): boolean;
    get authUrl(): string | null;
    get expectedPort(): number | null;
    get sawUnrecognizedUrl(): boolean;
    /** Resolves on the first accepted sign-in URL, a failure, or an exit. */
    awaitAuthorizeUrl(): Promise<void>;
    private inspect;
    private schedulePartialParse;
    private tryParse;
    private acceptAuthorizeUrl;
    private clearPartialTimer;
    /** The one shutdown routine: both timers and the child, in that order. */
    private shutdownAttempt;
    private fail;
    /** Stop without reporting a failure (superseded, logout, dispose). */
    invalidate(): void;
    private onClose;
    /**
     * Deliver a pasted authorization code on the child's stdin (headless flow).
     * Only an active attempt owns a writable pipe; a late submit after logout or
     * a newer login therefore fails here instead of writing to a dead process.
     */
    writeCode(rawCode: string): Promise<void>;
    /** Wait for the child to close, bounded so a hung login cannot stall a route. */
    waitForExit(timeoutMs: number): Promise<void>;
}
