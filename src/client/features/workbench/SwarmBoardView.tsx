import { Fragment, useMemo, type ReactNode } from 'react'
import type { AgySwarmBoardMessage, AgyWorkbenchSnapshot } from '../../../shared/workbench-contracts.js'
import {
  buildAgentNodes,
  formatMessageTemplate,
  formatShortTime,
  isImageArtifact,
  normalizeStatusTone,
  statusLabelKey,
  type WorkbenchAgentNode,
} from './api.js'
import type { WorkbenchTranslate } from './AgentTreeView.js'

export interface SwarmBoardViewProps {
  readonly snapshot: AgyWorkbenchSnapshot
  readonly onSelectNode: (node: WorkbenchAgentNode) => void
  readonly t: WorkbenchTranslate
}

function renderMessageWithMentions(text: string): ReactNode {
  const parts = text.split(/(@[a-zA-Z0-9_-]+)/g)
  if (parts.length <= 1) return text
  return parts.map((part, idx) => (
    part.startsWith('@') && part.length > 1 ? (
      <span className="agy-wb-mention" key={idx}>
        {part}
      </span>
    ) : (
      <Fragment key={idx}>{part}</Fragment>
    )
  ))
}

function BoardMessageCard({
  message,
  onClickAuthor,
}: {
  message: AgySwarmBoardMessage
  onClickAuthor?: () => void
}) {
  return (
    <div className="agy-wb-board-msg">
      <div className="agy-wb-board-head">
        <span className="agy-wb-seq-pill">#{message.seq}</span>
        {onClickAuthor ? (
          <button
            type="button"
            className="agy-wb-author"
            style={{ background: 'transparent', border: 0, padding: 0, cursor: 'pointer' }}
            onClick={onClickAuthor}
          >
            @{message.agent}
          </button>
        ) : (
          <span className="agy-wb-author">@{message.agent}</span>
        )}
        {message.mentions?.map((m) => (
          <span className="agy-wb-mention" key={m}>
            {m.startsWith('@') ? m : `@${m}`}
          </span>
        ))}
        <span className="agy-wb-time">{formatShortTime(message.time)}</span>
      </div>
      <div className="agy-wb-board-body">{renderMessageWithMentions(message.text)}</div>
    </div>
  )
}

