import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { GeminiAuroraIcon } from '../brand-marks/BrandIcons.js'
import type { EngineSnapshot, EngineStore } from '../engine-toggle/store.js'
import { AgentTreeView, type WorkbenchTranslate } from './AgentTreeView.js'
import {
  buildAgentNodes,
  formatMessageTemplate,
  getWorkbenchCounts,
  type WorkbenchAgentNode,
} from './api.js'
import { useWorkbenchFeed } from './feed.js'
import { JobsDrawer } from './JobsDrawer.js'
import { SwarmBoardView, SwarmMembersView } from './SwarmBoardView.js'
import { TasksGraphView, type TasksViewMode } from './TasksGraphView.js'
import { TranscriptDrawer } from './TranscriptDrawer.js'

export type WorkbenchTabId = 'topology' | 'board' | 'members'

export interface WorkbenchPanelProps {
  readonly sessionId: string | undefined
  readonly visible: boolean
  readonly engine: EngineStore
  readonly bindRefresh?: (refresh: () => void) => () => void
  readonly t: WorkbenchTranslate
}

export function isSwarmPluginEnabled(snap: EngineSnapshot): boolean {
  const extended = snap as EngineSnapshot & { readonly swarmPluginEnabled?: boolean }
  if (typeof extended.swarmPluginEnabled === 'boolean') return extended.swarmPluginEnabled
  return Boolean(snap.status?.submodules?.swarmPluginEnabled)
}

