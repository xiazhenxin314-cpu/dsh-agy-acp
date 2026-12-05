import { useId, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { RuntimeFamily } from '../../../shared/family.js'
import type { AgyTranslate } from '../../messages.js'
import { ThemePicker } from '../theme-engine/ThemePicker.js'
import type { ThemeController } from '../theme-engine/controller.js'
import type { EngineStore } from './store.js'

export function LockIcon() {
  return <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true">
    <rect x="2.4" y="5.3" width="7.2" height="5" rx="1.2" /><path d="M4 5.3V3.6a2 2 0 0 1 4 0v1.7M6 7.2v1.2" />
  </svg>
}

function EngineMark({ agy }: { agy: boolean }) {
  return <svg width="19" height="19" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    {agy ? <><path fill="currentColor" d="M10 1.5 12.65 7.3 18.5 10 12.65 12.7 10 18.5 7.35 12.7 1.5 10 7.35 7.3Z" />
      <path stroke="#b6f4ff" strokeOpacity=".75" d="m10 3.8 1.1 5.1 5.1 1.1-5.1 1.1-1.1 5.1" /></>
      : <><path stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" d="M3.4 6 10 2.6 16.6 6v7.8L10 17.4l-6.6-3.6Z" />
        <path stroke="currentColor" strokeWidth="1.2" d="m3.6 6.2 6.4 3.5 6.4-3.5M10 9.7v7.4m-5.1-6.5 2.8 1.5" /></>}
  </svg>
}

interface SwitchButtonProps {
  sessionId?: SessionId
  wide: boolean
  agy: boolean
  locked: boolean
  inactive: boolean
  switching: boolean
  current: 'AGY' | 'DSH'
  target: 'AGY' | 'DSH'
  label: string
  issue?: string
  engine: EngineStore
  useDocumentPortal: GlobalStandardProps['useDocumentPortal']
  t: AgyTranslate
}

function LockedSwitchWithConfirm({
  sessionId, wide, agy, inactive, switching, current, target, label, issue, engine, useDocumentPortal, t,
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
      data-engine={current}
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
        <span className="agy-acp-engine-caption" aria-hidden="true">{current}<LockIcon /></span>
      </> : <>
        <EngineMark agy={agy} />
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
            data-target={target}
            onClick={() => {
              panel.current?.hidePopover()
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
  const live = sessionId !== undefined && view.sessionId === sessionId
  const agy = live && view.family === 'agy-acp'
  const locked = live && view.runtime?.locked === true
  const current = agy ? 'AGY' : 'DSH'
  const target = agy ? 'DSH' : 'AGY'
  const label = locked ? t('engine.locked', { current, target }) : t('engine.useAgy')
  const issue = view.error ? t(view.error) : view.statusFailed ? t('engine.statusFailed')
    : theme.saveFailed ? t('theme.saveFailed') : undefined

  // Fix F-07: always disable while switching or disconnected even when locked.
  const inactive = !live || !view.runtime || view.switching
  return <>
    <div className="agy-acp-engine-bar" data-wide={wide}>
      {wide && useDocumentPortal && <ThemePicker themes={themes} t={t} useDocumentPortal={useDocumentPortal} />}
      {locked && useDocumentPortal ? (
        <LockedSwitchWithConfirm
          sessionId={sessionId}
          wide={wide}
          agy={agy}
          inactive={inactive}
          switching={view.switching}
          current={current}
          target={target}
          label={label}
          issue={issue}
          engine={engine}
          useDocumentPortal={useDocumentPortal}
          t={t}
        />
      ) : (
        <button type="button" className="agy-acp-engine-switch" data-engine={current} data-locked={locked}
          data-problem={!!issue} role={locked ? undefined : 'switch'} aria-checked={locked ? undefined : agy}
          aria-label={label} aria-disabled={inactive} aria-busy={view.switching}
          title={issue ? `${label} · ${issue}` : label} disabled={inactive}
          onClick={() => { if (sessionId) void engine.switchEngine(sessionId) }}>
          {wide ? <>
            <span className="agy-acp-engine-track" aria-hidden="true"><span className="agy-acp-engine-thumb" /></span>
            <span className="agy-acp-engine-caption" aria-hidden="true">{current}{locked && <LockIcon />}</span>
          </> : <>
            <EngineMark agy={agy} />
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
  const current = family === 'agy-acp' ? 'AGY' : 'DSH'
  const label = t(locked ? 'engine.currentLocked' : 'engine.current', { current })
  return <span className="agy-acp-engine-indicator" data-engine={current} role="img" title={label} aria-label={label}>
    <span className="agy-acp-engine-dot" aria-hidden="true" />{current}{locked && <LockIcon />}
  </span>
}
