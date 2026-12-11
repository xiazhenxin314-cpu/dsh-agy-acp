/**
 * Standalone ACP activity seam for one attached DSH Agent.
 *
 * ACP-only turns do not run through the native DSH model loop, but they still
 * need exclusive activity, cancellation, `whenIdle()` participation and native
 * teardown. Alpha.3 `Agent.runMaintenance()` owns exactly those four things and
 * deliberately reports public `status: 'idle'` for the whole task (maintenance
 * is not a turn). SessionController, the sidebar and `agent/status` consumers,
 * however, must see an ACP-only turn as running.
 *
 * This seam therefore re-declares the public `status` accessor on that single
 * Agent for the maintenance window only and emits the transitions the overlay
 * itself causes. Guarantees:
 *
 * - Native driver untouched: no private phase/field is read or written, so the
 *   native idle <-> running semantics keep their own idempotent emission.
 * - Reversible: the exact prior own accessor (or its absence) is restored on
 *   every exit path, including `forget()` and `dispose()`.
 * - `Agent.send()` is wrapped once per attached agent and only `wakeup === true`
 *   consults the owner's assertion; `inject()` (wakeup false) passes through,
 *   while native `followup()`/`steer()` reach the guard through `send()`.
 * - `whenIdle()` is bridged for the attached agent: native maintenance settles
 *   its internal activity inside its `finally`, before this seam's restore can
 *   run, so an already-waiting observer could otherwise resume while the overlay
 *   still reads `running`. The bridge appends the overlay's own settle, closing
 *   that interleaving regardless of scheduling.
 * - Admission and outer reservation stay outside: `run()` receives an already
 *   admitted task and only forwards the maintenance signal that owns the
 *   detached turn's cancellation. The task itself must settle on that signal;
 *   native teardown (and this overlay's restore) are settlement-driven.
 *
 * @module host/driver/agent-activity
 */
import type { Context } from '@deepseek-ai/cordis';
import { type Agent } from '@deepseek-ai/dsh-agent';
type AgentSend = Agent['send'];
type InterceptNativeWake = (message: Parameters<AgentSend>[0], target: Parameters<AgentSend>[1]) => boolean;
/**
 * Reversible activity adapter shared by every attached Agent of one ACP driver.
 * Construct once per plugin/driver and call {@link watch} for each attached
 * agent before admitting turns through {@link run}.
 */
export declare class StandaloneActivity {
    private readonly records;
    private readonly ctx;
    private disposed;
    constructor(ctx: Context);
    /**
     * Install (or refresh) the native-wake guard on one attached agent.
     *
     * Installed once per agent: a repeated call only replaces the assertion the
     * guard consults, so `followup()`/`steer()` can never be double-wrapped.
     * The guard throws before the native inbox insertion, which is why a refused
     * wake leaves no queued message behind.
     *
     * @param agent - the attached agent whose native wake must be refused.
     * @param assertNativeWake - owner assertion; throwing refuses the wake.
     */
    watch(agent: Agent, assertNativeWake: () => void, onInterceptWake?: InterceptNativeWake): void;
    /**
     * Detach one agent: restore its `send` and any live status overlay.
     *
     * A running ACP task keeps its maintenance signal and completion; only this
     * adapter's patches are removed, so teardown never cancels native work.
     * @param agent - the agent leaving this driver.
     */
    forget(agent: Agent): void;
    /**
     * Run one already-admitted ACP task inside native maintenance.
     *
     * Native maintenance is claimed synchronously and throws synchronously when a
     * turn or another maintenance task already owns the agent; that error is
     * propagated untouched so the caller's admission can report it as busy. The
     * public status overlay is installed synchronously before the task's first
     * await and removed after native maintenance settles.
     *
     * Cancellation is native: `agent.cancel()` aborts the signal handed to the
     * task, so the task must observe it and settle. A cancel requested while the
     * agent is already idle stays a no-op and never arms this turn (the maintenance
     * claim is the only reservation this seam makes).
     *
     * @param agent - the attached agent that owns the detached turn.
     * @param task - admitted work receiving the maintenance-owned signal.
     * @returns the task's exact fulfillment or rejection, after teardown.
     */
    run<T>(agent: Agent, task: (signal: AbortSignal) => Promise<T>): Promise<T>;
    /** Restore every patched agent. Safe to call more than once. */
    dispose(): void;
    private ensure;
    /** Contribute the ACP turn to the agent's process-local initiator chain when available. */
    private enter;
    /**
     * Declare the ACP turn running on the public accessor and emit that transition.
     *
     * Reads the native status first: the overlay is only announced when it actually
     * changes what consumers observe. Returns an idempotent restore.
     */
    private beginOverlay;
}
export {};
