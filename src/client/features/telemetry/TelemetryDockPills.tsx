/**
 * Antigravity live context occupancy ring (`conversation.composer.dock`).
 *
 * @module client/features/telemetry/TelemetryDockPills
 */
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AgyTelemetryProjectionView } from '../../../shared/telemetry-contracts.js'
import type { AgyTranslate } from '../../messages.js'
import { computeContextOccupancy, formatCompactTokens, formatExactTokens } from './format.js'
import { PopoverPill } from './TelemetryPopover.js'

const CONTEXT_RING_RADIUS = 5.5
const CONTEXT_RING_CIRCUMFERENCE = 2 * Math.PI * CONTEXT_RING_RADIUS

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
