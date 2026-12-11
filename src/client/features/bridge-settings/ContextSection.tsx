/**
 * Context card inside「设置 - Antigravity - 拼多多」:
 * 1. Progressive disclosure for per-`$DSH_HOME` storage paths with one-click Copy.
 * 2. Intent-driven `.md` file picker + one-click quick-add chips + duplicate highlight.
 * 3. Drag-handle-only live reordering with floating Drag Overlay, dashed Drop
 *    Placeholder, React-state-driven FLIP live reflow, and keyboard ArrowUp/Down support.
 *
 * @module client/features/bridge-settings/ContextSection
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  BridgeContextItem,
  BridgeContextItemView,
  BridgeFileEntry,
  BridgeStateResponse,
} from '../../../shared/bridge-contracts.js'
import type { AgyTranslate } from '../../messages.js'
import { fetchBridgeFiles } from './bridge-api.js'
import type { BridgeUpdateFn, BridgeUpdateOptions } from './BridgeSettingsPanel.js'
import { isDragMotionReduced, startHandleDragReorder } from './drag-reorder.js'

const MAX_QUICK_CHIPS = 6

interface ContextSectionProps {
  readonly state: BridgeStateResponse
  readonly syncing: boolean
  readonly onUpdate: BridgeUpdateFn
  readonly t: AgyTranslate
}

function DragGripIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <path d="M3 4.5h10M3 8h10M3 11.5h10" />
    </svg>
  )
}

const PLUGIN_CONTEXT_TITLE_KEYS = {
  'dsh:soul': 'bridge.context.section.soul',
  'dsh:memory': 'bridge.context.section.memory',
  'dsh:mcp-tools': 'bridge.context.section.mcpTools',
  'dsh:present-guidance': 'bridge.context.section.present',
  'dsh:image-gen': 'bridge.context.section.imageGen',
} as const

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

function normalizePathKey(raw: string): string {
  return raw.trim().replace(/\\/g, '/').replace(/^\.\//, '')
}

function contextItemTitle(item: BridgeContextItemView, t: AgyTranslate): string {
  if (item.kind === 'file') return item.title
  const sectionId = item.sectionId ?? item.id
  if (!Object.hasOwn(PLUGIN_CONTEXT_TITLE_KEYS, sectionId)) return item.title
  return t(PLUGIN_CONTEXT_TITLE_KEYS[sectionId as keyof typeof PLUGIN_CONTEXT_TITLE_KEYS])
}

function contextItemSourceLabel(item: BridgeContextItemView, t: AgyTranslate): string {
  return item.kind === 'file' ? t('bridge.context.file.source') : item.sourceLabel
}

function contextItemSizeLabel(item: BridgeContextItemView, t: AgyTranslate): string {
  if (item.byteSize > 0) return formatBytes(item.byteSize)
  return item.kind === 'plugin' ? t('bridge.context.dynamic') : '0 B'
}

function toConfigItems(views: readonly BridgeContextItemView[]): BridgeContextItem[] {
  return views.map((v, idx) => {
    const order = idx * 10
    if (v.kind === 'file') {
      return { kind: 'file', id: v.id, enabled: v.enabled, order, filePath: v.filePath ?? '', label: v.title }
    }
    return {
      kind: 'plugin',
      id: v.id,
      enabled: v.enabled,
      order,
      sectionId: v.sectionId ?? v.id,
      adapterId: v.adapterId ?? 'dsh-bridge',
      sourceLabel: v.sourceLabel,
    }
  })
}

export function ContextSection({ state, syncing, onUpdate, t }: ContextSectionProps) {
  const [filePathInput, setFilePathInput] = useState('')
  const [dirEntries, setDirEntries] = useState<readonly BridgeFileEntry[]>([])
  const [inputNotice, setInputNotice] = useState<'invalid' | 'duplicate' | null>(null)
  const [highlightId, setHighlightId] = useState<string | null>(null)
  const [copiedPath, setCopiedPath] = useState<'home' | 'dir' | null>(null)
  const [dragState, setDragState] = useState<{ draggingId: string; previewIds: readonly string[] } | null>(null)

  const listRef = useRef<HTMLDivElement | null>(null)
  const cardRefs = useRef(new Map<string, HTMLDivElement>())
  const prevTopsRef = useRef<Map<string, number> | null>(null)
  const activeDragCancelRef = useRef<(() => void) | null>(null)
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const itemsRef = useRef(state.contextItems)
  itemsRef.current = state.contextItems

  useEffect(() => {
    return () => {
      activeDragCancelRef.current?.()
      activeDragCancelRef.current = null
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    void fetchBridgeFiles(state.defaultContextDir)
      .then((res) => setDirEntries(res.entries.filter((e) => e.kind === 'file')))
      .catch(() => setDirEntries([]))
  }, [state.defaultContextDir])

  const displayItems = useMemo(() => {
    if (!dragState) return state.contextItems
    const byId = new Map(state.contextItems.map((item) => [item.id, item]))
    const ordered: BridgeContextItemView[] = []
    const seen = new Set<string>()
    for (const id of dragState.previewIds) {
      const item = byId.get(id)
      if (item && !seen.has(id)) {
        ordered.push(item)
        seen.add(id)
      }
    }
    for (const item of state.contextItems) {
      if (!seen.has(item.id)) ordered.push(item)
    }
    return ordered
  }, [dragState, state.contextItems])

  useLayoutEffect(() => {
    const prevTops = prevTopsRef.current
    if (!prevTops) return
    prevTopsRef.current = null
    if (isDragMotionReduced()) return

    for (const [id, el] of cardRefs.current.entries()) {
      if (dragState && id === dragState.draggingId) continue
      const beforeTop = prevTops.get(id)
      if (beforeTop === undefined) continue
      const afterTop = el.getBoundingClientRect().top
      const dy = beforeTop - afterTop
      if (Math.abs(dy) > 0.5) {
        el.style.transition = 'none'
        el.style.transform = `translateY(${dy}px)`
        void el.getBoundingClientRect()
        el.style.transition = 'transform 240ms cubic-bezier(0.22, 1, 0.36, 1)'
        el.style.transform = 'translateY(0)'
      }
    }
  }, [dragState])

  const existingFileKeys = useMemo(() => {
    const set = new Set<string>()
    for (const item of state.contextItems) {
      if (item.kind === 'file' && item.filePath) set.add(normalizePathKey(item.filePath))
    }
    return set
  }, [state.contextItems])

  const unaddedEntries = useMemo(
    () => dirEntries.filter((entry) => !existingFileKeys.has(normalizePathKey(entry.path))),
    [dirEntries, existingFileKeys],
  )

  const flashHighlight = (id: string) => {
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current)
    setHighlightId(id)
    cardRefs.current.get(id)?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
    highlightTimerRef.current = setTimeout(() => {
      setHighlightId(null)
      highlightTimerRef.current = null
    }, 1600)
  }

  const copyToClipboard = (which: 'home' | 'dir', value: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(value).catch(() => {})
    }
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    setCopiedPath(which)
    copyTimerRef.current = setTimeout(() => {
      setCopiedPath(null)
      copyTimerRef.current = null
    }, 1800)
  }

  const commitItems = (nextViews: readonly BridgeContextItemView[], options?: BridgeUpdateOptions) => {
    void onUpdate({ context: { items: toConfigItems(nextViews) } }, options)
  }

  const addMarkdownFile = async (rawPath: string) => {
    const trimmed = rawPath.trim()
    if (!trimmed) return
    if (!/\.md$/i.test(trimmed)) {
      setInputNotice('invalid')
      return
    }
    const normalized = normalizePathKey(trimmed)
    const duplicate = state.contextItems.find(
      (item) => item.kind === 'file' && item.filePath && normalizePathKey(item.filePath) === normalized,
    )
    if (duplicate) {
      setInputNotice('duplicate')
      flashHighlight(duplicate.id)
      return
    }

    setInputNotice(null)
    const id = `file:${Date.now().toString(36)}`
    const nextOrder = state.contextItems.length * 10
    const nextItems: BridgeContextItem[] = [
      ...toConfigItems(state.contextItems),
      { kind: 'file', id, enabled: true, order: nextOrder, filePath: trimmed },
    ]
    const ok = await onUpdate({ context: { items: nextItems } })
    if (ok) setFilePathInput('')
  }

  const removeFileItem = (item: BridgeContextItemView) => {
    const previousConfig = toConfigItems(state.contextItems)
    const next = state.contextItems.filter((x) => x.id !== item.id)
    commitItems(next, {
      undo: {
        label: t('bridge.undo.removedFile', { name: contextItemTitle(item, t) }),
        revertPatch: { context: { items: previousConfig } },
      },
    })
  }

  const commitReorderedIds = (orderedIds: readonly string[]) => {
    const snapshot = itemsRef.current
    const prevConfig = toConfigItems(snapshot)
    const byId = new Map(snapshot.map((item) => [item.id, item]))
    const nextViews = orderedIds
      .map((id) => byId.get(id))
      .filter((item): item is BridgeContextItemView => Boolean(item))
    if (nextViews.length !== snapshot.length) return
    commitItems(nextViews, {
      undo: {
        label: t('bridge.undo.reordered'),
        revertPatch: { context: { items: prevConfig } },
      },
    })
  }

  const captureSiblingTops = () => {
    const tops = new Map<string, number>()
    for (const [id, el] of cardRefs.current.entries()) {
      tops.set(id, el.getBoundingClientRect().top)
    }
    prevTopsRef.current = tops
  }

  const moveItemByKeyboard = (itemId: string, delta: -1 | 1) => {
    const ids = itemsRef.current.map((item) => item.id)
    const idx = ids.indexOf(itemId)
    const targetIdx = idx + delta
    if (idx < 0 || targetIdx < 0 || targetIdx >= ids.length) return
    const nextIds = [...ids]
    nextIds.splice(idx, 1)
    nextIds.splice(targetIdx, 0, itemId)
    commitReorderedIds(nextIds)
  }

  const beginDrag = (e: React.PointerEvent<HTMLSpanElement>, itemId: string) => {
    if (activeDragCancelRef.current) return
    const initialIds = itemsRef.current.map((item) => item.id)
    const cancel = startHandleDragReorder({
      pointerEvent: e,
      itemId,
      initialIds,
      listEl: listRef.current,
      getRowEl: (id) => cardRefs.current.get(id),
      onPreviewOrder: (previewIds) => {
        captureSiblingTops()
        setDragState({ draggingId: itemId, previewIds })
      },
      onCommitOrder: commitReorderedIds,
      onEnd: () => {
        activeDragCancelRef.current = null
        setDragState(null)
        for (const el of cardRefs.current.values()) {
          el.style.transition = ''
          el.style.transform = ''
        }
      },
    })
    if (cancel) {
      activeDragCancelRef.current = cancel
      setDragState({ draggingId: itemId, previewIds: initialIds })
    }
  }

  return (
    <section className="agy-acp-settings-card" data-agy-card="bridge-context">
      <div className="agy-acp-settings-card-head">
        <div className="agy-acp-settings-card-title-group">
          <h3 className="agy-acp-settings-card-title">{t('bridge.context.title')}</h3>
          <span className="agy-acp-pill" data-tone="info">{t('bridge.context.isolation')}</span>
          <span className="agy-acp-pill" data-tone="muted">{t('bridge.context.appendTiming')}</span>
          {syncing && <span className="agy-acp-pill" data-tone="info" role="status">{t('bridge.syncing')}</span>}
        </div>
        <span className="agy-acp-settings-desc">
          {t('bridge.context.totalBytes', { size: formatBytes(state.totalContextBytes) })}
        </span>
      </div>

      <details className="agy-acp-disclosure" data-bridge-section="storage-paths">
        <summary>{t('bridge.context.pathsToggle')}</summary>
        <div className="agy-acp-disclosure-body">
          <div className="agy-acp-path-row">
            <span>{t('bridge.context.home')} <code>{state.dshHome}</code></span>
            <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary"
              onClick={() => copyToClipboard('home', state.dshHome)}>
              {t(copiedPath === 'home' ? 'bridge.context.copied' : 'bridge.context.copyPath')}
            </button>
          </div>
          <div className="agy-acp-path-row">
            <span>{t('bridge.context.defaultDir')} <code>{state.defaultContextDir}</code></span>
            <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary"
              onClick={() => copyToClipboard('dir', state.defaultContextDir)}>
              {t(copiedPath === 'dir' ? 'bridge.context.copied' : 'bridge.context.copyPath')}
            </button>
          </div>
        </div>
      </details>

      <div className="agy-acp-bridge-add-row">
        <input
          type="text"
          className="agy-acp-settings-input"
          style={{ flex: 1, minWidth: 220 }}
          placeholder={t('bridge.context.file.placeholder')}
          value={filePathInput}
          onChange={(e) => { setFilePathInput(e.target.value); setInputNotice(null) }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void addMarkdownFile(filePathInput)
            } else if (e.key === 'Escape') {
              setFilePathInput('')
              setInputNotice(null)
            }
          }}
        />
        <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="primary"
          disabled={!filePathInput.trim()} onClick={() => { void addMarkdownFile(filePathInput) }}>
          {t('bridge.context.file.add')}
        </button>
        {unaddedEntries.length > MAX_QUICK_CHIPS && (
          <select className="agy-acp-settings-select" aria-label={t('bridge.context.file.select')} value=""
            onChange={(e) => { if (e.target.value) void addMarkdownFile(e.target.value) }}>
            <option value="">{t('bridge.context.file.quickPick')}</option>
            {unaddedEntries.map((entry) => <option key={entry.path} value={entry.path}>{entry.name}</option>)}
          </select>
        )}
      </div>

      {unaddedEntries.length > 0 && (
        <div className="agy-acp-quick-chips" data-bridge-section="quick-add-chips">
          <span className="agy-acp-settings-desc">{t('bridge.context.quickAddLabel')}</span>
          {unaddedEntries.slice(0, MAX_QUICK_CHIPS).map((entry) => (
            <button key={entry.path} type="button" className="agy-acp-chip-btn"
              data-quick-add-file={entry.path} onClick={() => { void addMarkdownFile(entry.path) }}>
              <span>+</span>
              <span>{entry.name}</span>
            </button>
          ))}
        </div>
      )}

      {inputNotice && (
        <div className={inputNotice === 'invalid' ? 'agy-acp-banner-error' : 'agy-acp-banner-warn'} role="alert">
          {t(inputNotice === 'invalid' ? 'bridge.context.file.invalid' : 'bridge.context.file.duplicate')}
        </div>
      )}

      <div ref={listRef} className="agy-acp-bridge-context-list">
        {displayItems.map((item) => (
          <div
            key={item.id}
            ref={(el) => {
              if (el) cardRefs.current.set(item.id, el)
              else cardRefs.current.delete(item.id)
            }}
            className="agy-acp-context-card"
            data-bridge-context-item={item.id}
            data-disabled={!item.enabled ? 'true' : undefined}
            data-highlight={highlightId === item.id ? 'true' : undefined}
            data-drag-placeholder={dragState?.draggingId === item.id ? 'true' : undefined}
          >
            <span
              role="button"
              tabIndex={0}
              className="agy-acp-drag-grip"
              data-bridge-drag-handle={item.id}
              title={t('bridge.context.drag')}
              aria-label={t('bridge.context.drag')}
              onPointerDown={(e) => beginDrag(e, item.id)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  moveItemByKeyboard(item.id, -1)
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  moveItemByKeyboard(item.id, 1)
                }
              }}
            >
              <DragGripIcon />
            </span>

            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="agy-acp-settings-label-row">
                <span className="agy-acp-settings-label">{contextItemTitle(item, t)}</span>
                <span className="agy-acp-pill" data-tone={item.kind === 'file' ? 'info' : 'muted'}>
                  {contextItemSourceLabel(item, t)}
                </span>
                {item.status === 'missing' && (
                  <span className="agy-acp-pill" data-tone="danger">{t('bridge.context.status.missing')}</span>
                )}
                {item.status === 'error' && (
                  <span className="agy-acp-pill" data-tone="danger" title={item.error}>
                    {t('bridge.context.status.error')}
                  </span>
                )}
                {item.status === 'inactive' && (
                  <span className="agy-acp-pill" data-tone="muted">{t('bridge.context.status.inactive')}</span>
                )}
              </div>
              <div className="agy-acp-settings-desc" style={{ marginTop: 2 }}>
                {item.filePath
                  ? <code>{item.filePath}</code>
                  : t('bridge.context.sectionId', { id: item.sectionId ?? item.id })}
                {' · '}
                {contextItemSizeLabel(item, t)}
              </div>
            </div>

            <div className="agy-acp-settings-control">
              {item.kind === 'file' && (
                <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary"
                  onClick={() => removeFileItem(item)}>{t('bridge.context.remove')}</button>
              )}
              <label className="agy-acp-switch">
                <input
                  type="checkbox"
                  role="switch"
                  className="agy-acp-switch-input"
                  checked={Boolean(item.enabled)}
                  aria-label={contextItemTitle(item, t)}
                  onChange={() => {
                    const next = state.contextItems.map((x) => (x.id === item.id ? { ...x, enabled: !x.enabled } : x))
                    commitItems(next)
                  }}
                />
                <span className="agy-acp-switch-track" aria-hidden="true">
                  <span className="agy-acp-switch-thumb" />
                </span>
              </label>
            </div>

            <span className="agy-acp-context-order" data-bridge-order={item.order}>
              {t('bridge.context.order', { order: item.order })}
            </span>
          </div>
        ))}
      </div>
    </section>
  )
}
