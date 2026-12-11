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

import type { Context } from '@deepseek-ai/cordis'
import { emitAgentEvent, type Agent } from '@deepseek-ai/dsh-agent'

type AgentSend = Agent['send']
type InterceptNativeWake = (message: Parameters<AgentSend>[0], target: Parameters<AgentSend>[1]) => boolean
type AgentWhenIdle = Agent['whenIdle']
type AgentStatus = 'idle' | 'running'

/** Per-agent bookkeeping: at most one wake guard and one live status overlay. */
interface AgentRecord {
  readonly agent: Agent
  /** Owner assertion consulted by the wake guard (ACP-only sessions refuse native wakes). */
  assertNativeWake?: () => void
  /** Optional wake interceptor (e.g. route DSH subagent messages to ACP instead of native DSH). */
  onInterceptWake?: InterceptNativeWake
  /** Whether the wake guard was installed, even if the agent exposed no `send`. */
  guardInstalled: boolean
  restoreSend?: () => void
  /** Whether the `whenIdle()` bridge was installed. */
  bridgeInstalled: boolean
  restoreWhenIdle?: () => void
  /** Settles only after the live overlay restored the public accessor. */
  overlaySettled?: Promise<void>
  /** Restores the current overlay early (teardown); the overlay's own exit is idempotent. */
  restoreStatus?: () => void
}

/**
 * Reversible activity adapter shared by every attached Agent of one ACP driver.
 * Construct once per plugin/driver and call {@link watch} for each attached
 * agent before admitting turns through {@link run}.
 */
export class StandaloneActivity {
  private readonly records = new Map<Agent, AgentRecord>()
  private readonly ctx: Context
  private disposed = false

  constructor(ctx: Context) {
    this.ctx = ctx
  }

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
  watch(agent: Agent, assertNativeWake: () => void, onInterceptWake?: InterceptNativeWake): void {
    if (this.disposed) return
    const record = this.ensure(agent)
    record.assertNativeWake = assertNativeWake
    record.onInterceptWake = onInterceptWake
    if (!record.guardInstalled) {
      record.guardInstalled = true
      record.restoreSend = installWakeGuard(agent, record)
    }
    if (!record.bridgeInstalled) {
      record.bridgeInstalled = true
      record.restoreWhenIdle = installWhenIdleBridge(agent, record)
    }
  }

  /**
   * Detach one agent: restore its `send` and any live status overlay.
   *
   * A running ACP task keeps its maintenance signal and completion; only this
   * adapter's patches are removed, so teardown never cancels native work.
   * @param agent - the agent leaving this driver.
   */
  forget(agent: Agent): void {
    const record = this.records.get(agent)
    if (record === undefined) return
    this.records.delete(agent)
    const restoreStatus = record.restoreStatus
    record.restoreStatus = undefined
    restoreStatus?.()
    record.restoreWhenIdle?.()
    record.restoreWhenIdle = undefined
    record.restoreSend?.()
    record.restoreSend = undefined
  }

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
  run<T>(agent: Agent, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.disposed) throw new Error('agent activity is disposed')
    const record = this.ensure(agent)
    if (!record.bridgeInstalled) {
      record.bridgeInstalled = true
      record.restoreWhenIdle = installWhenIdleBridge(agent, record)
    }
    let restoreOverlay: (() => void) | undefined
    let maintenance: Promise<T>
    try {
      maintenance = agent.runMaintenance((signal) => {
        restoreOverlay = this.beginOverlay(record)
        try {
          return this.enter(agent, task, signal)
        } catch (error) {
          restoreOverlay?.()
          throw error
        }
      })
    } catch (error) {
      restoreOverlay?.()
      throw error
    }
    return maintenance.finally(() => { restoreOverlay?.() })
  }

  /** Restore every patched agent. Safe to call more than once. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const agent of [...this.records.keys()]) this.forget(agent)
    this.records.clear()
  }

  private ensure(agent: Agent): AgentRecord {
    let record = this.records.get(agent)
    if (record === undefined) {
      record = { agent, guardInstalled: false, bridgeInstalled: false }
      this.records.set(agent, record)
    }
    return record
  }

  /** Contribute the ACP turn to the agent's process-local initiator chain when available. */
  private enter<T>(agent: Agent, task: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
    const registry = (this.ctx as unknown as {
      agents?: { withInitiator?: <R>(initiator: Agent, operation: () => R) => R }
    }).agents
    if (typeof registry?.withInitiator !== 'function') return task(signal)
    return registry.withInitiator(agent, () => task(signal))
  }

  /**
   * Declare the ACP turn running on the public accessor and emit that transition.
   *
   * Reads the native status first: the overlay is only announced when it actually
   * changes what consumers observe. Returns an idempotent restore.
   */
  private beginOverlay(record: AgentRecord): () => void {
    const { agent } = record
    const before = agent.status
    const own = Object.getOwnPropertyDescriptor(agent, 'status')
    let settle = (): void => {}
    const settled = new Promise<void>((resolve) => { settle = resolve })
    const overlay = (): AgentStatus => 'running'
    let restored = false
    const restore = (): void => {
      if (restored) return
      restored = true
      if (record.restoreStatus === restore) record.restoreStatus = undefined
      const current = Object.getOwnPropertyDescriptor(agent, 'status')
      // Another overlay already replaced ours (forgotten then re-run): leave it.
      if (current?.get === overlay) {
        if (own === undefined) delete (agent as { status?: AgentStatus }).status
        else Object.defineProperty(agent, 'status', own)
      }
      // Native may have released a latched wake while the overlay masked its
      // transition: only a genuinely idle agent owes the closing notification.
      if (agent.status === 'idle') emitStatus(this.ctx, agent, 'idle')
      // Release `whenIdle()` observers only after the accessor is native again.
      if (record.overlaySettled === settled) record.overlaySettled = undefined
      settle()
    }
    Object.defineProperty(agent, 'status', { configurable: true, enumerable: false, get: overlay })
    record.restoreStatus = restore
    record.overlaySettled = settled
    if (before !== 'running') emitStatus(this.ctx, agent, 'running')
    return restore
  }
}

