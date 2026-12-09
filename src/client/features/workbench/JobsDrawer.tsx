/**
 * Bottom background-tasks & artifacts drawer aligned with
 * `DSH-better-sidebar/src/client/JobsDrawer.tsx` and Antigravity Desktop Overview Panel:
 * - Auto-collapses when agent count >= 8 (manual toggle always wins afterwards)
 * - Live/running items stay visible; finished items fold behind "See all"
 * - Clicking a row opens a compact output/artifact preview popover with Escape close
 *
 * @module client/features/workbench/JobsDrawer
 */

import { useEffect, useMemo, useState } from 'react'
import type { AgyArtifactRef, AgyWorkbenchSnapshot } from '../../../shared/workbench-contracts.js'
import {
  buildAgentNodes,
  buildWorkbenchArtifactUrl,
  formatMessageTemplate,
  isImageArtifact,
  type WorkbenchAgentNode,
  type WorkbenchStatusTone,
} from './api.js'
import type { WorkbenchTranslate } from './AgentTreeView.js'

export interface JobsDrawerProps {
  readonly sessionId: string
  readonly snapshot: AgyWorkbenchSnapshot
  readonly agentCount: number
  readonly onSelectNode: (node: WorkbenchAgentNode) => void
  readonly t: WorkbenchTranslate
}

interface DrawerItem {
  readonly id: string
  readonly kind: 'task' | 'artifact'
  readonly label: string
  readonly owner: string
  readonly running: boolean
  readonly statusTone: WorkbenchStatusTone
  readonly detail?: string
  readonly node?: WorkbenchAgentNode
  readonly artifact?: AgyArtifactRef
  readonly artifactUrl?: string | null
}

const AUTO_COLLAPSE_THRESHOLD = 8
const MAX_PREVIEW_FINISHED = 4

export function JobsDrawer({
  sessionId,
  snapshot,
  agentCount,
  onSelectNode,
  t,
}: JobsDrawerProps) {
  const [manualOpen, setManualOpen] = useState<boolean | null>(null)
  const [showAllFinished, setShowAllFinished] = useState(false)
  const [selectedArtifact, setSelectedArtifact] = useState<DrawerItem | null>(null)

  const items = useMemo<DrawerItem[]>(() => {
    const out: DrawerItem[] = []
    const nodes = buildAgentNodes(snapshot)

    for (const node of nodes) {
      if (node.statusTone === 'running' || node.statusTone === 'waiting') {
        out.push({
          id: `task:${node.key}`,
          kind: 'task',
          label: node.lastActivity || node.title,
          owner: node.name,
          running: true,
          statusTone: node.statusTone,
          node,
        })
      }
      for (const art of node.artifacts) {
        out.push({
          id: `art:${node.key}:${art.path || art.name || art.uri}`,
          kind: 'artifact',
          label: art.name || art.path || 'Artifact',
          owner: node.name,
          running: false,
          statusTone: 'done',
          detail: art.path || art.uri || undefined,
          artifact: art,
          artifactUrl: buildWorkbenchArtifactUrl(sessionId, node.conversationId, art),
        })
      }
    }
    return out
  }, [snapshot])

  useEffect(() => {
    if (!selectedArtifact) return undefined
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedArtifact(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedArtifact])

  if (items.length === 0) return null

  const runningItems = items.filter((i) => i.running)
  const finishedItems = items.filter((i) => !i.running)
  const drawerTitle = t('workbench.jobsDrawerTitle')
  const isOpen = manualOpen !== null ? manualOpen : agentCount < AUTO_COLLAPSE_THRESHOLD
  const visibleFinished = showAllFinished
    ? finishedItems
    : finishedItems.slice(0, MAX_PREVIEW_FINISHED)

  return (
    <div className="agy-jobs-drawer" data-open={isOpen ? 'true' : 'false'}>
      <button
        type="button"
        className="agy-jobs-header"
        onClick={() => setManualOpen(!isOpen)}
        aria-expanded={isOpen}
      >
        <span className="agy-jobs-title">
          {drawerTitle === 'workbench.jobsDrawerTitle' ? 'Background Tasks & Outputs' : drawerTitle}
        </span>
        <span className="agy-jobs-counts">
          {runningItems.length > 0 && (
            <span className="agy-jobs-live-pill">
              {formatMessageTemplate(t('workbench.jobsLive'), { count: runningItems.length })}
            </span>
          )}
          <span className="agy-jobs-total">{items.length}</span>
          <span className="agy-jobs-chevron" aria-hidden="true">{isOpen ? '▾' : '▴'}</span>
        </span>
      </button>

      {isOpen && (
        <div className="agy-jobs-list">
          {runningItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className="agy-jobs-row"
              onClick={() => item.node && onSelectNode(item.node)}
            >
              <span className="agy-wb-dot" data-tone={item.statusTone} aria-hidden="true" />
              <span className="agy-jobs-row-label">{item.label}</span>
              <span className="agy-jobs-row-owner">{item.owner}</span>
            </button>
          ))}

          {visibleFinished.map((item) => (
            <button
              key={item.id}
              type="button"
              className="agy-jobs-row agy-jobs-row-settled"
              onClick={() => {
                if (item.kind === 'artifact') {
                  setSelectedArtifact((prev) => (prev?.id === item.id ? null : item))
                } else if (item.node) {
                  onSelectNode(item.node)
                }
              }}
            >
              <span className="agy-wb-dot" data-tone={item.statusTone} aria-hidden="true" />
              <span className="agy-jobs-row-label">{item.label}</span>
              <span className="agy-jobs-row-owner">{item.owner}</span>
            </button>
          ))}

          {finishedItems.length > MAX_PREVIEW_FINISHED && (
            <button
              type="button"
              className="agy-jobs-see-all"
              onClick={() => setShowAllFinished((v) => !v)}
            >
              {showAllFinished
                ? t('workbench.jobsShowLess')
                : formatMessageTemplate(t('workbench.jobsSeeAll'), { count: finishedItems.length })}
            </button>
          )}
        </div>
      )}

      {selectedArtifact && selectedArtifact.artifact && (
        <div className="agy-jobs-popover" role="dialog" aria-label={selectedArtifact.label}>
          <div className="agy-jobs-popover-head">
            <span className="agy-jobs-popover-title">{selectedArtifact.label}</span>
            <button
              type="button"
              className="agy-tg-ctrl-btn"
              onClick={() => setSelectedArtifact(null)}
              aria-label={t('workbench.closeLightbox')}
            >
              ✕
            </button>
          </div>
          {selectedArtifact.artifactUrl && isImageArtifact(selectedArtifact.artifact) ? (
            <img
              src={selectedArtifact.artifactUrl}
              alt={selectedArtifact.label}
              className="agy-jobs-popover-img"
            />
          ) : (
            <div className="agy-jobs-popover-body">
              <code>{selectedArtifact.detail || selectedArtifact.label}</code>
              {selectedArtifact.artifactUrl && (
                <a
                  href={selectedArtifact.artifactUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="agy-jobs-popover-link"
                >
                  {t('workbench.jobsOpenArtifact')}
                </a>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
