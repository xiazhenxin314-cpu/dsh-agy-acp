/**
 * Top-right Session panel `子智能体` section for Antigravity sessions.
 *
 * Renders the host-recorded AGY subagents with the native Session-panel row
 * shape (status dot, 13px label, tabular duration, trailing chevron) and the
 * native fold rule: five rows, then a fold control once it holds back two or
 * more. Copy comes from the plugin dictionary, so the section follows the
 * active locale instead of hard-coded Chinese.
 *
 * The section is capability-gated on the host projection, not on the live
 * engine store: a Session whose `agyAcpRuntime` projection is absent or names
 * another family has nothing to show and renders nothing (the panel then hides
 * the title with it).
 *
 * @module client/features/session-panel/AgySubagentsSection
 */
import { useEffect, useMemo, useState } from 'react'
import type { InjectFace } from '@deepseek-ai/dsh-client-ui-slots/client'
import { AGY_PROVIDER_ID } from '../../../shared/constants.js'
import type { AgySubagentItem } from '../../../shared/workbench-contracts.js'
import { formatDurationMs } from '../duration.js'
import { useWorkbenchFeed } from '../workbench/feed.js'
import type { AgySubagentsInjected, SessionSectionActionsProps, SessionSectionProps } from './contract.js'

/** Rows the section shows before its fold control holds the rest back. */
const FOLD_LIMIT = 5

function isRunning(item: AgySubagentItem): boolean {
  return item.status === 'pending' || item.status === 'in_progress'
}

/** Running first, then the most recently started; ties keep the catalog order. */
function sectionOrder(items: readonly AgySubagentItem[]): readonly AgySubagentItem[] {
  return [...items].sort((left, right) =>
    Number(isRunning(right)) - Number(isRunning(left))
    || (right.startedAt ?? 0) - (left.startedAt ?? 0))
}

function labelOf(item: AgySubagentItem): string {
  return item.title || item.agentName || item.id
}

function durationOf(item: AgySubagentItem, now: number, t: SessionSectionProps['t']): string | null {
  if (typeof item.startedAt !== 'number' || !Number.isFinite(item.startedAt)) return null
  const end = typeof item.completedAt === 'number' && Number.isFinite(item.completedAt)
    ? item.completedAt
    : now
  return formatDurationMs(Math.max(0, end - item.startedAt), t)
}

/** Small trailing chevron matching the panel's row affordance. */
function Chevron() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M6 3.5 10.5 8 6 12.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/**
 * Render the Session's recorded AGY subagents.
 * @param props - Session hooks, panel owner values, the adapter's workbench action, and copy.
 * @returns the section body, or null with nothing to show.
 */
export function AgySubagentsSection({
  sessionId, dismissOverlay, useProjection, useSession, useCanOpenWorkbench, openWorkbench, t,
}: SessionSectionProps & InjectFace<AgySubagentsInjected>) {
  const runtime = useProjection('agyAcpRuntime')
  const isAgy = runtime?.family === AGY_PROVIDER_ID
  const sessionRunning = useSession(session => session?.running === true)
  const canOpen = useCanOpenWorkbench()
  const { snapshot } = useWorkbenchFeed(sessionId, view => sessionRunning || view?.subagents.some(isRunning) === true, isAgy)
  const [expanded, setExpanded] = useState(false)
  const ordered = useMemo(() => sectionOrder(snapshot?.subagents ?? []), [snapshot?.subagents])
  const ticking = ordered.some(isRunning)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [ticking])
  if (!isAgy || ordered.length === 0) return null

  const foldable = ordered.length > FOLD_LIMIT + 1
  const visible = foldable && !expanded ? ordered.slice(0, FOLD_LIMIT) : ordered
  const foldLabel = expanded
    ? t('panel.subagents.less')
    : t('panel.subagents.more', { count: ordered.length - FOLD_LIMIT })

  return (
    <div className="agy-subagents" data-agy-subagents-section="">
      {visible.map((item) => {
        const label = labelOf(item)
        const duration = durationOf(item, now, t)
        const body = <>
            <span className="agy-subagents-dot" data-state={item.status} aria-hidden="true" />
            <span className="agy-subagents-label">{label}</span>
            {duration === null ? null : <span className="agy-subagents-duration">{duration}</span>}
        </>
        return !canOpen ? <div key={item.id} className="agy-subagents-row" title={label}>{body}</div> : (
          <button key={item.id} type="button" className="agy-subagents-row" title={label}
            aria-label={t('panel.subagents.open') + ' ' + label}
            onClick={() => { if (openWorkbench(sessionId)) dismissOverlay() }}>
            {body}<span className="agy-subagents-chevron" aria-hidden="true"><Chevron /></span>
          </button>
        )
      })}
      {foldable ? (
        <button
          type="button"
          className="agy-subagents-fold"
          aria-label={t('panel.subagents.foldName', { label: foldLabel })}
          onClick={() => { setExpanded(value => !value) }}
        >
          {foldLabel}
        </button>
      ) : null}
    </div>
  )
}

/**
 * Render the direct subagents' progress beside the section title.
 * @param props - Session hooks and copy.
 * @returns the progress phrase, or null without subagents.
 */
export function AgySubagentsSectionActions({ sessionId, useProjection, t }: SessionSectionActionsProps) {
  const runtime = useProjection('agyAcpRuntime')
  const isAgy = runtime?.family === AGY_PROVIDER_ID
  const { snapshot } = useWorkbenchFeed(sessionId, false, isAgy)
  const items = snapshot?.subagents ?? []
  if (!isAgy || items.length === 0) return null
  const running = items.filter(isRunning).length
  const completed = items.filter(item => item.status === 'completed').length
  const failed = items.length - running - completed
  const counts = [
    running > 0 ? t('panel.subagents.active', { count: running }) : null,
    completed > 0 ? t('panel.subagents.completed', { count: completed }) : null,
    failed > 0 ? t('panel.subagents.failed', { count: failed }) : null,
  ]
  const label = counts.filter(Boolean).join(' · ')
  return <span className="agy-subagents-progress">{label}</span>
}
