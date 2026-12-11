/**
 * Quiet-window soft-yield policy for one ACP `session/prompt`.
 *
 * Measured AGY behaviour (WIRE-FACTS W-9): after `invoke_subagent` settles the
 * main agent may speak once and then stay silent while the subagent works; or it
 * may stay silent immediately. The ACP prompt stays open the whole time, which
 * is why DSH would otherwise show a running turn for minutes.
 *
 * The policy is deliberately evidence-only:
 * - only a settled *wire* `invoke_subagent` makes a turn yieldable (an unsettled
 *   or merely declared call is not background evidence),
 * - any open (advertised, unsettled) or pending (declared, not yet written) call
 *   blocks the yield, because a legal close may not strand a tool call,
 * - two measured quiet windows: 4000ms once visible text exists, 8000ms when the
 *   agent stayed silent (the 8s covers the ~3.5s transition text latency and the
 *   ~7.8s silence that follows it),
 * - every inbound frame resets the window; `state_update` / hypothetical yield
 *   notifications are never guessed.
 *
 * Timer callbacks are fully guarded: an observer or close failure is reported
 * through `onError` and stops the policy instead of escaping an unhandled timer.
 *
 * @module host/journal/yield-policy
 */
/** Measured quiet window once the turn has visible text. */
export const YIELD_QUIET_WITH_TEXT_MS = 4000;
/** Measured quiet window when the agent stayed silent after a settled spawn. */
export const YIELD_QUIET_WITHOUT_TEXT_MS = 8000;
/** Whether the observation permits a soft yield at all (timing aside). */
export function isYieldReady(observation) {
    return observation.turnOpen
        && observation.settledInvokeSubagent
        && observation.openCalls === 0
        && observation.pendingCalls === 0;
}
/**
 * One policy instance per ACP prompt. `noteFrame()` on every inbound frame,
 * `stop()` when the prompt settles or parks; a successful close happens once.
 */
export class YieldPolicy {
    options;
    timer;
    closed = false;
    last;
    constructor(options) {
        this.options = options;
    }
    /** True once `onYield` returned true. */
    get yielded() { return this.closed; }
    /** Last observed facts (diagnostics / notice role). */
    get observation() { return this.last; }
    /** Any frame resets the quiet window, then the policy re-arms if still ready. */
    noteFrame() { this.schedule(); }
    /** Re-evaluate without a new frame (e.g. after an out-of-band settlement). */
    evaluate() { this.schedule(); }
    /**
     * Arm only when nothing is armed. The journal can finish a batch flush or
     * settle a call after the last frame, so a caller may poll this cheaply; it
     * never resets a window that is already counting down.
     */
    refresh() {
        if (this.closed || this.timer !== undefined)
            return;
        this.arm();
    }
    /** Stop timers permanently; safe to call repeatedly. */
    stop() {
        this.closed = true;
        this.clear();
    }
    schedule() {
        this.clear();
        this.arm();
    }
    arm() {
        if (this.closed)
            return;
        let observation;
        try {
            observation = this.options.observe();
        }
        catch (error) {
            this.fail(error);
            return;
        }
        this.last = observation;
        if (!isYieldReady(observation))
            return;
        const quiet = observation.visibleText
            ? (this.options.quietWithTextMs ?? YIELD_QUIET_WITH_TEXT_MS)
            : (this.options.quietWithoutTextMs ?? YIELD_QUIET_WITHOUT_TEXT_MS);
        const timer = setTimeout(() => {
            this.timer = undefined;
            this.fire();
        }, Math.max(0, quiet));
        timer.unref?.();
        this.timer = timer;
    }
    fire() {
        if (this.closed)
            return;
        let observation;
        try {
            observation = this.options.observe();
        }
        catch (error) {
            this.fail(error);
            return;
        }
        this.last = observation;
        // State changed during the window: a later frame re-arms with a fresh window.
        if (!isYieldReady(observation))
            return;
        try {
            if (this.options.onYield(observation))
                this.closed = true;
        }
        catch (error) {
            this.fail(error);
        }
    }
    fail(error) {
        this.clear();
        this.closed = true;
        try {
            this.options.onError?.(error);
        }
        catch { /* reporting must not throw */ }
    }
    clear() {
        if (this.timer !== undefined) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
    }
}
//# sourceMappingURL=yield-policy.js.map