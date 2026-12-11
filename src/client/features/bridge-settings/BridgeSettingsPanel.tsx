/**
 * Settings sub-tab panel ("拼多多" / "Tools & Context") owned by `./bridge`.
 *
 * Implements optimistic updates with a confirmed-base + pending-patch fold queue
 * so concurrent mutations never flicker or roll back to stale failed snapshots,
 * paired with a non-blocking Undo banner and a 160ms-delayed skeleton loader.
 *
 * @module client/features/bridge-settings/BridgeSettingsPanel
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BridgeStateResponse, UpdateBridgeConfigRequest } from '../../../shared/bridge-contracts.js'
import type { AgyTranslate } from '../../messages.js'
import { fetchBridgeState, updateBridgeConfig } from './bridge-api.js'
import { ContextSection } from './ContextSection.js'
import { applyOptimisticBridgePatch } from './optimistic.js'
import { ToolsSection } from './ToolsSection.js'

const SKELETON_DELAY_MS = 160
const UNDO_TTL_MS = 10_000

export interface BridgeUndoDescriptor {
  readonly label: string
  readonly revertPatch: UpdateBridgeConfigRequest
}

export interface BridgeUpdateOptions {
  readonly undo?: BridgeUndoDescriptor
}

export type BridgeUpdateFn = (
  patch: UpdateBridgeConfigRequest,
  options?: BridgeUpdateOptions,
) => Promise<boolean>

interface SaveErrorState {
  readonly message: string
  readonly retryPatch: UpdateBridgeConfigRequest
  readonly retryOptions?: BridgeUpdateOptions
}

interface PendingMutation {
  readonly id: number
  readonly patch: UpdateBridgeConfigRequest
}

/** Rounded white square with faceted red heart glyph for the "拼多多" tab. */
export function BridgeGlyph({ size = 15 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3.5" fill="#FFFFFF" stroke="#F0B4B1" strokeWidth="0.9" />
      <path d="M8 12.8L3.4 9.15V5.9L5.55 4.1L8 5.65L10.45 4.1L12.6 5.9V9.15L8 12.8Z" fill="#E02E24" />
      <path d="M8 5.65V12.8M3.4 7.55H12.6M5.55 4.1L8 9.2L10.45 4.1" stroke="#FFFFFF" strokeWidth="0.55" strokeLinejoin="round" />
      <polygon points="8,6.55 9.2,7.75 8,8.95 6.8,7.75" fill="#FFFFFF" />
    </svg>
  )
}

