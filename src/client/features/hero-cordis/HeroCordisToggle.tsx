import { useEffect, useSyncExternalStore } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ModelSelectionProjection } from '@deepseek-ai/dsh-agent/types'
import type { AgyRuntimeProjectionView } from '../../../shared/contracts.js'
import type { AgyTranslate } from '../../messages.js'
import { projectedFamily } from '../engine-toggle/session.js'
import type { EngineStore } from '../engine-toggle/store.js'

interface HeroCordisToggleProps {
  sessionId?: SessionId
  runtime?: AgyRuntimeProjectionView
  model?: ModelSelectionProjection
  engine: EngineStore
  t: AgyTranslate
}

function MiniLockIcon() {
  return <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
    <rect x="2.4" y="5.3" width="7.2" height="5" rx="1.2" />
    <path d="M4 5.3V3.6a2 2 0 0 1 4 0v1.7" />
  </svg>
}

export function HeroCordisToggle({ sessionId, runtime, model, engine, t }: HeroCordisToggleProps) {
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const effectiveRuntime = runtime ?? (sessionId && snap.sessionId === sessionId ? snap.runtime : undefined)
  const hasExplicitModel = Boolean(model?.next || model?.lastUsed)
  const family = (effectiveRuntime?.family || hasExplicitModel)
    ? projectedFamily(effectiveRuntime, model)
    : (sessionId && snap.sessionId === sessionId ? snap.family : projectedFamily(effectiveRuntime, model))
  const cordisAllowed = snap.status?.submodules?.cordisPluginEnabled !== false
  const visible = family === 'agy-acp' && cordisAllowed

  useEffect(() => {
    if (!visible || !sessionId) return
    void engine.fetchSessionCordis(sessionId)
  }, [visible, sessionId, engine])

  if (!visible) return null

  const locked = effectiveRuntime?.locked === true
  const cordisEnabled = sessionId !== undefined && snap.sessionCordis?.sessionId === sessionId
    ? snap.sessionCordis.enabled
    : (effectiveRuntime?.cordisEnabled ?? snap.status?.cordisDefaultEnabled ?? false)
  const disabled = !sessionId || locked || snap.cordisSaving
  const title = locked
    ? t('cordis.lockedTooltip')
    : snap.cordisError
      ? t('cordis.saveFailed')
      : cordisEnabled
        ? t('cordis.tooltipOn')
        : t('cordis.tooltipOff')

  return (
    <button
      type="button"
      className="agy-acp-hero-cordis"
      role="switch"
      aria-checked={cordisEnabled}
      aria-label={`${t('cordis.label')} · ${title}`}
      aria-disabled={disabled}
      aria-busy={snap.cordisSaving}
      data-active={cordisEnabled ? 'true' : 'false'}
      data-locked={locked ? 'true' : 'false'}
      data-problem={snap.cordisError ? 'true' : 'false'}
      title={title}
      disabled={disabled}
      onClick={() => {
        if (!disabled && sessionId) void engine.updateSessionCordis(sessionId, !cordisEnabled)
      }}
    >
      <span className="agy-acp-hero-cordis-label">
        <span>{t('cordis.label')}</span>
        {locked && <MiniLockIcon />}
      </span>
      <span className="agy-acp-hero-cordis-track" aria-hidden="true">
        <span className="agy-acp-hero-cordis-thumb" />
      </span>
    </button>
  )
}