export function SwarmBoardView({ snapshot, onSelectNode, t }: SwarmBoardViewProps) {
  const nodes = useMemo(() => buildAgentNodes(snapshot), [snapshot])
  const nodeByName = useMemo(() => {
    const map = new Map<string, WorkbenchAgentNode>()
    for (const n of nodes) {
      map.set(n.name.toLowerCase(), n)
    }
    return map
  }, [nodes])

  const plan = snapshot.plan
  const tasksDone = useMemo(
    () =>
      plan?.tasks.filter((task) => {
        const s = task.status.toLowerCase()
        return s === 'done' || s === 'completed'
      }).length ?? 0,
    [plan],
  )
  const taskTotal = plan?.tasks.length ?? 0
  const taskPct = taskTotal > 0 ? Math.round((tasksDone / taskTotal) * 100) : 0

  return (
    <>
      {plan && (
        <div className="agy-wb-section-card">
          <div className="agy-wb-section-head">
            <span className="agy-wb-section-title">{t('workbench.planGoal')}</span>
            {taskTotal > 0 && (
              <span className="agy-wb-count-chip">
                {formatMessageTemplate(t('workbench.tasksProgress'), {
                  done: tasksDone,
                  total: taskTotal,
                })}
              </span>
            )}
          </div>
          {plan.goal && <p className="agy-wb-goal-text">{plan.goal}</p>}
          {taskTotal > 0 && (
            <div className="agy-wb-progress-bar" aria-hidden="true">
              <div className="agy-wb-progress-fill" style={{ width: `${taskPct}%` }} />
            </div>
          )}

          {plan.tasks.length > 0 && (
            <div className="agy-wb-task-list">
              <span className="agy-wb-section-title">{t('workbench.planTasks')}</span>
              {plan.tasks.map((task) => {
                const tone = normalizeStatusTone(task.status)
                return (
                  <div className="agy-wb-task-row" key={task.id}>
                    <div style={{ minWidth: 0, flex: '1 1 auto' }}>
                      <div className="agy-wb-task-title">{task.title}</div>
                      <div className="agy-wb-task-sub">
                        {task.owner
                          ? formatMessageTemplate(t('workbench.ownerLabel'), { owner: task.owner })
                          : ''}
                        {task.owner && task.dependsOn && task.dependsOn.length > 0 ? ' · ' : ''}
                        {task.dependsOn && task.dependsOn.length > 0
                          ? formatMessageTemplate(t('workbench.dependsOn'), {
                              deps: task.dependsOn.join(', '),
                            })
                          : ''}
                      </div>
                    </div>
                    <span className="agy-wb-pill" data-tone={tone}>
                      <span className="agy-wb-dot" aria-hidden="true" />
                      <span>{t(statusLabelKey(tone))}</span>
                    </span>
                  </div>
                )
              })}
            </div>
          )}

          {plan.threads && plan.threads.length > 0 && (
            <div className="agy-wb-task-list">
              <span className="agy-wb-section-title">{t('workbench.planThreads')}</span>
              {plan.threads.map((thread) => (
                <div className="agy-wb-task-row" key={thread.id}>
                  <div className="agy-wb-task-title">{thread.title}</div>
                  {thread.participants && thread.participants.length > 0 && (
                    <span className="agy-wb-count-chip">{thread.participants.join(', ')}</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="agy-wb-section-head">
        <span className="agy-wb-section-title">{t('workbench.boardFeed')}</span>
        <span className="agy-wb-count-chip">{snapshot.board.length}</span>
      </div>

      {snapshot.board.length === 0 ? (
        <div className="agy-wb-empty">
          <p className="agy-wb-empty-desc">{t('workbench.boardEmpty')}</p>
        </div>
      ) : (
        <div className="agy-wb-board-list">
          {snapshot.board.map((msg) => {
            const matchedNode = nodeByName.get(msg.agent.toLowerCase())
            return (
              <BoardMessageCard
                key={`${msg.seq}:${msg.agent}`}
                message={msg}
                onClickAuthor={matchedNode ? () => onSelectNode(matchedNode) : undefined}
              />
            )
          })}
        </div>
      )}
    </>
  )
}

export interface SwarmMembersViewProps {
  readonly snapshot: AgyWorkbenchSnapshot
  readonly selectedNodeKey: string | null
  readonly onSelectNode: (node: WorkbenchAgentNode) => void
  readonly t: WorkbenchTranslate
}

export function SwarmMembersView({
  snapshot,
  selectedNodeKey,
  onSelectNode,
  t,
}: SwarmMembersViewProps) {
  const nodes = useMemo(() => buildAgentNodes(snapshot), [snapshot])

  if (nodes.length === 0) {
    return (
      <div className="agy-wb-empty">
        <p className="agy-wb-empty-desc">{t('workbench.membersEmpty')}</p>
      </div>
    )
  }

  return (
    <div className="agy-wb-board-list">
      {nodes.map((node) => {
        const imageCount = node.artifacts.filter(isImageArtifact).length
        return (
          <button
            type="button"
            key={node.key}
            className="agy-wb-node-card"
            data-selected={selectedNodeKey === node.key ? 'true' : undefined}
            onClick={() => onSelectNode(node)}
          >
            <div className="agy-wb-card-top">
              <div className="agy-wb-card-title-wrap">
                <span className="agy-wb-card-name">{node.name}</span>
                <span className="agy-wb-tag">
                  {node.kind === 'swarm-worker'
                    ? t('workbench.workerBadge')
                    : t('workbench.subagentBadge')}
                </span>
              </div>
              <span className="agy-wb-pill" data-tone={node.statusTone}>
                <span className="agy-wb-dot" aria-hidden="true" />
                <span>{t(statusLabelKey(node.statusTone))}</span>
              </span>
            </div>

            <div className="agy-wb-card-meta">
              {node.role && <span className="agy-wb-tag">{node.role}</span>}
              {node.model && <span className="agy-wb-tag">{node.model}</span>}
              {node.wakeMode && <span className="agy-wb-tag">{node.wakeMode}</span>}
              {node.lastReadSeq !== null && (
                <span className="agy-wb-count-chip">
                  {formatMessageTemplate(t('workbench.readSeq'), { seq: node.lastReadSeq })}
                </span>
              )}
              {node.stepCount > 0 && (
                <span className="agy-wb-count-chip">
                  {formatMessageTemplate(t('workbench.stepsCount'), { count: node.stepCount })}
                </span>
              )}
              {imageCount > 0 && (
                <span className="agy-wb-tag agy-wb-tag-img">
                  {formatMessageTemplate(t('workbench.imagesCount'), { count: imageCount })}
                </span>
              )}
            </div>

            {node.error ? (
              <div className="agy-wb-card-error">{node.error}</div>
            ) : node.lastActivity ? (
              <div className="agy-wb-card-activity">{node.lastActivity}</div>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}
