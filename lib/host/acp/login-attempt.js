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
import { StringDecoder } from 'node:string_decoder';
import { AuthCallbackValidationError, DEFAULT_KILL_GRACE_MS, LOGIN_URL_PARSE_DELAY_MS, MAX_LOGIN_OUTPUT_CHARS, classifyLoginOutput, parseLoggedInEmail, redactSensitiveDiagnostic, validateOAuthCodeInput, } from './auth-parsers.js';
/** Stable, API-safe login failure messages (never child output). */
export const LOGIN_FAILURE = {
    urlTimeout: 'Timed out waiting for the OAuth login URL from agy acp --login.',
    unrecognizedUrl: 'agy acp --login printed a sign-in URL that is not an official Antigravity sign-in page.',
    expired: 'OAuth login timed out waiting for completion.',
    spawnFailed: 'Failed to start agy acp --login.',
    childError: 'agy acp --login failed to start or crashed.',
};
/** Public failure text for a non-zero login exit: a fixed sentence + the code. */
export function loginExitFailureMessage(code) {
    return `agy acp --login exited with code ${code === null ? 'unknown' : String(code)}.`;
}
/**
 * SIGTERM -> SIGKILL escalation keyed on the child's own 'close' event. The
 * first observed absence is final: it cancels any pending escalation so stale
 * identity can never signal a recycled pid.
 */