export function BridgeSettingsPanel({
  onBridgeUpdated,
  t,
}: {
  readonly onBridgeUpdated?: () => void
  readonly t: AgyTranslate
}) {
  const [state, setState] = useState<BridgeStateResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [showSkeleton, setShowSkeleton] = useState(false)
  const [pendingCount, setPendingCount] = useState(0)
  const [saveError, setSaveError] = useState<SaveErrorState | null>(null)
  const [undoState, setUndoState] = useState<BridgeUndoDescriptor | null>(null)

  const lastConfirmedRef = useRef<BridgeStateResponse | null>(null)
  const pendingQueueRef = useRef<PendingMutation[]>([])
  const mutationSeqRef = useRef(0)
  const queueRef = useRef<Promise<unknown>>(Promise.resolve())
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const projectOptimisticState = useCallback((): BridgeStateResponse | null => {
    const base = lastConfirmedRef.current
    if (!base) return null
    let projected = base
    for (const entry of pendingQueueRef.current) {
      projected = applyOptimisticBridgePatch(projected, entry.patch)
    }
    return projected
  }, [])

  const clearUndoTimer = useCallback(() => {
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current)
      undoTimerRef.current = null
    }
  }, [])

  const scheduleUndo = useCallback((descriptor: BridgeUndoDescriptor | null) => {
    clearUndoTimer()
    setUndoState(descriptor)
    if (descriptor) {
      undoTimerRef.current = setTimeout(() => {
        setUndoState(null)
        undoTimerRef.current = null
      }, UNDO_TTL_MS)
    }
  }, [clearUndoTimer])

  useEffect(() => clearUndoTimer, [clearUndoTimer])

  useEffect(() => {
    if (!loading || state) {
      setShowSkeleton(false)
      return
    }
    const timer = setTimeout(() => setShowSkeleton(true), SKELETON_DELAY_MS)
    return () => clearTimeout(timer)
  }, [loading, state])

  const refresh = useCallback(async () => {
    setLoading(true)
    setSaveError(null)
    const next = await fetchBridgeState()
    lastConfirmedRef.current = next
    setState(projectOptimisticState() ?? next)
    setLoading(false)
  }, [projectOptimisticState])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const handleUpdate = useCallback<BridgeUpdateFn>((patch, options) => {
    const mutationId = ++mutationSeqRef.current
    pendingQueueRef.current = [...pendingQueueRef.current, { id: mutationId, patch }]
    const projected = projectOptimisticState()
    if (projected) setState(projected)
    setSaveError(null)
    scheduleUndo(options?.undo ?? null)
    setPendingCount((n) => n + 1)

    const task = queueRef.current
      .catch(() => {})
      .then(async (): Promise<boolean> => {
        try {
          const next = await updateBridgeConfig(patch)
          pendingQueueRef.current = pendingQueueRef.current.filter((m) => m.id !== mutationId)
          lastConfirmedRef.current = next
          setState(projectOptimisticState() ?? next)
          onBridgeUpdated?.()
          return true
        } catch (err) {
          pendingQueueRef.current = pendingQueueRef.current.filter((m) => m.id !== mutationId)
          const rolledBack = projectOptimisticState()
          if (rolledBack) setState(rolledBack)
          if (options?.undo) scheduleUndo(null)
          setSaveError({
            message: err instanceof Error ? err.message : String(err),
            retryPatch: patch,
            retryOptions: options,
          })
          return false
        } finally {
          setPendingCount((n) => Math.max(0, n - 1))
        }
      })

    queueRef.current = task
    return task
  }, [onBridgeUpdated, projectOptimisticState, scheduleUndo])

  const handleUndo = useCallback(() => {
    if (!undoState) return
    const { revertPatch } = undoState
    scheduleUndo(null)
    void handleUpdate(revertPatch)
  }, [handleUpdate, scheduleUndo, undoState])

  const syncing = pendingCount > 0

  if (loading && !state) {
    return (
      <div className="agy-acp-bridge-stack" data-agy-card="bridge-loading" aria-busy="true" aria-label={t('bridge.loading')}>
        {showSkeleton ? (
          <>
            <section className="agy-acp-settings-card agy-acp-skeleton-card">
              <div className="agy-acp-skeleton-line" style={{ width: '34%', height: 15 }} />
              <div className="agy-acp-skeleton-line" style={{ width: '88%' }} />
              <div className="agy-acp-skeleton-line" style={{ width: '72%' }} />
            </section>
            <section className="agy-acp-settings-card agy-acp-skeleton-card">
              <div className="agy-acp-skeleton-line" style={{ width: '28%', height: 15 }} />
              <div className="agy-acp-skeleton-line" style={{ width: '92%' }} />
              <div className="agy-acp-skeleton-line" style={{ width: '64%' }} />
            </section>
          </>
        ) : (
          <div style={{ minHeight: 320 }} />
        )}
      </div>
    )
  }

  if (!state) {
    return (
      <section className="agy-acp-settings-card" data-agy-card="bridge-unavailable">
        <div className="agy-acp-settings-card-head">
          <span className="agy-acp-settings-desc">{t('bridge.unavailable')}</span>
          <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary" onClick={() => void refresh()}>
            {t('bridge.retry')}
          </button>
        </div>
      </section>
    )
  }

  return (
    <div className="agy-acp-bridge-stack">
      {saveError && (
        <div className="agy-acp-banner-error" role="alert" data-agy-error-banner="true">
          <span>{t('bridge.saveFailed', { error: saveError.message })}</span>
          <div className="agy-acp-banner-actions">
            <button
              type="button"
              className="agy-acp-btn agy-acp-btn-sm"
              data-variant="secondary"
              onClick={() => void handleUpdate(saveError.retryPatch, saveError.retryOptions)}
            >
              {t('bridge.retry')}
            </button>
            <button
              type="button"
              className="agy-acp-btn agy-acp-btn-sm"
              data-variant="secondary"
              onClick={() => setSaveError(null)}
            >
              {t('bridge.dismiss')}
            </button>
          </div>
        </div>
      )}
      {undoState && (
        <div className="agy-acp-banner-undo" role="status" data-agy-undo-banner="true">
          <span>{undoState.label}</span>
          <div className="agy-acp-banner-actions">
            <button
              type="button"
              className="agy-acp-btn agy-acp-btn-sm"
              data-variant="primary"
              onClick={handleUndo}
            >
              {t('bridge.undo')}
            </button>
            <button
              type="button"
              className="agy-acp-btn agy-acp-btn-sm"
              data-variant="secondary"
              onClick={() => scheduleUndo(null)}
            >
              {t('bridge.dismiss')}
            </button>
          </div>
        </div>
      )}
      <ToolsSection state={state} syncing={syncing} onUpdate={handleUpdate} t={t} />
      <ContextSection state={state} syncing={syncing} onUpdate={handleUpdate} t={t} />
    </div>
  )
}