/**
 * Wrap one agent's `send` so an ACP-only session refuses waking input.
 *
 * `followup()` and `steer()` call the instance's `send`, so patching the own
 * property covers both without touching the native methods. Non-waking input
 * (`inject`, `send(..., false)`) passes through: it never starts a native turn.
 *
 * @returns an idempotent restore for the exact prior own descriptor.
 */
function installWakeGuard(agent: Agent, record: AgentRecord): (() => void) | undefined {
  const own = Object.getOwnPropertyDescriptor(agent, 'send')
  const base: AgentSend | undefined = agent.send
  if (typeof base !== 'function') return undefined
  const guarded: AgentSend = (message, target, wakeup) => {
    if (wakeup === true) {
      if (record.onInterceptWake?.(message, target) === true) return
      record.assertNativeWake?.()
    }
    base.call(agent, message, target, wakeup)
  }
  Object.defineProperty(agent, 'send', { value: guarded, writable: true, enumerable: false, configurable: true })
  return (): void => {
    const current = Object.getOwnPropertyDescriptor(agent, 'send')
    if (current?.value !== guarded) return
    if (own === undefined) delete (agent as { send?: AgentSend }).send
    else Object.defineProperty(agent, 'send', own)
  }
}

/**
 * Bridge native `whenIdle()` past the overlay's own restore.
 *
 * Native maintenance resolves its internal activity promise inside its `finally`,
 * one microtask before the returned maintenance promise settles. An observer
 * already awaiting `whenIdle()` therefore resumes while the status overlay is
 * still installed and would sample `running`. The bridge appends the active
 * overlay's settle promise, which is resolved only after the public accessor is
 * native again, so `whenIdle()` never reports quiescence under the overlay.
 *
 * The record is read at resolution time, not at call time, so an observer that
 * started waiting before this turn still bridges it.
 *
 * @returns an idempotent restore for the exact prior own descriptor.
 */
function installWhenIdleBridge(agent: Agent, record: AgentRecord): (() => void) | undefined {
  const own = Object.getOwnPropertyDescriptor(agent, 'whenIdle')
  const base: AgentWhenIdle | undefined = agent.whenIdle
  if (typeof base !== 'function') return undefined
  const bridged: AgentWhenIdle = () =>
    Promise.resolve(base.call(agent)).then(() => record.overlaySettled ?? Promise.resolve())
  Object.defineProperty(agent, 'whenIdle', { value: bridged, writable: true, enumerable: false, configurable: true })
  return (): void => {
    const current = Object.getOwnPropertyDescriptor(agent, 'whenIdle')
    if (current?.value !== bridged) return
    if (own === undefined) delete (agent as { whenIdle?: AgentWhenIdle }).whenIdle
    else Object.defineProperty(agent, 'whenIdle', own)
  }
}

/**
 * Publish one overlay `agent/status` transition through the host event dispatch.
 *
 * Best effort, mirroring the driver's established notification fallback: an
 * event consumer must never fail a turn. Kept local (rather than reusing the
 * stream module's helper) so this lifecycle seam carries no projection graph.
 */
function emitStatus(ctx: Context, agent: Agent, status: AgentStatus): void {
  try {
    const events = (ctx as unknown as { events?: { dispatch?: unknown } }).events
    if (typeof events?.dispatch === 'function') {
      emitAgentEvent(ctx, agent, 'agent/status', { status })
      return
    }
    const payload = { agent, status }
    const agentCtx = (agent as unknown as { ctx?: { emit?: (name: string, data: unknown) => void } }).ctx
    if (typeof agentCtx?.emit === 'function') {
      agentCtx.emit('agent/status', payload)
      return
    }
    const rootCtx = ctx as unknown as { emit?: (name: string, data: unknown) => void }
    if (typeof rootCtx?.emit === 'function') rootCtx.emit('agent/status', payload)
  } catch {
    // Status notifications are advisory; never fail the ACP turn over one.
  }
}
