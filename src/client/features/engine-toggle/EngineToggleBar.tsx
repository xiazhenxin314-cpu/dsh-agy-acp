import { useId, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react'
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

interface SwitchButtonProps {
  sessionId?: SessionId
  wide: boolean
  agy: boolean
  locked: boolean
  inactive: boolean
  switching: boolean
  current: string
  target: string
  currentAttr: 'AGY' | 'DSH'
  targetAttr: 'AGY' | 'DSH'
  label: string
  issue?: string
  engine: EngineStore
  useDocumentPortal: GlobalStandardProps['useDocumentPortal']
  t: AgyTranslate
}

function LockedSwitchWithConfirm({
  sessionId, wide, agy, inactive, switching, current, target, currentAttr, targetAttr, label, issue, engine, useDocumentPortal, t,
}: Omit<SwitchButtonProps, 'locked'>) {
  const Portal = useDocumentPortal()
  const panel = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const confirmBtn = useRef<HTMLButtonElement>(null)
  const id = useId()
  const [open, setOpen] = useState(false)

  function onTriggerClick(event: MouseEvent<HTMLButtonElement>) {
    const node = panel.current
    if (!node) return
    const rect = event.currentTarget.getBoundingClientRect()
    const { clientWidth, clientHeight } = event.currentTarget.ownerDocument.documentElement
    const below = clientHeight - rect.bottom
    const flip = below < 160 && rect.top > below
    node.style.left = `${Math.max(8, Math.min(rect.left, clientWidth - 280))}px`
    node.style.top = flip ? 'auto' : `${rect.bottom + 6}px`
    node.style.bottom = flip ? `${clientHeight - rect.top + 6}px` : 'auto'
  }

  return <>
    <button
      ref={trigger}
      type="button"
      className="agy-acp-engine-switch"
      data-engine={currentAttr}
      data-locked="true"
      data-problem={!!issue}
      popoverTarget={id}
      aria-controls={id}
      aria-expanded={open}
      aria-label={label}
      aria-disabled={inactive}
      aria-busy={switching}
      title={issue ? `${label} · ${issue}` : label}
      disabled={inactive}
      onClick={onTriggerClick}
    >
      {wide ? <>
        <span className="agy-acp-engine-track" aria-hidden="true"><span className="agy-acp-engine-thumb" /></span>
        <span className="agy-acp-engine-caption" aria-hidden="true">
          <EngineMark agy={agy} size={17} />
          <LockIcon />
        </span>
      </> : <>
        <EngineMark agy={agy} size={19} />
        <span className="agy-acp-engine-dot" aria-hidden="true" />
        <span className="agy-acp-rail-lock"><LockIcon /></span>
      </>}
    </button>
    <Portal>
      <div
        ref={panel}
        id={id}
        popover="auto"
        className="agy-acp-lock-popover"
        role="dialog"
        aria-label={t('engine.confirmTitle', { current })}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          queueMicrotask(() => trigger.current?.focus({ preventScroll: true }))
        }}
        onToggle={(e) => {
          const isOpen = (e as unknown as { newState?: string }).newState === 'open'
          setOpen(isOpen)
          if (isOpen) queueMicrotask(() => confirmBtn.current?.focus({ preventScroll: true }))
        }}
      >
        <div className="agy-acp-lock-title">
          <LockIcon />
          <span>{t('engine.confirmTitle', { current })}</span>
        </div>
        <p className="agy-acp-lock-desc">{t('engine.confirmDesc', { current, target })}</p>
        <div className="agy-acp-lock-actions">
          <button
            type="button"
            className="agy-acp-lock-cancel"
            onClick={() => {
              panel.current?.hidePopover()
              trigger.current?.focus({ preventScroll: true })
            }}
          >
            {t('engine.confirmCancel')}
          </button>
          <button
            ref={confirmBtn}
            type="button"
            className="agy-acp-lock-confirm"
            data-target={targetAttr}
            onClick={() => {
              panel.current?.hidePopover()
              // Return focus to the trigger after the commit, not before it.
              queueMicrotask(() => trigger.current?.focus({ preventScroll: true }))
              if (sessionId) void engine.switchEngine(sessionId)
            }}
          >
            {t('engine.confirmStart', { target })}
          </button>
        </div>
      </div>
    </Portal>
  </>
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
  const target = agy ? 'DSH' : 'AGY'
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
      {locked && useDocumentPortal ? (
        <LockedSwitchWithConfirm
          sessionId={sessionId}
          wide={wide}
          agy={agy}
          inactive={inactive}
          switching={session.switching}
          current={currentName}
          target={targetName}
          currentAttr={current}
          targetAttr={target}
          label={label}
          issue={issue}
          engine={engine}
          useDocumentPortal={useDocumentPortal}
          t={t}
        />
      ) : (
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
      )}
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
