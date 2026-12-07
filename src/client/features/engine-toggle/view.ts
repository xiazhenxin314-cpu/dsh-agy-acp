/**
 * The one authoritative engine view per session.
 *
 * The engine toggle, the composer indicator, the AGY model picker and the
 * sidebar badges/overflow filter all derive their family, lock and model here,
 * so an optimistic overlay can never disagree with a second source during the
 * optimistic window. For other sessions a retained projection or pushed list
 * summary is authoritative; the status cache is only a fallback.
 *
 * @module client/features/engine-toggle/view
 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { AGY_PROVIDER_ID } from '../../../shared/constants.js'
import type { RuntimeFamily } from '../../../shared/family.js'
import type { EngineError, EngineSnapshot } from './store-helpers.js'

/** Which source the family/model of one view was resolved from. */
export type EngineViewSource = 'optimistic' | 'host' | 'status'

export interface EngineSessionView {
  readonly sessionId?: SessionId
  /** True when the EngineStore snapshot is bound to this very session. */
  readonly bound: boolean
  readonly family: RuntimeFamily
  readonly locked: boolean
  readonly strict: boolean
  readonly provider?: string
  readonly model?: string
  readonly reasoningEffort?: string
  /** optimistic = unconfirmed request, host = live projection, status = durable snapshot. */
  readonly source: EngineViewSource
  readonly optimistic: boolean
  /** A mutation for this session is in flight; every engine control is inert. */
  readonly switching: boolean
  readonly error?: EngineError
  readonly errorSource?: 'switch' | 'model'
}

/** A retained projection may be newer than its summary; both beat the HTTP cache. */
function listRuntime(list: EngineSnapshot['sessionList'], id: SessionId) {
  const live = list?.projectionsBySession?.[id]?.values.agyAcpRuntime
  if (live?.family === AGY_PROVIDER_ID || live?.family === 'dsh') return live
  const summary = list?.byId[id]?.projectionValues?.agyAcpRuntime
  if (summary?.family === AGY_PROVIDER_ID || summary?.family === 'dsh') return summary
}

export function engineSessionView(snapshot: EngineSnapshot, sessionId?: SessionId, list = snapshot.sessionList): EngineSessionView {
  const overlay = snapshot.optimistic
  const overlaid = sessionId !== undefined && overlay?.sessionId === sessionId
  const switching = Boolean(snapshot.switching && (sessionId === undefined
    || snapshot.sessionId === sessionId || overlaid))
  const shared = {
    sessionId,
    switching,
    ...(snapshot.error ? { error: snapshot.error } : {}),
    ...(snapshot.errorSource ? { errorSource: snapshot.errorSource } : {}),
  }
  if (overlaid) {
    const selection = overlay.family === AGY_PROVIDER_ID
      ? snapshot.status?.defaultAgySelection ?? undefined
      : snapshot.status?.defaultDshSelection ?? undefined
    const model = overlay.model ?? selection?.model ?? undefined
    const reasoningEffort = overlay.reasoningEffort === null
      ? undefined
      : (overlay.reasoningEffort ?? selection?.reasoningEffort ?? undefined)
    return {
      ...shared,
      bound: snapshot.sessionId === sessionId,
      family: overlay.family,
      locked: snapshot.sessionId === sessionId && snapshot.runtime?.locked === true,
      strict: snapshot.sessionId === sessionId && snapshot.runtime?.strictSingleModelLock === true,
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      source: 'optimistic',
      optimistic: true,
    }
  }
  const projected = sessionId === undefined ? undefined : listRuntime(list, sessionId)
  if (sessionId === undefined || snapshot.sessionId !== sessionId) {
    const isDurableAgy = sessionId !== undefined && snapshot.agySessionIds.has(String(sessionId))
    return {
      ...shared,
      bound: false,
      family: projected?.family ?? (isDurableAgy ? AGY_PROVIDER_ID : 'dsh'),
      locked: projected?.locked === true,
      strict: projected?.strictSingleModelLock === true,
      source: projected ? 'host' : 'status',
      optimistic: false,
    }
  }
  const runtime = snapshot.runtime ?? projected
  const family = snapshot.runtime?.family ?? projected?.family ?? snapshot.family
  const agy = family === AGY_PROVIDER_ID
  const selection = agy ? snapshot.status?.defaultAgySelection : snapshot.status?.defaultDshSelection
  const model = (agy ? runtime?.lockedModel : undefined) ?? selection?.model ?? undefined
  const reasoningEffort = agy
    ? (runtime?.reasoningEffort === null ? undefined : (runtime?.reasoningEffort ?? selection?.reasoningEffort ?? undefined))
    : (selection?.reasoningEffort ?? undefined)
  return {
    ...shared,
    bound: true,
    family,
    locked: runtime?.locked === true,
    strict: runtime?.strictSingleModelLock === true,
    provider: agy ? AGY_PROVIDER_ID : selection?.provider,
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    source: 'host',
    optimistic: false,
  }
}

/** Family of any sidebar row: the live/optimistic view wins for its own session. */
export function sessionEngineFamily(snapshot: EngineSnapshot, sessionId: string, list?: EngineSnapshot['sessionList']): RuntimeFamily {
  return engineSessionView(snapshot, sessionId as SessionId, list).family
}
