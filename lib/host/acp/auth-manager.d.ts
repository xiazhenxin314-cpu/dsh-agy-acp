/**
 * Safe Antigravity authentication & quota manager (`agy usage --json`,
 * `agy acp --login` with strict loopback callback validation, and ACP v1
 * `logout`). Never reads or parses raw credential files on disk.
 *
 * One login is one `LoginAttempt` (see `login-attempt.ts`). The manager keeps
 * at most one live attempt, guards every state write with that attempt's
 * identity, and treats any callback from an older epoch as stale. Child
 * stdout/stderr never reaches the Client; only fixed messages and an exit
 * code do.
 *
 * @module host/acp/auth-manager
 */
import { spawn } from 'node:child_process';
import type { AgyAuthStatus } from '../../shared/contracts.js';
import type { AgyProcessPool } from './process-pool.js';
export { AuthCallbackValidationError, buildSanitizedAgyEnv, parseAgyUsageJson, parseLoggedInEmail, parseOAuthLoginOutput, validateLocalCallbackUrl, validateOAuthCodeInput, } from './auth-parsers.js';
export { LOGIN_FAILURE, loginExitFailureMessage } from './login-attempt.js';
export interface AgyAuthManagerOptions {
    readonly getAgyBin: () => string;
    readonly getRemark: () => string;
    readonly getPersistedEmail?: () => string;
    readonly persistEmail?: (email: string) => void;
    readonly pool?: Pick<AgyProcessPool, 'ensureLink'> & {
        dispose?: () => Promise<void>;
    };
    readonly recyclePool?: () => Promise<void>;
    readonly logger?: {
        debug?(...args: unknown[]): void;
        warn?(...args: unknown[]): void;
    };
    readonly spawnProcess?: typeof spawn;
    readonly fetchImpl?: typeof fetch;
    readonly usageCacheTtlMs?: number;
    readonly loginUrlTimeoutMs?: number;
    /** Lifetime reaper for one login attempt; also bounds a hung ACP login. */
    readonly loginMaxLifetimeMs?: number;
    /** SIGTERM -> SIGKILL window for login and usage children. */
    readonly killGraceMs?: number;
}
export declare class AgyAuthManager {
    private readonly options;
    private readonly spawnImpl;
    private readonly fetchImpl;
    private readonly usageCacheTtlMs;
    private readonly loginUrlTimeoutMs;
    private readonly loginMaxLifetimeMs;
    private readonly killGraceMs;
    private readonly unsubTier;
    private signedIn;
    private accountEmail;
    private tier;
    private quotaGroups;
    private loginState;
    private authUrl;
    private loginError;
    private lastProbeAt;
    private probePromise;
    private usageAbort;
    private probeEpoch;
    private loginEpoch;
    private attempt;
    private redemptionInFlight;
    private recyclePromise;
    constructor(options: AgyAuthManagerOptions);
    private setAccountEmail;
    private snapshot;
    getStatus(forceRefresh?: boolean): Promise<AgyAuthStatus>;
    /**
     * Non-blocking stale-while-revalidate status snapshot for latency-sensitive
     * paths (e.g. DSH <-> Antigravity engine switching). Never awaits `agy usage`.
     */
    getCachedStatus(): AgyAuthStatus;
    private probeUsage;
    private applyUsageResult;
    private runUsageCli;
    /** Drop the current attempt without publishing a failure (superseded, logout, dispose). */
    private stopLoginChild;
    /**
     * True only for the live attempt of the current login epoch. A settled but
     * still-current attempt stays current so its redemption can finish; a
     * logout, dispose, or newer login makes every later callback stale.
     */
    private isCurrentAttempt;
    private handleAuthorizeUrl;
    private handleFailure;
    /**
     * The only place a login attempt can move the manager's auth state; a stale
     * attempt is ignored, so a late close cannot re-sign-in a signed-out user.
     */
    private handleSettled;
    startLogin(): Promise<AgyAuthStatus>;
    /**
     * Redeem a pasted callback URL or authorization code exactly once per
     * attempt. The attempt is snapshotted here; every later write is identity-
     * guarded, and a second concurrent submit is refused instead of racing the
     * first redemption (which would consume the code twice).
     */
    submitCallbackUrl(callbackOrCode: string): Promise<AgyAuthStatus>;
    private redeem;
    /** Headless flow: the code goes to the child's stdin. */
    private redeemAuthorizationCode;
    /**
     * Loopback flow: fetch only 127.0.0.1 at the attempt's own port, with a path
     * and query taken from the validated URL. Any host in the pasted URL is
     * discarded, redirects are never followed, and only a 2xx answer counts.
     */
    private redeemLoopbackCallback;
    /**
     * Sign out. The local status reset happens first and unconditionally: the
     * ACP/pool step can fail, but it can never leave `signedIn: true` next to a
     * cleared identity, and it never turns logout into a thrown route error.
     */
    logout(): Promise<AgyAuthStatus>;
    /** Identity, quota, tier, and login fields reset as one unit. */
    private resetAuthState;
    /** Cancel and epoch-invalidate any in-flight usage probe. */
    private invalidateProbe;
    private recyclePoolSafely;
    dispose(): Promise<void>;
}
