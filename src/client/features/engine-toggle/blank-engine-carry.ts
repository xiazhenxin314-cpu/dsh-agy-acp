/**
 * Decides whether a newly opened blank Session inherits the engine displayed
 * before it was opened.
 *
 * A New Session may reuse a blank that predates the current engine, and a blank
 * carries no engine of its own until the plugin writes a hint. Only an untouched
 * blank (projection family null) that still resolves to DSH is carried; an
 * explicit DSH/AGY hint, a locked blank, or a blank whose model already resolves
 * to AGY is left alone. Each Session is attempted at most once.
 *
 * @module client/features/engine-toggle/blank-engine-carry
 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { AGY_PROVIDER_ID } from '../../../shared/constants.js'
import type { AgyRuntimeProjectionView, AgyStatusResponse } from '../../../shared/contracts.js'
import type { RuntimeFamily } from '../../../shared/family.js'

/** The EngineSnapshot facts a carry reads; the owner keeps the rest. */
export interface CarrySnapshot {
  readonly family: RuntimeFamily
  readonly sessionId?: SessionId
  readonly status?: AgyStatusResponse
  readonly agySessionIds: ReadonlySet<string>
  readonly switching: boolean
}

export interface BlankEngineCarry {
  /** Drop the candidate without touching the attempted set. */
  clear(): void
  /** Remember the blank a binding change landed on, if it can inherit. */
  remember(before: CarrySnapshot, nextSessionId: SessionId, blank: boolean, inFlight: number): void
  /** Fire the single carry once every fact is known; idempotent per Session. */
  decide(
    sessionId: SessionId,
    runtime: AgyRuntimeProjectionView | undefined,
    snapshot: CarrySnapshot,
    inFlight: number,
    nextFamily: RuntimeFamily,
  ): void
  /** Teardown: a disposed carry never fires. */
  dispose(): void
}

export function createBlankEngineCarry(run: (sessionId: SessionId) => void): BlankEngineCarry {
  let pending: SessionId | undefined
  const attempted = new Set<SessionId>()
  let disposed = false
  return {
    clear() { pending = undefined },
    remember(before, nextSessionId, blank, inFlight) {
      pending = !disposed && before.family === AGY_PROVIDER_ID
        && before.sessionId !== nextSessionId && blank
        && !before.switching && inFlight === 0
        ? nextSessionId : undefined
    },
    decide(sessionId, runtime, snapshot, inFlight, nextFamily) {
      if (disposed || pending !== sessionId) return
      const drop = () => { pending = undefined }
      // A switch already owns the transition; never add a second one.
      if (snapshot.switching || inFlight > 0) return drop()
      // Without the first projection snapshot, "no engine hint" is unknown.
      if (runtime === undefined) return
      // Any engine hint, a locked blank, or an already-AGY route is authoritative.
      if (runtime.family !== null || runtime.locked || nextFamily !== 'dsh') return drop()
      if (attempted.has(sessionId) || snapshot.agySessionIds.has(String(sessionId))) return drop()
      const status = snapshot.status
      // Cold status: keep waiting; the status load wakes this decision again.
      if (status === undefined) return
      if (status.agyInstalled !== true || (status.availableAgyModels?.length ?? 0) === 0) return drop()
      pending = undefined
      attempted.add(sessionId)
      run(sessionId)
    },
    dispose() { disposed = true; pending = undefined },
  }
}