/**
 * Dedicated Antigravity Model & Reasoning Effort Picker (`conversation.input.right`).
 * Matches DSH native `ModelSelect` two-level drill-down (`root` -> `model` / `effort`),
 * surface material, typography, and keyboard semantics while keeping the 4-color
 * Antigravity star prefix on the trigger and bridging `conversation.input.model.label`.
 *
 * @module client/features/model-selector/AgyModelPicker
 */
import {
  useEffect, useId, useMemo, useRef, useState, useSyncExternalStore,
  type CSSProperties, type FocusEvent, type KeyboardEvent, type MouseEvent,
} from 'react'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { AGY_PROVIDER_ID, isBridgedModelId } from '../../../shared/constants.js'
import type { AgyAdvertisedModel, AgyRuntimeProjectionView } from '../../../shared/contracts.js'
import type { AgyTranslate } from '../../messages.js'
import { GeminiAuroraIcon } from '../brand-marks/BrandIcons.js'
import { LockIcon } from '../engine-toggle/EngineToggleBar.js'
import type { ProviderController } from '../dsh-provider/controller.js'
import type { EngineStore } from '../engine-toggle/store.js'
import { engineSessionView } from '../engine-toggle/view.js'
import { AgyModelMenu, ChevronDownIcon, type ModelSourceTab, type PickerPane } from './AgyModelMenu.js'
import {
  computePopoverCoords,
  filterAgyModels,
  groupAgyModels,
  resolveActiveModelAndEffort,
  resolveNextEffort,
} from './helpers.js'
import {
  AgyModelLabel,
  MODEL_LABEL_SLOT,
  resolveSafeModelLabelComponent,
  type ModelLabelSlotRegistry,
} from './ModelLabelBridge.js'

export interface AgyModelPickerProps {
  sessionId: SessionId
  engine: EngineStore
  provider?: ProviderController
  t: AgyTranslate
  /** Optional slot registry used to bridge `conversation.input.model.label` safely. */
  slots?: ModelLabelSlotRegistry
  /** Raw projection fallback, used only before the store binds this session. */
  runtime?: AgyRuntimeProjectionView
  useDocumentPortal?: GlobalStandardProps['useDocumentPortal']
}

const EMPTY_PROVIDER_SUB = () => () => {}
const EMPTY_PROVIDER_STATE = { enabled: false, loading: false, saving: false, saveFailed: false, availableDshModels: [], enabledModels: [], advertisedBridgedModels: [] } as const
const MENU_ITEM_SELECTOR = 'button[role="menuitem"]:not([disabled]), button[role="menuitemradio"]:not([disabled])'

