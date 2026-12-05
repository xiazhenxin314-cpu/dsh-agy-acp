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

const LIVE_POLL_INTERVAL_MS = 1_500
const HOVER_CLOSE_DELAY_MS = 120
const CONTEXT_RING_RADIUS = 5.5
const CONTEXT_RING_CIRCUMFERENCE = 2 * Math.PI * CONTEXT_RING_RADIUS

interface LiveTelemetryEntry {
  snapshot: AgyTelemetryProjectionView | undefined
  subscribers: Set<() => void>
  inFlight: Promise<void> | undefined
  timer: ReturnType<typeof setInterval> | undefined
  activeRunners: number
  abort: AbortController | undefined
}

const liveCache = new Map<string, LiveTelemetryEntry>()

function getOrCreateEntry(sessionId: string): LiveTelemetryEntry {
  let entry = liveCache.get(sessionId)
  if (!entry) {
    entry = {
      snapshot: undefined,
      subscribers: new Set(),
      inFlight: undefined,
      timer: undefined,
      activeRunners: 0,
      abort: undefined,
    }
    liveCache.set(sessionId, entry)
  }
  return entry
}

async function fetchLiveTelemetry(sessionId: string): Promise<void> {
  const entry = liveCache.get(sessionId)
  if (!entry || entry.subscribers.size === 0) return
  if (entry.inFlight) return entry.inFlight
  if (typeof fetch !== 'function') return

  const controller = new AbortController()
  entry.abort = controller
  const task = (async () => {
    try {
      const response = await fetch(`${API_PREFIX}/telemetry?sessionId=${encodeURIComponent(sessionId)}`, {
        signal: controller.signal,
        credentials: 'same-origin',
      })
      if (!response.ok) return
      const payload = await response.json() as AgyTelemetryProjectionView | { telemetry?: AgyTelemetryProjectionView }
      const candidate = payload && typeof payload === 'object' && 'telemetry' in payload
        ? payload.telemetry
        : payload as AgyTelemetryProjectionView
      if (!candidate || typeof candidate !== 'object' || typeof candidate.totalTokens !== 'number' || controller.signal.aborted) return
      entry.snapshot = candidate
      for (const listener of entry.subscribers) listener()
    } catch {
      // Ignore transient network errors during live polling; projection remains authoritative.
    } finally {
      if (entry.abort === controller) entry.abort = undefined
      entry.inFlight = undefined
    }
  })()
  entry.inFlight = task
  return task
}

export function useAgyTelemetry(
  sessionId: SessionId | string | undefined,
  projected: AgyTelemetryProjectionView | undefined,
  running: boolean,
  enabled: boolean,
): AgyTelemetryProjectionView | undefined {
  const key = enabled && sessionId ? String(sessionId) : ''
  const live = useSyncExternalStore(
    (listener) => {
      if (!key) return () => {}
      const entry = getOrCreateEntry(key)
      entry.subscribers.add(listener)
      return () => {
        entry.subscribers.delete(listener)
        if (entry.subscribers.size === 0) {
          if (entry.timer !== undefined) {
            clearInterval(entry.timer)
            entry.timer = undefined
          }
          entry.abort?.abort()
          liveCache.delete(key)
        }
      }
    },
    () => (key ? liveCache.get(key)?.snapshot : undefined),
  )

  const prevRunning = useRef(running)
  const needsInitialFetch = projected === undefined

  useEffect(() => {
    if (!key) return
    const entry = getOrCreateEntry(key)
    if (needsInitialFetch || running) {
      void fetchLiveTelemetry(key)
    }
    if (running) {
      entry.activeRunners += 1
      if (entry.timer === undefined) {
        entry.timer = setInterval(() => {
          void fetchLiveTelemetry(key)
        }, LIVE_POLL_INTERVAL_MS)
      }
    }
    return () => {
      if (running) {
        entry.activeRunners = Math.max(0, entry.activeRunners - 1)
        if (entry.activeRunners === 0 && entry.timer !== undefined) {
          clearInterval(entry.timer)
          entry.timer = undefined
        }
      }
    }
  }, [key, running, needsInitialFetch])

  useEffect(() => {
    if (!key) return
    if (prevRunning.current && !running) {
      void fetchLiveTelemetry(key)
    }
    prevRunning.current = running
  }, [key, running])

  return pickTelemetry(projected, live)
}

