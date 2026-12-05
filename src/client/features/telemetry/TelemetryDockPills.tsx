/**
 * Antigravity telemetry dock pills (Activity, Usage, and Context Ring).
 *
 * @module client/features/telemetry/TelemetryDockPills
 */
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { API_PREFIX } from '../../../shared/constants.js'
import type { AgyTelemetryProjectionView } from '../../../shared/contracts.js'
import type { AgyTranslate } from '../../messages.js'
import {
  billedInputTokens,
  computeContextOccupancy,
  formatCacheHitPercent,
  formatCompactTokens,
  formatDuration,
  formatExactTokens,
  formatTokensPerSecond,
  pickTelemetry,
} from './format.js'
import {
  DatabaseIcon,
  GaugeIcon,
  PopoverPill,
  computePopoverCoordinates,
  useAgyTelemetry,
  type PopoverCoordinates,
} from './TelemetryPopover.js'

export { DatabaseIcon, GaugeIcon, PopoverPill, computePopoverCoordinates, useAgyTelemetry, type PopoverCoordinates }

const CONTEXT_RING_RADIUS = 5.5
const CONTEXT_RING_CIRCUMFERENCE = 2 * Math.PI * CONTEXT_RING_RADIUS

function PlainReadingPill({ stat, icon, label, ariaLabel }: {
  stat: string; icon: ReactNode; label: ReactNode; ariaLabel: string
}) {
  return (
    <span className="agy-acp-dock-anchor" data-composer-stat={stat}>
      <span className="agy-acp-dock-pill" title={ariaLabel} aria-label={ariaLabel}>
        {icon}
        <span className="agy-acp-dock-label">{label}</span>
      </span>
    </span>
  )
}

function ReadingPair({ primary, secondary }: { primary: string; secondary: string | null }) {
  if (secondary === null) return <>{primary}</>
  return (
    <>
      {primary}
      <span className="agy-acp-dock-sep" aria-hidden="true">·</span>
      {secondary}
    </>
  )
}

export function AgyActivityPill({
  telemetry,
  compact,
  useDocumentPortal,
  t,
}: {
  telemetry: AgyTelemetryProjectionView | undefined
  compact: boolean
  useDocumentPortal?: GlobalStandardProps['useDocumentPortal']
  t: AgyTranslate
}) {
  if (!telemetry || telemetry.steps === 0) return null
  const speed = formatTokensPerSecond(telemetry.decodeOutputTokens, telemetry.decodeMs)
  const speedLabel = speed ? t('telemetry.tpsValue', { tps: speed }) : null
  const icon = <GaugeIcon />

  if (compact) {
    if (!speedLabel) return null
    return <PlainReadingPill stat="activity" icon={icon} label={speedLabel} ariaLabel={speedLabel} />
  }

  const counts = t('telemetry.counts', { turns: telemetry.turns, steps: telemetry.steps })
  const ariaLabel = speedLabel ? `${counts} · ${speedLabel}` : counts
  const hasDetails = telemetry.llmMs > 0 || telemetry.ttftSteps > 0 || speedLabel !== null

  if (!hasDetails) {
    return (
      <PlainReadingPill
        stat="activity"
        icon={icon}
        label={<ReadingPair primary={counts} secondary={null} />}
        ariaLabel={ariaLabel}
      />
    )
  }

  return (
    <PopoverPill
      stat="activity"
      icon={icon}
      label={<ReadingPair primary={counts} secondary={speedLabel} />}
      ariaLabel={ariaLabel}
      title={t('telemetry.statsTitle')}
      titleValue={counts}
      useDocumentPortal={useDocumentPortal}
    >
      <dl className="agy-acp-telemetry-dialog-grid" data-agy-telemetry-stats="">
        {telemetry.llmMs > 0 && (
          <>
            <dt>{t('telemetry.llmTime')}</dt>
            <dd>{formatDuration(telemetry.llmMs, t)}</dd>
          </>
        )}
        {telemetry.ttftSteps > 0 && (
          <>
            <dt>{t('telemetry.ttft')}</dt>
            <dd>{formatDuration(telemetry.ttftMs / telemetry.ttftSteps, t)}</dd>
          </>
        )}
        {speedLabel && (
          <>
            <dt>{t('telemetry.speed')}</dt>
            <dd>{speedLabel}</dd>
          </>
        )}
      </dl>
    </PopoverPill>
  )
}

