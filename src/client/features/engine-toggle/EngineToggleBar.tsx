import { useSyncExternalStore } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { RuntimeFamily } from '../../../shared/family.js'
import type { AgyTranslate } from '../../messages.js'
import { DeepSeekWhaleIcon, GeminiAuroraIcon } from '../brand-marks/BrandIcons.js'
import { ThemePicker } from '../theme-engine/ThemePicker.js'
import type { ThemeController } from '../theme-engine/controller.js'
import type { EngineStore } from './store.js'
import { engineSessionView } from './view.js'

export function LockIcon() {
  return <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true">
    <rect x="2.4" y="5.3" width="7.2" height="5" rx="1.2" /><path d="M4 5.3V3.6a2 2 0 0 1 4 0v1.7M6 7.2v1.2" />
  </svg>
}

function EngineMark({ agy, size = 18 }: { agy: boolean; size?: number }) {
  return agy
    ? <GeminiAuroraIcon size={size} className="agy-acp-brand-gemini" />
    : <DeepSeekWhaleIcon size={Math.round(size * 1.12)} className="agy-acp-brand-whale" />
}

interface Props {
  sessionId?: SessionId
  wide: boolean
  engine: EngineStore
  themes: ThemeController
  useDocumentPortal?: GlobalStandardProps['useDocumentPortal']
  t: AgyTranslate
}

export function EngineToggleBar({ sessionId, wide, engine, themes, useDocumentPortal, t }: Props) {
  const view = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const theme = useSyncExternalStore(themes.subscribe, themes.getSnapshot)
  // One authoritative view: the optimistic overlay and the live projection can
  // never disagree here, and the switch is inert while a mutation is in flight.
  const session = engineSessionView(view, sessionId)
  const live = session.bound
  const agy = live && session.family === 'agy-acp'
  const locked = live && session.locked
  const current = agy ? 'AGY' : 'DSH'
  const currentName = agy ? 'Antigravity' : 'DeepSeek Harness'
  const targetName = agy ? 'DeepSeek Harness' : 'Antigravity'
  const label = locked ? t('engine.locked', { current: currentName, target: targetName }) : t('engine.useAgy')
  // A model-selection failure is reported once, inside the AGY picker.
  const issue = session.error && session.errorSource !== 'model' ? t(session.error)
    : view.statusFailed ? t('engine.statusFailed')
      : theme.saveFailed ? t('theme.saveFailed') : undefined

  // Fix F-07: always disable while switching or disconnected even when locked.
  const inactive = !live || !view.runtime || session.switching
  return <>
    <div className="agy-acp-engine-bar" data-wide={wide}>
      {wide && useDocumentPortal && <ThemePicker themes={themes} t={t} useDocumentPortal={useDocumentPortal} />}
      <button type="button" className="agy-acp-engine-switch" data-engine={current} data-locked={locked}
        data-problem={!!issue} role={locked ? undefined : 'switch'} aria-checked={locked ? undefined : agy}
        aria-label={label} aria-disabled={inactive} aria-busy={session.switching}
        title={issue ? `${label} · ${issue}` : label} disabled={inactive}
        onClick={() => { if (sessionId) void engine.switchEngine(sessionId) }}>
        {wide ? <>
          <span className="agy-acp-engine-track" aria-hidden="true"><span className="agy-acp-engine-thumb" /></span>
          <span className="agy-acp-engine-caption" aria-hidden="true">
            <EngineMark agy={agy} size={17} />
            {locked && <LockIcon />}
          </span>
        </> : <>
          <EngineMark agy={agy} size={19} />
          <span className="agy-acp-engine-dot" aria-hidden="true" />
          {locked && <span className="agy-acp-rail-lock"><LockIcon /></span>}
        </>}
      </button>
    </div>
    {issue && <span role="status" className="agy-acp-error agy-acp-engine-error" data-wide={wide}>{issue}</span>}
  </>
}

export function EngineIndicator({ family, locked, t }: { family: RuntimeFamily; locked: boolean; t: AgyTranslate }) {
  const agy = family === 'agy-acp'
  const current = agy ? 'AGY' : 'DSH'
  const currentName = agy ? 'Antigravity' : 'DeepSeek Harness'
  const label = t(locked ? 'engine.currentLocked' : 'engine.current', { current: currentName })
  return <span className="agy-acp-engine-indicator" data-engine={current} role="img" title={label} aria-label={label}>
    <EngineMark agy={agy} size={14} />{locked && <LockIcon />}
  </span>
}
