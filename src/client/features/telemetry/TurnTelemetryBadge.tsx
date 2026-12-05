import { useEffect, useId, useRef, useState } from 'react'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AgyTurnTelemetry } from '../../../shared/contracts.js'
import type { AgyTranslate } from '../../messages.js'
import {
  formatCacheHitPercent,
  formatCompactTokens,
  formatExactTokens,
  formatTokensPerSecond,
} from './format.js'
import { computePopoverCoordinates, DatabaseIcon, type PopoverCoordinates } from './TelemetryDockPills.js'

export function TurnTelemetryBadge({
  turnUsage,
  useDocumentPortal,
  t,
}: {
  turnUsage: AgyTurnTelemetry
  useDocumentPortal?: GlobalStandardProps['useDocumentPortal']
  t: AgyTranslate
}) {
  const Portal = useDocumentPortal?.()
  const rootRef = useRef<HTMLSpanElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const dialogId = useId()
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState<PopoverCoordinates>({ left: 12, bottom: 56 })

  useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const onPointerDown = (event: Event) => {
      const target = event.target as Node | null
      if (target && (rootRef.current?.contains(target) || panelRef.current?.contains(target))) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const billed = Math.max(0, turnUsage.inputTokens) + Math.max(0, turnUsage.cachedReadTokens) + Math.max(0, turnUsage.cachedWriteTokens)
  const total = billed > 0 || turnUsage.outputTokens > 0 ? billed + turnUsage.outputTokens : turnUsage.totalTokens
  if (total <= 0) return null

  const cacheHit = formatCacheHitPercent(turnUsage.cachedReadTokens, billed, 1)
  const totalCompact = t('telemetry.tokenCount', { count: formatCompactTokens(total) })
  const exactTotal = t('telemetry.tokenCount', { count: formatExactTokens(total) })
  const speed = formatTokensPerSecond(turnUsage.decodeOutputTokens, turnUsage.decodeMs)
  const triggerLabel = cacheHit !== null
    ? `${t('telemetry.turnConsumed', { total: totalCompact })} · ${cacheHit}%`
    : t('telemetry.turnConsumed', { total: totalCompact })

  return (
    <span ref={rootRef} className="agy-acp-turn-telemetry">
      <button
        ref={triggerRef}
        type="button"
        className="agy-acp-turn-telemetry-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        onClick={() => {
          if (triggerRef.current) setCoords(computePopoverCoordinates(triggerRef.current))
          setOpen(prev => !prev)
        }}
      >
        <DatabaseIcon />
        <span>{triggerLabel}</span>
      </button>
      {open && Portal && (
        <Portal>
          <div
            ref={panelRef}
            id={dialogId}
            className="agy-acp-telemetry-popover"
            role="dialog"
            aria-label={t('telemetry.turnUsageTitle')}
            style={{ left: `${coords.left}px`, bottom: `${coords.bottom}px` }}
          >
            <div className="agy-acp-telemetry-dialog-title">
              <span className="agy-acp-telemetry-dialog-heading">
                <DatabaseIcon />
                <span>{t('telemetry.turnUsageTitle')}</span>
              </span>
              <span className="agy-acp-telemetry-dialog-value">{exactTotal}</span>
            </div>
            <div className="agy-acp-telemetry-dialog-rule" aria-hidden="true" />
            <dl className="agy-acp-telemetry-dialog-grid" data-agy-turn-telemetry="">
              {turnUsage.modelId && (
                <>
                  <dt>{t('telemetry.model')}</dt>
                  <dd>{turnUsage.modelId}</dd>
                </>
              )}
              {cacheHit !== null && (
                <>
                  <dt>{t('telemetry.cacheHit')}</dt>
                  <dd>{`${cacheHit}%`}</dd>
                </>
              )}
              <dt>{t('telemetry.uncachedInput')}</dt>
              <dd>{t('telemetry.tokenCount', { count: formatExactTokens(turnUsage.inputTokens) })}</dd>
              {turnUsage.cachedReadTokens > 0 && (
                <>
                  <dt>{t('telemetry.cacheRead')}</dt>
                  <dd>{t('telemetry.tokenCount', { count: formatExactTokens(turnUsage.cachedReadTokens) })}</dd>
                </>
              )}
              {turnUsage.cachedWriteTokens > 0 && (
                <>
                  <dt>{t('telemetry.cacheWrite')}</dt>
                  <dd>{t('telemetry.tokenCount', { count: formatExactTokens(turnUsage.cachedWriteTokens) })}</dd>
                </>
              )}
              <dt>{t('telemetry.output')}</dt>
              <dd>{t('telemetry.tokenCount', { count: formatExactTokens(turnUsage.outputTokens) })}</dd>
              {turnUsage.thoughtTokens > 0 && (
                <>
                  <dt>{t('telemetry.thought')}</dt>
                  <dd>{t('telemetry.tokenCount', { count: formatExactTokens(turnUsage.thoughtTokens) })}</dd>
                </>
              )}
              {speed !== null && (
                <>
                  <dt>{t('telemetry.speed')}</dt>
                  <dd>{t('telemetry.tpsValue', { tps: speed })}</dd>
                </>
              )}
            </dl>
          </div>
        </Portal>
      )}
    </span>
  )
}
