/**
 * Tree mode of the right-sidebar Tasks view, aligned with
 * `DSH-better-sidebar/src/client/TasksTree.tsx`:
 * - 32px row rhythm, hairline thread for nested children, 2px left accent bar on root
 * - Per-group fold row for settled leaf agents (clicking expands that group)
 * - Shared bottom-right control cluster so switching back to Graph is always reachable
 *
 * @module client/features/workbench/AgentTreeView
 */

import { useMemo, useState } from 'react'
import type { AgyWorkbenchSnapshot } from '../../../shared/workbench-contracts.js'
import {
  buildAgentNodes,
  formatMessageTemplate,
  statusLabelKey,
  type WorkbenchAgentNode,
} from './api.js'
import {
  resolveCardBarText,
  TasksControlCluster,
  type TasksViewMode,
} from './TasksGraphView.js'

export type WorkbenchTranslate = (key: string) => string

export interface AgentTreeViewProps {
  readonly snapshot: AgyWorkbenchSnapshot
  readonly folded?: boolean
  readonly onToggleFold?: () => void
  readonly onSwitchMode?: (mode: TasksViewMode) => void
  readonly onSelectNode: (node: WorkbenchAgentNode) => void
  readonly t: WorkbenchTranslate
}

export function AgentTreeView({
  snapshot,
  folded = true,
  onToggleFold,
  onSwitchMode,
  onSelectNode,
  t,
}: AgentTreeViewProps) {
  const [groupExpanded, setGroupExpanded] = useState(false)
  const children = useMemo(() => buildAgentNodes(snapshot), [snapshot])
  const hasRunning = children.some((n) => n.statusTone === 'running')

  const coordinatorNode = useMemo<WorkbenchAgentNode>(
    () => ({
      key: 'coordinator',
      kind: 'coordinator',
      name: snapshot.swarmTitle?.trim() || t('workbench.coordinator'),
      title: snapshot.swarmTitle?.trim() || t('workbench.coordinator'),
      role: snapshot.mode === 'swarm' ? 'coordinator' : null,
      model: null,
      statusTone: hasRunning ? 'running' : 'done',
      statusRaw: hasRunning ? 'running' : 'done',
      conversationId: snapshot.coordinatorConversationId ?? snapshot.acpSessionId,
      stepCount: children.length,
      lastActivity: null,
      error: null,
      artifacts: [],
      wakeMode: null,
      waitSince: null,
      lastReadSeq: null,
      updatedAt: snapshot.updatedAt,
    }),
    [snapshot, children.length, hasRunning, t],
  )

  const settledLeaves = useMemo(
    () => children.filter((n) => n.statusTone === 'done' || n.statusTone === 'stopped'),
    [children],
  )
  const shouldFoldSettled = folded && !groupExpanded && settledLeaves.length >= 2
  const visibleChildren = shouldFoldSettled
    ? children.filter((n) => n.statusTone !== 'done' && n.statusTone !== 'stopped')
    : children

  return (
    <div className="agy-tt-wrap">
      <div className="agy-tt-scroll" role="tree" aria-label={t('workbench.tabTree')}>
        {/* Root coordinator row (2px left accent bar) */}
        <button
          type="button"
          role="treeitem"
          aria-level={1}
          data-tasks-row="true"
          data-current="true"
          className="agy-tt-row agy-tt-row-root"
          onClick={() => onSelectNode(coordinatorNode)}
          title={coordinatorNode.title}
        >
          <span className="agy-wb-dot" data-tone={coordinatorNode.statusTone} aria-hidden="true" />
          <span className="agy-tt-row-main">
            <span className="agy-tt-row-title">{coordinatorNode.title}</span>
            <span className="agy-tt-row-meta">
              {snapshot.mode === 'swarm' ? 'Swarm' : 'Main'} · {children.length} agents
            </span>
          </span>
          <span className="agy-tt-row-chevron" aria-hidden="true">›</span>
        </button>

        {/* Nested children on a hairline thread */}
        {children.length > 0 && (
          <div className="agy-tt-children">
            {visibleChildren.map((node) => (
              <button
                key={node.key}
                type="button"
                role="treeitem"
                aria-level={2}
                data-tasks-row="true"
                data-settled={node.statusTone === 'done' || node.statusTone === 'stopped' ? 'true' : undefined}
                className="agy-tt-row"
                onClick={() => onSelectNode(node)}
                title={node.title}
              >
                <span className="agy-wb-dot" data-tone={node.statusTone} aria-hidden="true" />
                <span className="agy-tt-row-main">
                  <span className="agy-tt-row-title">{node.title}</span>
                  <span className="agy-tt-row-meta">
                    {node.role ? `${node.role} · ` : ''}
                    {resolveCardBarText(node, t)}
                    {node.stepCount > 0
                      ? ` · ${formatMessageTemplate(t('workbench.stepsCount'), { count: node.stepCount })}`
                      : ''}
                  </span>
                </span>
                <span className="agy-tt-row-chevron" aria-hidden="true">›</span>
              </button>
            ))}

            {shouldFoldSettled && (
              <button
                type="button"
                role="treeitem"
                aria-level={2}
                data-tasks-row="true"
                className="agy-tt-row agy-tt-row-fold"
                onClick={() => setGroupExpanded(true)}
                title={settledLeaves.map((n) => n.title).join(', ')}
              >
                <span className="agy-wb-dot" data-tone="done" aria-hidden="true" />
                <span className="agy-tt-row-main">
                  <span className="agy-tt-row-title">
                    +{settledLeaves.length} {t(statusLabelKey('done'))}
                  </span>
                  <span className="agy-tt-row-meta">
                    {settledLeaves.map((n) => n.name).slice(0, 3).join(', ')}
                  </span>
                </span>
                <span className="agy-tt-row-chevron" aria-hidden="true">▾</span>
              </button>
            )}
          </div>
        )}
      </div>

      {onSwitchMode && onToggleFold && (
        <TasksControlCluster
          mode="tree"
          folded={folded && !groupExpanded}
          hasFoldable={settledLeaves.length >= 2}
          onSwitchMode={onSwitchMode}
          onToggleFold={() => {
            setGroupExpanded(false)
            onToggleFold()
          }}
        />
      )}
    </div>
  )
}