export class ChildShutdown {
    child;
    graceMs;
    closed = false;
    escalation;
    constructor(child, graceMs = DEFAULT_KILL_GRACE_MS) {
        this.child = child;
        this.graceMs = graceMs;
        child?.once('close', () => { this.noteClosed(); });
    }
    get isClosed() {
        return this.closed;
    }
    noteClosed() {
        if (this.closed)
            return;
        this.closed = true;
        if (this.escalation !== undefined) {
            clearTimeout(this.escalation);
            this.escalation = undefined;
        }
    }
    terminate() {
        if (this.closed || !this.child)
            return;
        try {
            this.child.kill('SIGTERM');
        }
        catch {
            // The child is already gone; 'close' remains the authority.
        }
        if (this.escalation !== undefined)
            return;
        this.escalation = setTimeout(() => {
            this.escalation = undefined;
            if (this.closed || !this.child)
                return;
            try {
                this.child.kill('SIGKILL');
            }
            catch {
                // Ignore a second failure: the observed close is what matters.
            }
        }, this.graceMs);
    }
}
function appendBounded(current, text, max) {
    if (current.length >= max || text.length === 0)
        return current;
    return current + text.slice(0, max - current.length);
}
function completeLines(text) {
    const lastBreak = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r'));
    return lastBreak >= 0 ? text.slice(0, lastBreak + 1) : '';
}
export class LoginAttempt {
    init;
    id;
    child;
    exitPromise;
    shutdown;
    stdoutDecoder = new StringDecoder('utf8');
    stderrDecoder = new StringDecoder('utf8');
    urlReady;
    markUrlReady = () => { };
    resolveExit = () => { };
    active = true;
    failedEarly = false;
    authUrlValue = null;
    expectedPortValue = null;
    unrecognizedSeen = false;
    combinedTail = '';
    stderrTail = '';
    urlTimer;
    lifetimeTimer;
    partialTimer;
    constructor(init) {
        this.init = init;
        this.id = init.id;
        this.child = init.child;
        this.shutdown = new ChildShutdown(init.child, init.killGraceMs ?? DEFAULT_KILL_GRACE_MS);
        this.exitPromise = new Promise((resolve) => { this.resolveExit = resolve; });
        this.urlReady = new Promise((resolve) => { this.markUrlReady = resolve; });
        init.child.stdout?.on('data', (chunk) => this.inspect(chunk, false));
        init.child.stderr?.on('data', (chunk) => this.inspect(chunk, true));
        init.child.once('error', () => this.fail(LOGIN_FAILURE.childError));
        init.child.once('close', (code) => this.onClose(typeof code === 'number' ? code : null));
        // The lifetime reaper is deliberately not unref'd: while a login child
        // exists, it is the guarantee that the attempt is torn down.
        this.urlTimer = setTimeout(() => {
            this.urlTimer = undefined;
            if (!this.active || this.authUrlValue !== null)
                return;
            this.tryParse(false);
            if (this.authUrlValue !== null || !this.active)
                return;
            this.fail(this.unrecognizedSeen ? LOGIN_FAILURE.unrecognizedUrl : LOGIN_FAILURE.urlTimeout);
        }, init.loginUrlTimeoutMs);
        this.lifetimeTimer = setTimeout(() => {
            this.lifetimeTimer = undefined;
            if (!this.active)
                return;
            this.fail(LOGIN_FAILURE.expired);
        }, init.maxLifetimeMs);
    }
    get isActive() { return this.active; }
    get authUrl() { return this.authUrlValue; }
    get expectedPort() { return this.expectedPortValue; }
    get sawUnrecognizedUrl() { return this.unrecognizedSeen; }
    /** Resolves on the first accepted sign-in URL, a failure, or an exit. */
    awaitAuthorizeUrl() { return this.urlReady; }
    inspect(chunk, isStderr) {
        const text = (isStderr ? this.stderrDecoder : this.stdoutDecoder).write(chunk);
        this.combinedTail = appendBounded(this.combinedTail, text, MAX_LOGIN_OUTPUT_CHARS);
        if (isStderr)
            this.stderrTail = appendBounded(this.stderrTail, text, MAX_LOGIN_OUTPUT_CHARS);
        if (!this.active || this.authUrlValue !== null)
            return;
        this.tryParse(true);
        if (this.authUrlValue === null)
            this.schedulePartialParse();
    }
    schedulePartialParse() {
        if (this.partialTimer !== undefined)
            return;
        this.partialTimer = setTimeout(() => {
            this.partialTimer = undefined;
            if (!this.active || this.authUrlValue !== null)
                return;
            this.tryParse(false);
        }, LOGIN_URL_PARSE_DELAY_MS);
        this.partialTimer.unref?.();
    }
    tryParse(requireLineTerminator) {
        const candidate = requireLineTerminator ? completeLines(this.combinedTail) : this.combinedTail;
        if (!candidate)
            return;
        const result = classifyLoginOutput(candidate);
        if (result.kind === 'url') {
            this.acceptAuthorizeUrl(result.authUrl, result.expectedPort);
            return;
        }
        if (result.kind === 'unrecognized')
            this.unrecognizedSeen = true;
    }
    acceptAuthorizeUrl(url, expectedPort) {
        if (!this.active || this.authUrlValue !== null)
            return;
        this.authUrlValue = url;
        this.expectedPortValue = expectedPort;
        this.clearPartialTimer();
        this.markUrlReady();
        this.init.onAuthorizeUrl(this, url, expectedPort);
    }
    clearPartialTimer() {
        if (this.partialTimer !== undefined) {
            clearTimeout(this.partialTimer);
            this.partialTimer = undefined;
        }
    }
    /** The one shutdown routine: both timers and the child, in that order. */
    shutdownAttempt() {
        this.clearPartialTimer();
        if (this.urlTimer !== undefined) {
            clearTimeout(this.urlTimer);
            this.urlTimer = undefined;
        }
        if (this.lifetimeTimer !== undefined) {
            clearTimeout(this.lifetimeTimer);
            this.lifetimeTimer = undefined;
        }
        this.shutdown.terminate();
    }
    fail(message) {
        if (!this.active || this.failedEarly)
            return;
        this.active = false;
        this.failedEarly = true;
        this.shutdownAttempt();
        this.markUrlReady();
        this.init.onFailure(this, message);
    }
    /** Stop without reporting a failure (superseded, logout, dispose). */
    invalidate() {
        if (!this.active) {
            this.shutdownAttempt();
            return;
        }
        this.active = false;
        this.shutdownAttempt();
        this.markUrlReady();
    }
    onClose(code) {
        this.shutdown.noteClosed();
        this.shutdownAttempt();
        this.active = false;
        this.markUrlReady();
        this.init.onSettled(this, {
            code,
            email: parseLoggedInEmail(this.combinedTail),
            diagnostic: redactSensitiveDiagnostic(this.stderrTail).trim(),
            sawUnrecognizedUrl: this.unrecognizedSeen,
            failedEarly: this.failedEarly,
        });
        this.resolveExit(code);
    }
    /**
     * Deliver a pasted authorization code on the child's stdin (headless flow).
     * Only an active attempt owns a writable pipe; a late submit after logout or
     * a newer login therefore fails here instead of writing to a dead process.
     */
    async writeCode(rawCode) {
        const code = validateOAuthCodeInput(rawCode);
        const stdin = this.child.stdin;
        if (!this.active || !stdin || stdin.destroyed) {
            throw new AuthCallbackValidationError('No active OAuth login session is waiting for an authorization code.');
        }
        await new Promise((resolve, reject) => {
            stdin.write(`${code}\n`, 'utf8', (err) => {
                if (err) {
                    reject(new AuthCallbackValidationError('Could not deliver the authorization code to agy acp --login.'));
                }
                else {
                    resolve();
                }
            });
        });
    }
    /** Wait for the child to close, bounded so a hung login cannot stall a route. */
    async waitForExit(timeoutMs) {
        let timer;
        try {
            await Promise.race([
                this.exitPromise.then(() => undefined),
                new Promise((resolve) => {
                    timer = setTimeout(resolve, timeoutMs);
                    timer.unref?.();
                }),
            ]);
        }
        finally {
            if (timer !== undefined)
                clearTimeout(timer);
        }
    }
}
//# sourceMappingURL=login-attempt.js.map