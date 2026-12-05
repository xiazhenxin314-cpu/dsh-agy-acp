/**
 * Dedicated Antigravity Model & Thinking Effort Picker (`conversation.input.right`).
 *
 * @module client/features/model-selector/AgyModelPicker
 */
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { AGY_PROVIDER_ID } from '../../../shared/constants.js'
import type { AgyAdvertisedModel, AgyRuntimeProjectionView } from '../../../shared/contracts.js'
import type { AgyTranslate } from '../../messages.js'
import { GeminiAuroraIcon } from '../brand-marks/BrandIcons.js'
import { LockIcon } from '../engine-toggle/EngineToggleBar.js'
import type { EngineStore } from '../engine-toggle/store.js'
import {
  computePopoverCoords,
  filterAgyModels,
  formatContextBadge,
  nextListNavIndex,
  resolveActiveModelAndEffort,
  resolveNextEffort,
} from './helpers.js'

export interface AgyModelPickerProps {
  sessionId: SessionId
  engine: EngineStore
  t: AgyTranslate
  runtime?: AgyRuntimeProjectionView
  useDocumentPortal?: GlobalStandardProps['useDocumentPortal']
}

function ChevronDownIcon() {
  return (
    <svg className="agy-acp-model-chevron" width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 4.5 6 7.5 9 4.5" />
    </svg>
  )
}

