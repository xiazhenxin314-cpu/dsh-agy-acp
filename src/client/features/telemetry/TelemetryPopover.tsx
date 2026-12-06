/**
 * Live telemetry polling hook, icon glyphs, and hover-popover pill container.
 *
 * @module client/features/telemetry/TelemetryPopover
 */
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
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
  /** Components whose session is currently running; distinct from the subscriber count. */
  pollOwners: number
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
      pollOwners: 0,
      abort: undefined,
    }
    liveCache.set(sessionId, entry)
  }
  return entry
}

function stopPolling(entry: LiveTelemetryEntry): void {
  if (entry.timer !== undefined) {
    clearInterval(entry.timer)
    entry.timer = undefined
  }
  entry.abort?.abort()
  entry.abort = undefined
}

/**
 * Drop a cache entry only once nothing observes it any more (the final
 * unmount of a session, not a render-time re-subscription).
 */
function releaseEntry(key: string): void {
  const entry = liveCache.get(key)
  if (!entry) return
  if (entry.subscribers.size > 0 || entry.pollOwners > 0) return
  stopPolling(entry)
  liveCache.delete(key)
}

async function fetchLiveTelemetry(sessionId: string): Promise<void> {
  const entry = liveCache.get(sessionId)
  if (!entry || (entry.subscribers.size === 0 && entry.pollOwners === 0)) return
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

  // Keyed, stable callbacks: React re-subscribes only when the session
  // changes, not on every render. An inline pair used to tear the cache entry
  // (and its polling) down on each render.
  const subscribe = useCallback((listener: () => void) => {
    if (!key) return () => {}
    const entry = getOrCreateEntry(key)
    entry.subscribers.add(listener)
    return () => {
      entry.subscribers.delete(listener)
      releaseEntry(key)
    }
  }, [key])

  const getSnapshot = useCallback(
    () => (key ? liveCache.get(key)?.snapshot : undefined),
    [key],
  )

  const live = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  // Initial read for this mount (also covers sessions whose projection has
  // not published a telemetry view yet).
  useEffect(() => {
    if (!key) return undefined
    void fetchLiveTelemetry(key)
    return () => releaseEntry(key)
  }, [key])

  // Polling lifetime is owned by the running flag, refcounted so several dock
  // consumers share one interval and a render storm cannot stop it.
  useEffect(() => {
    if (!key || !running) return undefined
    const entry = getOrCreateEntry(key)
    entry.pollOwners += 1
    if (entry.timer === undefined) {
      entry.timer = setInterval(() => { void fetchLiveTelemetry(key) }, LIVE_POLL_INTERVAL_MS)
    }
    return () => {
      entry.pollOwners = Math.max(0, entry.pollOwners - 1)
      if (entry.pollOwners === 0) stopPolling(entry)
      releaseEntry(key)
    }
  }, [key, running])

  // One final read when the turn settles so the terminal snapshot is exact.
  const prevRunning = useRef(running)
  useEffect(() => {
    if (!key) return
    if (prevRunning.current && !running) void fetchLiveTelemetry(key)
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