export function GaugeIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.8 11.5A6 6 0 1 1 13.2 11.5" />
      <path d="M8 8.5L10.9 5.6" />
      <circle cx="8" cy="8.8" r="1" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function DatabaseIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <ellipse cx="8" cy="3.8" rx="4.8" ry="1.8" />
      <path d="M3.2 3.8v4.2c0 1 2.15 1.8 4.8 1.8s4.8-.8 4.8-1.8V3.8" />
      <path d="M3.2 8v4.2c0 1 2.15 1.8 4.8 1.8s4.8-.8 4.8-1.8V8" />
    </svg>
  )
}

export interface PopoverCoordinates {
  readonly left: number
  readonly bottom: number
}

export function computePopoverCoordinates(trigger: HTMLElement): PopoverCoordinates {
  const rect = trigger.getBoundingClientRect()
  const doc = trigger.ownerDocument?.documentElement
  const clientWidth = doc?.clientWidth || 1024
  const clientHeight = doc?.clientHeight || 768
  const left = Math.max(12, Math.min(rect.left, clientWidth - 300))
  const bottom = Math.max(12, clientHeight - rect.top + 8)
  return { left, bottom }
}

export function PopoverPill({
  stat,
  icon,
  label,
  ariaLabel,
  title,
  titleValue,
  className,
  dataPressure,
  useDocumentPortal,
  children,
}: {
  stat: string
  icon: ReactNode
  label: ReactNode
  ariaLabel: string
  title: string
  titleValue?: string
  className?: string
  dataPressure?: 'ok' | 'warn' | 'high'
  useDocumentPortal?: GlobalStandardProps['useDocumentPortal']
  children: ReactNode
}) {
  const Portal = useDocumentPortal?.()
  const rootRef = useRef<HTMLSpanElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const dialogId = useId()
  const [pinned, setPinned] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [coords, setCoords] = useState<PopoverCoordinates>({ left: 12, bottom: 56 })

  const open = pinned || hovered

  const updateCoords = () => {
    if (triggerRef.current) setCoords(computePopoverCoordinates(triggerRef.current))
  }

  const clearHoverTimer = () => {
    if (closeTimer.current !== undefined) {
      clearTimeout(closeTimer.current)
      closeTimer.current = undefined
    }
  }

  const openHover = () => {
    clearHoverTimer()
    updateCoords()
    setHovered(true)
  }

  const scheduleHoverClose = () => {
    clearHoverTimer()
    closeTimer.current = setTimeout(() => {
      setHovered(false)
      closeTimer.current = undefined
    }, HOVER_CLOSE_DELAY_MS)
  }

  useEffect(() => () => clearHoverTimer(), [])

  useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const onPointerDown = (event: Event) => {
      const target = event.target as Node | null
      if (target && (rootRef.current?.contains(target) || panelRef.current?.contains(target))) return
      setPinned(false)
      setHovered(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPinned(false)
        setHovered(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const popoverBody = (
    <div
      ref={panelRef}
      id={dialogId}
      className="agy-acp-telemetry-popover"
      role="dialog"
      aria-label={title}
      style={{ left: `${coords.left}px`, bottom: `${coords.bottom}px` }}
      onMouseEnter={openHover}
      onMouseLeave={scheduleHoverClose}
    >
      <div className="agy-acp-telemetry-dialog-title">
        <span className="agy-acp-telemetry-dialog-heading">
          {icon}
          <span>{title}</span>
        </span>
        {titleValue !== undefined && <span className="agy-acp-telemetry-dialog-value">{titleValue}</span>}
      </div>
      <div className="agy-acp-telemetry-dialog-rule" aria-hidden="true" />
      {children}
    </div>
  )

  return (
    <span
      ref={rootRef}
      className="agy-acp-dock-anchor"
      data-composer-stat={stat}
      onMouseEnter={openHover}
      onMouseLeave={scheduleHoverClose}
    >
      <button
        ref={triggerRef}
        type="button"
        className={className ? `agy-acp-dock-pill ${className}` : 'agy-acp-dock-pill'}
        data-pressure={dataPressure}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        aria-label={ariaLabel}
        onClick={() => {
          updateCoords()
          setPinned(prev => !prev)
        }}
      >
        {icon}
        <span className="agy-acp-dock-label">{label}</span>
      </button>
      {open && Portal && <Portal>{popoverBody}</Portal>}
    </span>
  )
}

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
