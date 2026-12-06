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
import { engineSessionView } from '../engine-toggle/view.js'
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
  /** Raw projection fallback, used only before the store binds this session. */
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
  const focusTrigger = () => triggerRef.current?.focus({ preventScroll: true })
  const closePanel = () => { setOpen(false); setQuery('') }

  // The store view is the only source while it is bound to this session; the
  // raw projection is the fallback for the first frame before that binding.
  const session = engineSessionView(view, sessionId)
  const family = session.bound || session.optimistic ? session.family : runtime?.family ?? session.family
  const isAgy = family === AGY_PROVIDER_ID
  const lockedDisabled = session.bound
    ? session.strict
    : Boolean(runtime?.locked && runtime.strictSingleModelLock)
  const switching = session.switching
  const inactive = lockedDisabled || switching

  const models = view.status?.availableAgyModels ?? []
  const { activeModel, efforts, activeEffort } = resolveActiveModelAndEffort(
    models, session.model, session.reasoningEffort,
  )
  const activeModelId = activeModel?.id
  const activeEffortId = activeEffort?.id

  const filteredModels = useMemo(() => filterAgyModels(models, query), [models, query])

  useEffect(() => {
    // Stay open while a mutation is in flight so the optimistic choice and its
    // effort chips stay visible; every control inside is inert meanwhile.
    if (isAgy && !lockedDisabled) return
    closePanel()
  }, [isAgy, lockedDisabled])

  useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const onPointerDown = (event: Event) => {
      const target = event.target as Node | null
      if (target && (rootRef.current?.contains(target) || panelRef.current?.contains(target))) return
      closePanel()
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closePanel()
        focusTrigger()
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  // Keep the fixed-position panel pinned to its trigger while the composer or
  // the window scrolls and resizes underneath it.
  useEffect(() => {
    if (!open || typeof window === 'undefined') return
    const sync = () => {
      if (triggerRef.current) setCoords(computePopoverCoords(triggerRef.current))
    }
    window.addEventListener('scroll', sync, true)
    window.addEventListener('resize', sync)
    return () => {
      window.removeEventListener('scroll', sync, true)
      window.removeEventListener('resize', sync)
    }
  }, [open])

  if (!isAgy) return null

  const updateCoords = () => {
    if (triggerRef.current) setCoords(computePopoverCoords(triggerRef.current))
  }

  const toggleOpen = () => {
    if (inactive) return
    if (!open) {
      updateCoords()
      setQuery('')
      setOpen(true)
    } else {
      closePanel()
    }
  }

  const pickModel = (model: AgyAdvertisedModel) => {
    if (inactive) return
    void engine.selectAgyModel(sessionId, model.id, resolveNextEffort(model, activeEffortId))
    if (model.efforts.length === 0) closePanel()
    // The commit already happened: hand focus back once React settles.
    queueMicrotask(focusTrigger)
  }

  const pickEffort = (effortId: string) => {
    if (inactive || !activeModel) return
    void engine.selectAgyModel(sessionId, activeModel.id, effortId)
    queueMicrotask(focusTrigger)
  }

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (inactive) return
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
                disabled={inactive}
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
                  disabled={inactive}
                  onClick={() => pickEffort(effort.id)}
                >
                  {effort.name}
                </button>
              )
            })}
          </div>
        </div>
      )}
      {session.errorSource === 'model' && session.error && (
        <div role="status" className="agy-acp-model-error">{t(session.error)}</div>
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
        data-switching={switching ? 'true' : 'false'}
        disabled={inactive}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-disabled={inactive}
        aria-busy={switching}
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