export function WorkbenchPanel({
  sessionId,
  visible,
  engine,
  bindRefresh,
  t,
}: WorkbenchPanelProps) {
  const engineSnap = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const swarmEnabled = isSwarmPluginEnabled(engineSnap)
  const statusLoaded = engineSnap.status !== undefined || Boolean(engineSnap.statusFailed)

  const [activeTab, setActiveTab] = useState<WorkbenchTabId>('topology')
  const [viewMode, setViewMode] = useState<TasksViewMode>('graph')
  const [folded, setFolded] = useState(true)
  const [selectedNode, setSelectedNode] = useState<WorkbenchAgentNode | null>(null)
  // One snapshot owner shared with the header launcher (single poll per session).
  const { snapshot, loading, error, refresh } = useWorkbenchFeed(
    sessionId,
    visible && swarmEnabled && Boolean(sessionId),
    swarmEnabled && Boolean(sessionId),
  )

  useEffect(() => {
    setSelectedNode(null)
    setActiveTab('topology')
  }, [sessionId])

  useEffect(() => {
    if (!bindRefresh) return undefined
    return bindRefresh(() => { refresh() })
  }, [bindRefresh, refresh])

  const counts = useMemo(() => getWorkbenchCounts(snapshot), [snapshot])
  const latestSelectedNode = useMemo(() => {
    if (!selectedNode) return null
    if (!snapshot) return selectedNode
    if (selectedNode.kind === 'coordinator') {
      const convId = snapshot.coordinatorConversationId ?? snapshot.acpSessionId
      return {
        ...selectedNode,
        conversationId: convId,
        statusTone: counts.running > 0 ? 'running' : 'done',
      } satisfies WorkbenchAgentNode
    }
    const found = buildAgentNodes(snapshot).find((n) => n.key === selectedNode.key)
    return found ?? selectedNode
  }, [selectedNode, snapshot, counts.running])

  if (!statusLoaded) {
    return (
      <div className="agy-wb-root">
        <div className="agy-wb-empty">
          <p className="agy-wb-empty-desc">{t('workbench.loading')}</p>
        </div>
      </div>
    )
  }

  if (!swarmEnabled) {
    return (
      <div className="agy-wb-root">
        <div className="agy-wb-empty">
          <div className="agy-wb-empty-icon">
            <GeminiAuroraIcon size={20} />
          </div>
          <p className="agy-wb-empty-desc">{t('workbench.disabled')}</p>
        </div>
      </div>
    )
  }

  if (!sessionId) {
    return (
      <div className="agy-wb-root">
        <div className="agy-wb-empty">
          <div className="agy-wb-empty-icon">
            <GeminiAuroraIcon size={20} />
          </div>
          <p className="agy-wb-empty-desc">{t('workbench.noSession')}</p>
        </div>
      </div>
    )
  }

  if (latestSelectedNode) {
    return (
      <div className="agy-wb-root">
        <TranscriptDrawer
          sessionId={sessionId}
          node={latestSelectedNode}
          visible={visible}
          onBack={() => setSelectedNode(null)}
          t={t}
        />
      </div>
    )
  }

  const hasSwarmActivity = Boolean(
    snapshot
    && (snapshot.mode === 'swarm' || snapshot.board.length > 0 || snapshot.members.length > 0),
  )

  const isCompletelyIdle =
    snapshot !== undefined
    && snapshot.mode === 'idle'
    && counts.total === 0
    && snapshot.board.length === 0
    && snapshot.plan === null

  return (
    <div className="agy-wb-root">
      <div className="agy-wb-header">
        <div className="agy-wb-header-title">
          <GeminiAuroraIcon size={15} />
          <span className="agy-wb-header-name">
            {snapshot?.swarmTitle?.trim() || t('workbench.tabTitle')}
          </span>
        </div>
        <div className="agy-wb-header-meta">
          {counts.total > 0 && (
            <span
              className="agy-wb-count-chip"
              data-active={counts.active > 0 ? 'true' : undefined}
            >
              {counts.active > 0
                ? formatMessageTemplate(t('workbench.activeSummary'), { active: counts.active })
                : formatMessageTemplate(t('workbench.totalSummary'), { total: counts.total })}
            </span>
          )}
          <button
            type="button"
            className="agy-wb-icon-btn"
            onClick={() => refresh()}
            disabled={loading}
            title={t('workbench.refresh')}
            aria-label={t('workbench.refresh')}
          >
            ↻
          </button>
        </div>
      </div>

      {/* Zero-noise Swarm strip: hidden on ordinary sessions, revealed when Swarm is active */}
      {hasSwarmActivity && (
        <div className="agy-wb-tabs" role="tablist" aria-label={t('workbench.tabTitle')}>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'topology'}
            className="agy-wb-tab-btn"
            onClick={() => setActiveTab('topology')}
          >
            <span>{viewMode === 'graph' ? 'Graph' : t('workbench.tabTree')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'board'}
            className="agy-wb-tab-btn"
            onClick={() => setActiveTab('board')}
          >
            <span>{t('workbench.tabBoard')}</span>
            {snapshot && snapshot.board.length > 0 && (
              <span className="agy-wb-tab-count">{snapshot.board.length}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'members'}
            className="agy-wb-tab-btn"
            onClick={() => setActiveTab('members')}
          >
            <span>{t('workbench.tabMembers')}</span>
            {snapshot && snapshot.members.length > 0 && (
              <span className="agy-wb-tab-count">{snapshot.members.length}</span>
            )}
          </button>
        </div>
      )}

      {error && (
        <div className="agy-wb-error-banner" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="agy-wb-retry-btn"
            onClick={() => refresh()}
          >
            {t('workbench.refresh')}
          </button>
        </div>
      )}

      <div className="agy-wb-body">
        {!snapshot ? (
          <div className="agy-wb-empty">
            <p className="agy-wb-empty-desc">{t('workbench.loading')}</p>
          </div>
        ) : isCompletelyIdle ? (
          <div className="agy-wb-empty">
            <div className="agy-wb-empty-icon">
              <GeminiAuroraIcon size={20} />
            </div>
            <p className="agy-wb-empty-title">{t('workbench.idleTitle')}</p>
            <p className="agy-wb-empty-desc">{t('workbench.idleDesc')}</p>
          </div>
        ) : activeTab === 'board' && hasSwarmActivity ? (
          <SwarmBoardView snapshot={snapshot} onSelectNode={setSelectedNode} t={t} />
        ) : activeTab === 'members' && hasSwarmActivity ? (
          <SwarmMembersView snapshot={snapshot} selectedNodeKey={null} onSelectNode={setSelectedNode} t={t} />
        ) : viewMode === 'graph' ? (
          <TasksGraphView
            snapshot={snapshot}
            folded={folded}
            onToggleFold={() => setFolded((f) => !f)}
            onSwitchMode={setViewMode}
            onSelectNode={setSelectedNode}
            t={t}
          />
        ) : (
          <AgentTreeView
            snapshot={snapshot}
            folded={folded}
            onToggleFold={() => setFolded((f) => !f)}
            onSwitchMode={setViewMode}
            onSelectNode={setSelectedNode}
            t={t}
          />
        )}
      </div>

      {snapshot && !isCompletelyIdle && (
        <JobsDrawer
          sessionId={sessionId}
          snapshot={snapshot}
          agentCount={counts.total}
          onSelectNode={setSelectedNode}
          t={t}
        />
      )}
    </div>
  )
}
