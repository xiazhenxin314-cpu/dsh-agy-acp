import { useMemo, useState } from 'react'
import type { AgyWorkbenchSnapshot } from '../../../shared/contracts.js'
import { GeminiAuroraIcon } from '../brand-marks/BrandIcons.js'
import {
  buildAgentNodes,
  formatMessageTemplate,
  getWorkbenchCounts,
  isImageArtifact,
  statusLabelKey,
  type WorkbenchAgentNode,
} from './api.js'

export type WorkbenchTranslate = (
  key: string,
  params?: Record<string, string | number>,
) => string

export interface AgentTreeViewProps {
  readonly snapshot: AgyWorkbenchSnapshot
  readonly selectedNodeKey: string | null
  readonly onSelectNode: (node: WorkbenchAgentNode) => void
  readonly onOpenBoard: () => void
  readonly t: WorkbenchTranslate
}

const FOLD_THRESHOLD = 3

function shortId(id: string | null | undefined): string {
  if (!id) return ''
  return id.length > 10 ? id.slice(0, 8) : id
}

function StatusPill({ tone, label }: { tone: WorkbenchAgentNode['statusTone']; label: string }) {
  return (
    <span className="agy-wb-pill" data-tone={tone}>
      <span className="agy-wb-dot" aria-hidden="true" />
      <span>{label}</span>
    </span>
  )
}

