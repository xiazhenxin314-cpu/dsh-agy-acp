/**
 * Slot-facing engine indicator seam for `conversation.input.left`.
 *
 * The indicator reads the EngineStore view, never the raw projection, so the
 * optimistic window and the live projection agree. The raw projection is only
 * the fallback for the first frame before the store is bound to the session.
 *
 * @module client/features/engine-toggle/EngineStatusSeam
 */
import { useSyncExternalStore } from 'react'
import type { UseProjection } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { AGY_PROJECTION_KEY } from '../../../shared/constants.js'
import type { AgyTranslate } from '../../messages.js'
import { EngineIndicator } from './EngineToggleBar.js'
import { projectedFamily } from './session.js'
import type { EngineSnapshot, EngineStore } from './store.js'
import { engineSessionView } from './view.js'

/** Stable fallback store identity for a seam rendered without an engine. */
const NO_ENGINE = {
  subscribe: () => () => {},
  getSnapshot: () => undefined as EngineSnapshot | undefined,
}

export interface EngineProjectionProps {
  readonly useProjection?: UseProjection
  readonly t: AgyTranslate
}

export interface EngineStatusProps extends EngineProjectionProps {
  readonly sessionId?: SessionId
  readonly engine?: EngineStore
}

/** Store view first; the raw projection covers only the pre-binding frame. */
export function EngineStatusIndicator({ sessionId, engine, useProjection, t }: EngineStatusProps) {
  const snapshot = useSyncExternalStore(
    engine?.subscribe ?? NO_ENGINE.subscribe,
    engine?.getSnapshot ?? NO_ENGINE.getSnapshot,
  )
  const runtime = useProjection?.(AGY_PROJECTION_KEY)
  const model = useProjection?.('modelSelection')
  const view = engine && snapshot ? engineSessionView(snapshot, sessionId) : undefined
  if (view?.bound) return <EngineIndicator family={view.family} locked={view.locked} t={t} />
  if (runtime === undefined) return null
  return <EngineIndicator family={projectedFamily(runtime, model)} locked={runtime.locked} t={t} />
}