export function AgyModelPicker({
  sessionId, engine, provider, t, slots, runtime, useDocumentPortal,
}: AgyModelPickerProps) {
  const view = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const providerSnap = useSyncExternalStore(provider ? provider.subscribe : EMPTY_PROVIDER_SUB, provider ? provider.getSnapshot : () => EMPTY_PROVIDER_STATE)
  const Portal = useDocumentPortal?.()
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const paneFocusRef = useRef<'drill' | 'model' | 'effort' | null>(null)
  const id = useId()
  const anchorName = `--agy-model-${id.replace(/[^\w-]/g, '')}`

  const [open, setOpen] = useState(false)
  const [pane, setPane] = useState<PickerPane>('root')
  const [sourceTab, setSourceTab] = useState<ModelSourceTab>('agy')
  const [query, setQuery] = useState('')
  const [highlightedIndex, setHighlightedIndex] = useState<number | null>(null)
  const [selectionFocus, setSelectionFocus] = useState(false)
  const [coords, setCoords] = useState<{ left: number; top?: number; bottom?: number }>({ left: 12, bottom: 56 })
  const [, setSlotVersion] = useState(0)

  const session = engineSessionView(view, sessionId)
  // One scope for the picker, the stock-seat hiding attribute and the badges:
  // a second raw projection here could mount AGY beside a DSH model seat.
  const family = session.family
  const isAgy = family === AGY_PROVIDER_ID
  const lockedDisabled = session.bound
    ? session.strict
    : Boolean(runtime?.locked && runtime.strictSingleModelLock)
  const switching = session.switching
  const inactive = lockedDisabled || switching

  const agyModels = view.status?.availableAgyModels ?? []
  const dshModels = providerSnap.enabled ? providerSnap.advertisedBridgedModels : []
  const showSourceTabs = dshModels.length > 0
  const effectiveSourceTab: ModelSourceTab = showSourceTabs ? sourceTab : 'agy'
  const allModels = useMemo(() => [...agyModels, ...dshModels], [agyModels, dshModels])
  const models = effectiveSourceTab === 'dsh' ? dshModels : agyModels
  const { activeModel, efforts, activeEffort } = resolveActiveModelAndEffort(
    allModels, session.model, session.reasoningEffort,
  )
  const activeEffortId = activeEffort?.id
  const showSearch = models.length > 4
  const filteredModels = useMemo(
    () => filterAgyModels(models, showSearch ? query : ''),
    [models, query, showSearch],
  )
  const groupedModels = useMemo(() => groupAgyModels(filteredModels), [filteredModels])
  const visibleModels = useMemo(() => groupedModels.flatMap((g) => g.models), [groupedModels])
  const currentVisibleIndex = visibleModels.findIndex((m) => m.id === activeModel?.id)
  const activeModelIndex = visibleModels.length === 0
    ? -1
    : Math.min(highlightedIndex ?? Math.max(0, currentVisibleIndex), visibleModels.length - 1)
  const labelComponent = resolveSafeModelLabelComponent(slots)

  const focusTrigger = () => triggerRef.current?.focus({ preventScroll: true })
  const closePanel = (restoreFocus = false) => {
    setOpen(false)
    setPane('root')
    setQuery('')
    setHighlightedIndex(null)
    if (restoreFocus) queueMicrotask(focusTrigger)
  }

  useEffect(() => slots?.subscribe?.(MODEL_LABEL_SLOT, () => setSlotVersion((v) => v + 1)), [slots])

  useEffect(() => {
    if (isAgy && !lockedDisabled) return
    closePanel()
  }, [isAgy, lockedDisabled])

  useEffect(() => {
    closePanel()
  }, [sessionId])

  useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const onPointerDown = (event: Event) => {
      const target = event.target as Node | null
      if (target && (rootRef.current?.contains(target) || menuRef.current?.contains(target))) return
      closePanel()
    }
    const onDocumentKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (rootRef.current?.contains(event.target as Node) || menuRef.current?.contains(event.target as Node)) return
      event.preventDefault()
      if (pane !== 'root' && activeModel) {
        paneFocusRef.current = pane
        setPane('root')
      } else {
        closePanel(true)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('mousedown', onPointerDown, true)
    document.addEventListener('keydown', onDocumentKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('mousedown', onPointerDown, true)
      document.removeEventListener('keydown', onDocumentKeyDown)
    }
  }, [open, pane, activeModel])

  useEffect(() => {
    if (!open || typeof window === 'undefined') return
    const sync = () => {
      if (triggerRef.current) setCoords(computePopoverCoords(triggerRef.current))
    }
    const onScroll = (event: Event) => {
      const target = event.target
      if (target instanceof Node && menuRef.current?.contains(target)) return
      sync()
    }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', sync)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', sync)
    }
  }, [open])

  useEffect(() => {
    const intent = paneFocusRef.current
    paneFocusRef.current = null
    if (!open || intent === null) return
    if (intent === 'drill') {
      if (pane === 'model' && showSearch) {
        searchRef.current?.focus({ preventScroll: true })
        return
      }
      const checked = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"][aria-checked="true"]:not([disabled])')
      const target = checked ?? itemRefs.current.find((item) => item !== null && !item.disabled)
      ;(target ?? triggerRef.current)?.focus({ preventScroll: true })
      return
    }
    const cell = itemRefs.current[intent === 'effort' ? 1 : 0]
    ;(cell && !cell.disabled ? cell : triggerRef.current)?.focus({ preventScroll: true })
  }, [open, pane, showSearch])

  if (!isAgy) return null

  const openMenu = () => {
    if (inactive) return
    if (triggerRef.current) setCoords(computePopoverCoords(triggerRef.current))
    setSelectionFocus(false)
    setQuery('')
    setHighlightedIndex(null)
    setSourceTab(showSourceTabs && isBridgedModelId(activeModel?.id ?? session.model) ? 'dsh' : 'agy')
    if (!activeModel) paneFocusRef.current = 'drill'
    setPane(activeModel ? 'root' : 'model')
    setOpen(true)
  }

  const drillTo = (next: 'model' | 'effort') => {
    setQuery('')
    setHighlightedIndex(null)
    paneFocusRef.current = 'drill'
    setPane(next)
  }

  const backToRoot = (from: 'model' | 'effort') => {
    paneFocusRef.current = from
    setPane('root')
  }

  const commitSelection = (modelId: string, effortId?: string) => {
    if (inactive) return
    setSelectionFocus(true)
    queueMicrotask(focusTrigger)
    void engine.selectAgyModel(sessionId, modelId, effortId).then((ok) => {
      if (ok && rootRef.current !== null) closePanel(true)
    })
  }

  const pickModel = (model: AgyAdvertisedModel) => {
    if (inactive) return
    commitSelection(model.id, resolveNextEffort(model, activeEffortId))
  }

  const pickEffort = (effortId: string) => {
    if (inactive || !activeModel) return
    commitSelection(activeModel.id, effortId)
  }

  const moveFocus = (offset: number) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>(MENU_ITEM_SELECTOR) ?? [])
    if (items.length === 0) return
    const activeIdx = items.findIndex((item) => item === document.activeElement)
    const next = activeIdx === -1
      ? (offset > 0 ? 0 : items.length - 1)
      : (activeIdx + offset + items.length) % items.length
    items[next]?.focus({ preventScroll: true })
  }

  const handleRootKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      if (pane !== 'root' && activeModel) backToRoot(pane)
      else closePanel(true)
      return
    }
    if (!open) return
    if (pane === 'model' && showSearch && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      if (!inactive && visibleModels.length > 0) {
        const dir = event.key === 'ArrowDown' ? 1 : -1
        setHighlightedIndex((activeModelIndex + dir + visibleModels.length) % visibleModels.length)
        searchRef.current?.focus({ preventScroll: true })
      }
      return
    }
    if (pane === 'model' && showSearch && event.target === searchRef.current
      && (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey))) {
      if (event.key === 'Tab' && visibleModels.length === 0) return
      event.preventDefault()
      const target = visibleModels[activeModelIndex]
      if (!inactive && target) pickModel(target)
      return
    }
    if (event.key === 'Tab') {
      if (event.shiftKey) {
        event.preventDefault()
        if (pane !== 'root' && activeModel) backToRoot(pane)
        else closePanel(true)
        return
      }
      const focused = document.activeElement
      const rows = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>(MENU_ITEM_SELECTOR) ?? [])
      const focusedRow = rows.find((item) => item === focused)
      if (focusedRow) {
        event.preventDefault()
        focusedRow.click()
        return
      }
      if (focused !== triggerRef.current) return
      event.preventDefault()
      if (pane === 'model' && showSearch) {
        setHighlightedIndex(null)
        searchRef.current?.focus({ preventScroll: true })
        return
      }
      const checked = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"][aria-checked="true"]:not([disabled])')
      ;(checked ?? rows[0])?.focus({ preventScroll: true })
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      moveFocus(event.key === 'ArrowDown' ? 1 : -1)
    }
  }

  const handleRootBlur = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null
    if (next && (rootRef.current?.contains(next) || menuRef.current?.contains(next))) return
    closePanel()
  }

  const handleRootMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as Partial<Element>
    if (target.closest?.('button') != null
      || (menuRef.current?.contains(event.target as Node) === true
        && target.closest?.('a[href], input, select, textarea, [role="button"], [contenteditable], [tabindex]') === null)
    ) {
      event.preventDefault()
    }
  }

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (inactive || open) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      openMenu()
    }
  }

  const displayModelName = activeModel?.name || session.model || t('model.select')
  const triggerAriaLabel = activeEffort
    ? `${t('model.menuAgy')}: ${displayModelName} · ${activeEffort.name}`
    : `${t('model.menuAgy')}: ${displayModelName}`
  const anchorCss = {
    '--agy-model-anchor': anchorName,
    '--agy-menu-fallback-left': `${coords.left}px`,
    ...(coords.bottom !== undefined
      ? { '--agy-menu-fallback-bottom': `${coords.bottom}px`, '--agy-menu-fallback-top': 'auto' }
      : { '--agy-menu-fallback-top': `${coords.top ?? 12}px`, '--agy-menu-fallback-bottom': 'auto' }),
  } as CSSProperties

  const menuElement = (
    <AgyModelMenu
      id={id}
      pane={pane}
      menuRef={menuRef}
      searchRef={searchRef}
      itemRefs={itemRefs}
      anchorCss={anchorCss}
      t={t}
      switching={switching}
      inactive={inactive}
      modelsCount={models.length}
      showSourceTabs={showSourceTabs}
      sourceTab={effectiveSourceTab}
      onSourceTabChange={(next) => { setSourceTab(next); setQuery(''); setHighlightedIndex(0) }}
      showSearch={showSearch}
      query={query}
      onQueryChange={(next) => { setQuery(next); setHighlightedIndex(0) }}
      groupedModels={groupedModels}
      activeModel={activeModel}
      displayModelName={displayModelName}
      activeModelIndex={activeModelIndex}
      onHighlight={setHighlightedIndex}
      efforts={efforts}
      activeEffort={activeEffort}
      labelComponent={labelComponent}
      errorKey={session.errorSource === 'model' ? session.error : undefined}
      onDrill={drillTo}
      onPickModel={pickModel}
      onPickEffort={pickEffort}
    />
  )

  return (
    <div
      ref={rootRef}
      className="agy-acp-model-picker"
      data-agy-model-picker="true"
      data-locked={lockedDisabled ? 'true' : 'false'}
      onKeyDown={handleRootKeyDown}
      onBlur={handleRootBlur}
      onMouseDown={handleRootMouseDown}
    >
      <button
        ref={triggerRef}
        type="button"
        className="agy-acp-model-trigger"
        style={anchorCss}
        data-locked={lockedDisabled ? 'true' : 'false'}
        data-switching={switching ? 'true' : 'false'}
        data-selection-focus={selectionFocus ? '' : undefined}
        disabled={inactive}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? `${id}-menu` : undefined}
        aria-disabled={inactive}
        aria-busy={switching}
        aria-label={triggerAriaLabel}
        title={lockedDisabled ? t('model.locked') : triggerAriaLabel}
        onBlur={() => setSelectionFocus(false)}
        onClick={() => { if (open) closePanel(true); else openMenu() }}
        onKeyDown={handleTriggerKeyDown}
      >
        <GeminiAuroraIcon size={13} className="agy-acp-model-trigger-icon" />
        <span className="agy-acp-model-trigger-name">
          {activeModel
            ? <AgyModelLabel model={activeModel} placement="trigger" selected labelComponent={labelComponent} />
            : displayModelName}
        </span>
        {activeEffort && <span className="agy-acp-model-trigger-effort">{activeEffort.name}</span>}
        {lockedDisabled ? <LockIcon /> : switching ? <span className="agy-acp-model-spinner" aria-hidden="true" /> : <ChevronDownIcon />}
      </button>
      {open && (Portal ? <Portal>{menuElement}</Portal> : menuElement)}
    </div>
  )
}