export function AgentTreeView({
  snapshot,
  selectedNodeKey,
  onSelectNode,
  onOpenBoard,
  t,
}: AgentTreeViewProps) {
  const [showAllSettled, setShowAllSettled] = useState(false)
  const nodes = useMemo(() => buildAgentNodes(snapshot), [snapshot])
  const counts = useMemo(() => getWorkbenchCounts(snapshot), [snapshot])

  const { activeNodes, settledNodes } = useMemo(() => {
    const active: WorkbenchAgentNode[] = []
    const settled: WorkbenchAgentNode[] = []
    for (const node of nodes) {
      if (node.statusTone === 'running' || node.statusTone === 'waiting') {
        active.push(node)
      } else {
        settled.push(node)
      }
    }
    return { activeNodes: active, settledNodes: settled }
  }, [nodes])

  const shouldFoldSettled = settledNodes.length > FOLD_THRESHOLD && !showAllSettled
  const visibleNodes = useMemo(
    () => (shouldFoldSettled ? activeNodes : [...activeNodes, ...settledNodes]),
    [activeNodes, settledNodes, shouldFoldSettled],
  )

  const coordinatorConvId = snapshot.coordinatorConversationId ?? snapshot.acpSessionId
  const rootTitle = snapshot.swarmTitle?.trim() || t('workbench.mainAgent')
  const hasSwarm = snapshot.mode === 'swarm' || snapshot.mode === 'mixed' || snapshot.members.length > 0

  const planSummary = useMemo(() => {
    if (!snapshot.plan) return null
    const total = snapshot.plan.tasks.length
    const done = snapshot.plan.tasks.filter((task) => {
      const s = task.status.toLowerCase()
      return s === 'done' || s === 'completed'
    }).length
    const pct = total > 0 ? Math.round((done / total) * 100) : 0
    return { goal: snapshot.plan.goal, total, done, pct }
  }, [snapshot.plan])

  const openCoordinator = () => {
    if (!coordinatorConvId) return
    onSelectNode({
      key: `coordinator:${coordinatorConvId}`,
      kind: 'coordinator',
      name: rootTitle,
      title: rootTitle,
      role: hasSwarm ? t('workbench.swarmBadge') : t('workbench.mainAgent'),
      model: null,
      statusTone: counts.running > 0 ? 'running' : 'done',
      statusRaw: counts.running > 0 ? 'working' : 'completed',
      conversationId: coordinatorConvId,
      stepCount: 0,
      lastActivity: null,
      error: null,
      artifacts: [],
      wakeMode: null,
      waitSince: null,
      lastReadSeq: null,
      updatedAt: snapshot.updatedAt,
    })
  }

  return (
    <div className="agy-wb-tree">
      <button
        type="button"
        className="agy-wb-root-card"
        data-clickable={coordinatorConvId ? 'true' : 'false'}
        disabled={!coordinatorConvId}
        onClick={openCoordinator}
        title={coordinatorConvId ? t('workbench.inspectHint') : undefined}
      >
        <div className="agy-wb-card-top">
          <div className="agy-wb-card-title-wrap">
            <GeminiAuroraIcon size={15} />
            <span className="agy-wb-card-name">{rootTitle}</span>
            <span className="agy-wb-tag">
              {hasSwarm ? t('workbench.swarmBadge') : t('workbench.mainAgent')}
            </span>
          </div>
          {counts.active > 0 ? (
            <StatusPill
              tone="running"
              label={formatMessageTemplate(t('workbench.activeSummary'), { active: counts.active })}
            />
          ) : (
            <StatusPill
              tone="done"
              label={formatMessageTemplate(t('workbench.totalSummary'), { total: counts.total })}
            />
          )}
        </div>

        <div className="agy-wb-card-meta">
          {coordinatorConvId && (
            <span className="agy-wb-tag" title={coordinatorConvId}>
              #{shortId(coordinatorConvId)}
            </span>
          )}
          <span className="agy-wb-count-chip">
            {formatMessageTemplate(t('workbench.totalSummary'), { total: counts.total })}
          </span>
        </div>
      </button>

      {planSummary && (
        <div className="agy-wb-branch-list">
          <div className="agy-wb-branch-item">
            <button
              type="button"
              className="agy-wb-node-card"
              onClick={onOpenBoard}
            >
              <div className="agy-wb-card-top">
                <span className="agy-wb-section-title">{t('workbench.planPreview')}</span>
                {planSummary.total > 0 && (
                  <span className="agy-wb-count-chip">
                    {formatMessageTemplate(t('workbench.tasksProgress'), {
                      done: planSummary.done,
                      total: planSummary.total,
                    })}
                  </span>
                )}
              </div>
              {planSummary.goal && (
                <div className="agy-wb-card-activity" title={planSummary.goal}>
                  {planSummary.goal}
                </div>
              )}
              {planSummary.total > 0 && (
                <div className="agy-wb-progress-bar" aria-hidden="true">
                  <div
                    className="agy-wb-progress-fill"
                    style={{ width: `${planSummary.pct}%` }}
                  />
                </div>
              )}
            </button>
          </div>
        </div>
      )}

      {nodes.length > 0 && (
        <div className="agy-wb-branch-list" role="list">
          {visibleNodes.map((node) => {
            const imageCount = node.artifacts.filter(isImageArtifact).length
            const otherCount = node.artifacts.length - imageCount
            const isSettled =
              node.statusTone === 'done' || node.statusTone === 'stopped'
            return (
              <div className="agy-wb-branch-item" role="listitem" key={node.key}>
                <button
                  type="button"
                  className="agy-wb-node-card"
                  data-selected={selectedNodeKey === node.key ? 'true' : undefined}
                  data-settled={isSettled ? 'true' : undefined}
                  onClick={() => onSelectNode(node)}
                  title={node.lastActivity || node.title}
                >
                  <div className="agy-wb-card-top">
                    <div className="agy-wb-card-title-wrap">
                      <span className="agy-wb-card-name">{node.name}</span>
                    </div>
                    <StatusPill
                      tone={node.statusTone}
                      label={t(statusLabelKey(node.statusTone))}
                    />
                  </div>

                  <div className="agy-wb-card-meta">
                    <span className="agy-wb-tag">
                      {node.kind === 'swarm-worker'
                        ? t('workbench.workerBadge')
                        : t('workbench.subagentBadge')}
                    </span>
                    {node.role && (
                      <span className="agy-wb-tag" title={node.role}>
                        {node.role}
                      </span>
                    )}
                    {node.model && (
                      <span className="agy-wb-tag" title={node.model}>
                        {node.model}
                      </span>
                    )}
                    {node.stepCount > 0 && (
                      <span className="agy-wb-count-chip">
                        {formatMessageTemplate(t('workbench.stepsCount'), {
                          count: node.stepCount,
                        })}
                      </span>
                    )}
                    {imageCount > 0 && (
                      <span className="agy-wb-tag agy-wb-tag-img">
                        {formatMessageTemplate(t('workbench.imagesCount'), {
                          count: imageCount,
                        })}
                      </span>
                    )}
                    {otherCount > 0 && (
                      <span className="agy-wb-tag">
                        {formatMessageTemplate(t('workbench.artifactsCount'), {
                          count: otherCount,
                        })}
                      </span>
                    )}
                  </div>

                  {node.error ? (
                    <div className="agy-wb-card-error" title={node.error}>
                      {node.error}
                    </div>
                  ) : node.lastActivity ? (
                    <div className="agy-wb-card-activity" title={node.lastActivity}>
                      {node.lastActivity}
                    </div>
                  ) : null}
                </button>
              </div>
            )
          })}

          {settledNodes.length > FOLD_THRESHOLD && (
            <div className="agy-wb-branch-item">
              <button
                type="button"
                className="agy-wb-fold-btn"
                onClick={() => setShowAllSettled((prev) => !prev)}
              >
                {showAllSettled
                  ? t('workbench.collapseDoneToggle')
                  : formatMessageTemplate(t('workbench.foldDoneToggle'), {
                      count: settledNodes.length,
                    })}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