export function AgyModelPicker({ sessionId, engine, t, runtime, useDocumentPortal }: AgyModelPickerProps) {
  const view = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const Portal = useDocumentPortal?.()
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const panelId = useId()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [coords, setCoords] = useState<{ left: number; top?: number; bottom?: number }>({ left: 12, bottom: 56 })

  const matchingSession = view.sessionId === sessionId
  const optimistic = matchingSession && view.optimisticSessionId === sessionId
  const activeRuntime = optimistic ? view.runtime : (runtime ?? (matchingSession ? view.runtime : undefined))
  const isAgy = optimistic
    ? view.family === AGY_PROVIDER_ID
    : (activeRuntime?.family === AGY_PROVIDER_ID || (view.family === AGY_PROVIDER_ID && matchingSession))
  const lockedDisabled = Boolean(activeRuntime?.locked && activeRuntime.strictSingleModelLock)

  const models = view.status?.availableAgyModels ?? []
  const { activeModelId, activeModel, efforts, activeEffort } = resolveActiveModelAndEffort(
    models,
    activeRuntime,
    view.status?.defaultAgySelection,
  )
  const activeEffortId = activeEffort?.id

  const filteredModels = useMemo(() => filterAgyModels(models, query), [models, query])

  useEffect(() => {
    if (!isAgy || lockedDisabled) setOpen(false)
  }, [isAgy, lockedDisabled])

  useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const onPointerDown = (event: Event) => {
      const target = event.target as Node | null
      if (target && (rootRef.current?.contains(target) || panelRef.current?.contains(target))) return
      setOpen(false)
      setQuery('')
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        setQuery('')
        triggerRef.current?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  if (!isAgy) return null

  const updateCoords = () => {
    if (triggerRef.current) setCoords(computePopoverCoords(triggerRef.current))
  }

  const toggleOpen = () => {
    if (lockedDisabled) return
    if (!open) {
      updateCoords()
      setQuery('')
      setOpen(true)
    } else {
      setOpen(false)
      setQuery('')
    }
  }

  const pickModel = (model: AgyAdvertisedModel) => {
    if (lockedDisabled) return
    void engine.selectAgyModel(sessionId, model.id, resolveNextEffort(model, activeEffortId))
    if (model.efforts.length === 0) {
      setOpen(false)
      setQuery('')
      triggerRef.current?.focus({ preventScroll: true })
    }
  }

  const pickEffort = (effortId: string) => {
    if (lockedDisabled || !activeModel) return
    void engine.selectAgyModel(sessionId, activeModel.id, effortId)
  }

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (lockedDisabled) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      updateCoords()
      setQuery('')
      setOpen(true)
      queueMicrotask(() => {
        const idx = Math.max(0, filteredModels.findIndex(m => m.id === activeModel?.id))
        optionRefs.current[idx]?.focus({ preventScroll: true })
      })
    }
  }

  const handleModelKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = nextListNavIndex(event.key, index, filteredModels.length)
    if (next >= 0) {
      event.preventDefault()
      optionRefs.current[next]?.focus({ preventScroll: true })
    }
  }

  const displayModelName = activeModel?.name || activeModelId || t('model.select')
  const triggerAriaLabel = activeEffort
    ? `${t('model.menuAgy')}: ${displayModelName} · ${activeEffort.name}`
    : `${t('model.menuAgy')}: ${displayModelName}`

  const panel = (
    <div
      ref={panelRef}
      id={panelId}
      className="agy-acp-model-popover"
      role="dialog"
      aria-label={t('model.menuAgy')}
      style={{
        left: `${coords.left}px`,
        ...(coords.bottom !== undefined ? { bottom: `${coords.bottom}px` } : { top: `${coords.top ?? 12}px` }),
      }}
    >
      <div className="agy-acp-model-popover-head">
        <span className="agy-acp-model-popover-title">
          <GeminiAuroraIcon size={13} />
          <span>{t('model.menuAgy')}</span>
        </span>
        {activeModel && <span className="agy-acp-model-ctx">{formatContextBadge(activeModel.contextWindow)}</span>}
      </div>
      {models.length >= 6 && (
        <input
          type="search"
          className="agy-acp-model-search"
          value={query}
          placeholder={t('model.searchPlaceholder')}
          aria-label={t('model.searchPlaceholder')}
          onChange={e => setQuery(e.currentTarget.value)}
        />
      )}
      <div className="agy-acp-model-list" role="radiogroup" aria-label={t('model.rowModel')}>
        {filteredModels.length === 0 ? (
          <div className="agy-acp-model-empty">{t(models.length === 0 ? 'model.empty' : 'model.noResults')}</div>
        ) : (
          filteredModels.map((model, index) => {
            const selected = model.id === activeModel?.id
            return (
              <button
                key={model.id}
                ref={el => { optionRefs.current[index] = el }}
                type="button"
                role="radio"
                aria-checked={selected}
                className="agy-acp-model-option"
                data-model-id={model.id}
                disabled={lockedDisabled}
                onClick={() => pickModel(model)}
                onKeyDown={e => handleModelKeyDown(e, index)}
              >
                <span className="agy-acp-model-option-main">
                  <span className="agy-acp-model-option-name">{model.name}</span>
                  {model.description && <span className="agy-acp-model-option-desc">{model.description}</span>}
                </span>
                <span className="agy-acp-model-option-meta">
                  <span className="agy-acp-model-ctx">{formatContextBadge(model.contextWindow)}</span>
                  {selected && <span className="agy-acp-model-check" aria-hidden="true">✓</span>}
                </span>
              </button>
            )
          })
        )}
      </div>
      {efforts.length > 0 && activeModel && (
        <div className="agy-acp-model-effort-section">
          <div className="agy-acp-model-section-label">{t('model.rowEffort')}</div>
          <div className="agy-acp-model-efforts" role="radiogroup" aria-label={t('model.rowEffort')}>
            {efforts.map(effort => {
              const selected = effort.id === activeEffortId
              return (
                <button
                  key={effort.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className="agy-acp-model-effort-chip"
                  data-effort-id={effort.id}
                  data-active={selected ? 'true' : 'false'}
                  disabled={lockedDisabled}
                  onClick={() => pickEffort(effort.id)}
                >
                  {effort.name}
                </button>
              )
            })}
          </div>
        </div>
      )}
      {view.error === 'engine.switchFailed' && (
        <div role="status" className="agy-acp-model-error">{t('engine.switchFailed')}</div>
      )}
    </div>
  )

  return (
    <div
      ref={rootRef}
      className="agy-acp-model-picker"
      data-agy-model-picker="true"
      data-locked={lockedDisabled ? 'true' : 'false'}
    >
      <button
        ref={triggerRef}
        type="button"
        className="agy-acp-model-trigger"
        data-locked={lockedDisabled ? 'true' : 'false'}
        disabled={lockedDisabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-disabled={lockedDisabled}
        aria-label={triggerAriaLabel}
        title={lockedDisabled ? t('model.locked') : triggerAriaLabel}
        onClick={toggleOpen}
        onKeyDown={handleTriggerKeyDown}
      >
        <GeminiAuroraIcon size={13} className="agy-acp-model-trigger-icon" />
        <span className="agy-acp-model-trigger-name">{displayModelName}</span>
        {activeEffort && <span className="agy-acp-model-trigger-effort">{activeEffort.name}</span>}
        {lockedDisabled ? <LockIcon /> : <ChevronDownIcon />}
      </button>
      {open && (Portal ? <Portal>{panel}</Portal> : panel)}
    </div>
  )
}