export function AgyUsagePill({
  telemetry,
  compact,
  useDocumentPortal,
  t,
}: {
  telemetry: AgyTelemetryProjectionView | undefined
  compact: boolean
  useDocumentPortal?: GlobalStandardProps['useDocumentPortal']
  t: AgyTranslate
}) {
  if (!telemetry) return null
  const billed = billedInputTokens(telemetry)
  const total = billed > 0 || telemetry.outputTokens > 0 ? billed + telemetry.outputTokens : telemetry.totalTokens
  if (total <= 0) return null

  const cacheHit = formatCacheHitPercent(telemetry.cachedReadTokens, billed, 0)
  const cacheHitLabel = cacheHit !== null ? t('telemetry.cacheHitLabel', { percent: cacheHit }) : null
  const icon = <DatabaseIcon />

  if (compact) {
    if (!cacheHitLabel) return null
    return <PlainReadingPill stat="usage" icon={icon} label={cacheHitLabel} ariaLabel={cacheHitLabel} />
  }

  const totalLabel = t('telemetry.tokenCount', { count: formatCompactTokens(total) })
  const exactTotal = t('telemetry.tokenCount', { count: formatExactTokens(total) })
  const ariaLabel = cacheHitLabel ? `${totalLabel} · ${cacheHitLabel}` : totalLabel

  return (
    <PopoverPill
      stat="usage"
      icon={icon}
      label={<ReadingPair primary={totalLabel} secondary={cacheHitLabel} />}
      ariaLabel={ariaLabel}
      title={t('telemetry.usageTitle')}
      titleValue={exactTotal}
      useDocumentPortal={useDocumentPortal}
    >
      <dl className="agy-acp-telemetry-dialog-grid" data-agy-telemetry-usage="">
        <dt>{t('telemetry.totalTokens')}</dt>
        <dd>{exactTotal}</dd>
        {cacheHit !== null && (
          <>
            <dt>{t('telemetry.cacheHit')}</dt>
            <dd>{`${cacheHit}%`}</dd>
          </>
        )}
        <dt>{t('telemetry.uncachedInput')}</dt>
        <dd>{t('telemetry.tokenCount', { count: formatExactTokens(telemetry.inputTokens) })}</dd>
        <dt>{t('telemetry.cacheRead')}</dt>
        <dd>{t('telemetry.tokenCount', { count: formatExactTokens(telemetry.cachedReadTokens) })}</dd>
        {telemetry.cachedWriteTokens > 0 && (
          <>
            <dt>{t('telemetry.cacheWrite')}</dt>
            <dd>{t('telemetry.tokenCount', { count: formatExactTokens(telemetry.cachedWriteTokens) })}</dd>
          </>
        )}
        <dt>{t('telemetry.output')}</dt>
        <dd>{t('telemetry.tokenCount', { count: formatExactTokens(telemetry.outputTokens) })}</dd>
        {telemetry.thoughtTokens > 0 && (
          <>
            <dt>{t('telemetry.thought')}</dt>
            <dd>{t('telemetry.tokenCount', { count: formatExactTokens(telemetry.thoughtTokens) })}</dd>
          </>
        )}
      </dl>
    </PopoverPill>
  )
}

export function AgyContextRing({
  telemetry,
  useDocumentPortal,
  t,
}: {
  telemetry: AgyTelemetryProjectionView | undefined
  useDocumentPortal?: GlobalStandardProps['useDocumentPortal']
  t: AgyTranslate
}) {
  const occupancy = computeContextOccupancy(telemetry?.contextUsed ?? null, telemetry?.contextSize ?? null)
  if (!occupancy) return null

  const pressure: 'ok' | 'warn' | 'high' = occupancy.percent >= 90 ? 'high' : occupancy.percent >= 75 ? 'warn' : 'ok'
  const percentText = `${occupancy.percent}%`
  const ratioCompact = t('telemetry.contextRatio', {
    used: formatCompactTokens(occupancy.usedTokens),
    limit: formatCompactTokens(occupancy.contextWindow),
  })
  const ratioExact = `${formatExactTokens(occupancy.usedTokens)} / ${formatExactTokens(occupancy.contextWindow)}`

  const ringIcon = (
    <svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">
      <circle className="agy-acp-context-ring-track" cx="7" cy="7" r={CONTEXT_RING_RADIUS} />
      <circle
        className="agy-acp-context-ring-fill"
        cx="7"
        cy="7"
        r={CONTEXT_RING_RADIUS}
        strokeDasharray={`${(CONTEXT_RING_CIRCUMFERENCE * occupancy.percent) / 100} ${CONTEXT_RING_CIRCUMFERENCE}`}
        transform="rotate(-90 7 7)"
      />
    </svg>
  )

  return (
    <PopoverPill
      stat="context"
      icon={ringIcon}
      label={percentText}
      ariaLabel={t('telemetry.contextAria', { percent: percentText })}
      title={t('telemetry.contextTitle')}
      titleValue={percentText}
      dataPressure={pressure}
      useDocumentPortal={useDocumentPortal}
    >
      <div className="agy-acp-context-bar" aria-hidden="true">
        <div className="agy-acp-context-bar-fill" data-pressure={pressure} style={{ width: `${occupancy.percent}%` }} />
      </div>
      <dl className="agy-acp-telemetry-dialog-grid" data-agy-telemetry-context="">
        <dt>{t('telemetry.contextUsed')}</dt>
        <dd>{ratioCompact}</dd>
        <dt>{t('telemetry.contextExact')}</dt>
        <dd>{ratioExact}</dd>
      </dl>
    </PopoverPill>
  )
}
