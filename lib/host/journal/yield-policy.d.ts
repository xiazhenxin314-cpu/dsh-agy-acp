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
export declare const YIELD_QUIET_WITH_TEXT_MS = 4000;
/** Measured quiet window when the agent stayed silent after a settled spawn. */
export declare const YIELD_QUIET_WITHOUT_TEXT_MS = 8000;
/**
 * The exact facts a yield decision needs. Journals report them; nothing here
 * reads ACP frames or guesses a state.
 */
export interface YieldObservation {
    /** The turn is still open and a legal (non-fabricating) close is available. */
    readonly turnOpen: boolean;
    /** At least one wire `invoke_subagent` call settled in this turn. */
    readonly settledInvokeSubagent: boolean;
    /** Role of the last settled `invoke_subagent`, when AGY reported one. */
    readonly subagentRole?: string | undefined;
    /** This turn already produced non-empty visible assistant text. */
    readonly visibleText: boolean;
    /** Declared and advertised calls whose result has not committed yet. */
    readonly openCalls: number;
    /** Declared calls not written into an assistant message / tool batch yet. */
    readonly pendingCalls: number;
}
/** Whether the observation permits a soft yield at all (timing aside). */
export declare function isYieldReady(observation: YieldObservation): boolean;
export interface YieldPolicyOptions {
    /** Fresh snapshot; called at every arm/fire and must not throw for normal states. */
    readonly observe: () => YieldObservation;
    /** Synchronously close the turn with reason `completed`; false = not legal now. */
    readonly onYield: (observation: YieldObservation) => boolean;
    /** Observer/close failures; the policy stops after reporting. */
    readonly onError?: (error: unknown) => void;
    /** Test-only overrides for the two measured windows. */
    readonly quietWithTextMs?: number;
    readonly quietWithoutTextMs?: number;
}
/**
 * One policy instance per ACP prompt. `noteFrame()` on every inbound frame,
 * `stop()` when the prompt settles or parks; a successful close happens once.
 */
export declare class YieldPolicy {
    private readonly options;
    private timer;
    private closed;
    private last;
    constructor(options: YieldPolicyOptions);
    /** True once `onYield` returned true. */
    get yielded(): boolean;
    /** Last observed facts (diagnostics / notice role). */
    get observation(): YieldObservation | undefined;
    /** Any frame resets the quiet window, then the policy re-arms if still ready. */
    noteFrame(): void;
    /** Re-evaluate without a new frame (e.g. after an out-of-band settlement). */
    evaluate(): void;
    /**
     * Arm only when nothing is armed. The journal can finish a batch flush or
     * settle a call after the last frame, so a caller may poll this cheaply; it
     * never resets a window that is already counting down.
     */
    refresh(): void;
    /** Stop timers permanently; safe to call repeatedly. */
    stop(): void;
    private schedule;
    private arm;
    private fire;
    private fail;
    private clear;
}
