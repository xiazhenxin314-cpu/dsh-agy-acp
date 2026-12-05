import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { AgyWorkbenchSnapshot } from '../../../shared/contracts.js'
import { GeminiAuroraIcon } from '../brand-marks/BrandIcons.js'
import type { EngineSnapshot, EngineStore } from '../engine-toggle/store.js'
import { AgentTreeView, type WorkbenchTranslate } from './AgentTreeView.js'
import {
  buildAgentNodes,
  fetchWorkbenchSnapshot,
  formatMessageTemplate,
  getWorkbenchCounts,
  workbenchSnapshotsEqual,
  type WorkbenchAgentNode,
} from './api.js'
import { SwarmBoardView, SwarmMembersView } from './SwarmBoardView.js'
import { TranscriptDrawer } from './TranscriptDrawer.js'

export type WorkbenchTabId = 'tree' | 'board' | 'members'

export interface WorkbenchPanelProps {
  readonly sessionId: string | undefined
  readonly visible: boolean
  readonly engine: EngineStore
  readonly bindRefresh?: (refresh: () => void) => () => void
  readonly t: WorkbenchTranslate
}

const POLL_INTERVAL_MS = 3000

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

  const [activeTab, setActiveTab] = useState<WorkbenchTabId>('tree')
  const [snapshot, setSnapshot] = useState<AgyWorkbenchSnapshot | undefined>(undefined)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedNode, setSelectedNode] = useState<WorkbenchAgentNode | null>(null)
  const publishedRef = useRef<AgyWorkbenchSnapshot | undefined>(undefined)

  useEffect(() => {
    publishedRef.current = undefined
    setSnapshot(undefined)
    setError(null)
    setSelectedNode(null)
  }, [sessionId])

  const loadSnapshot = useCallback(
    async (signal?: AbortSignal) => {
      if (!sessionId || !swarmEnabled) return
      setLoading(publishedRef.current === undefined)
      try {
        const next = await fetchWorkbenchSnapshot(sessionId, signal)
        if (signal?.aborted) return
        setError(null)
        if (!workbenchSnapshotsEqual(publishedRef.current, next)) {
          publishedRef.current = next
          setSnapshot(next)
        }
      } catch (err) {
        if (signal?.aborted) return
        setError(err instanceof Error ? err.message : t('workbench.errorLoad'))
      } finally {
        if (!signal?.aborted) {
          setLoading(false)
        }
      }
    },
    [sessionId, swarmEnabled, t],
  )

  useEffect(() => {
    if (!bindRefresh) return undefined
    return bindRefresh(() => {
      void loadSnapshot()
    })
  }, [bindRefresh, loadSnapshot])

  useEffect(() => {
    if (!visible || !swarmEnabled || !sessionId) return undefined
    let aborted = false
    let activeController: AbortController | null = null

    const tick = async () => {
      if (aborted) return
      activeController?.abort()
      const controller = new AbortController()
      activeController = controller
      await loadSnapshot(controller.signal)
    }

    void tick()
    const timer = window.setInterval(() => {
      void tick()
    }, POLL_INTERVAL_MS)

    return () => {
      aborted = true
      window.clearInterval(timer)
      activeController?.abort()
    }
  }, [loadSnapshot, sessionId, swarmEnabled, visible])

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
          node={latestSelectedNode}
          visible={visible}
          onBack={() => setSelectedNode(null)}
          t={t}
        />
      </div>
    )
  }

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
          <GeminiAuroraIcon size={16} />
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
            onClick={() => void loadSnapshot()}
            disabled={loading}
            title={t('workbench.refresh')}
            aria-label={t('workbench.refresh')}
          >
            ↻
          </button>
        </div>
      </div>

      <div className="agy-wb-tabs" role="tablist" aria-label={t('workbench.tabTitle')}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'tree'}
          className="agy-wb-tab-btn"
          onClick={() => setActiveTab('tree')}
        >
          <span>{t('workbench.tabTree')}</span>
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
          {counts.total > 0 && (
            <span className="agy-wb-tab-count">{counts.total}</span>
          )}
        </button>
      </div>

      <div className="agy-wb-scroll">
        {error && (
          <div className="agy-wb-banner" role="alert">
            <span>{t('workbench.errorLoad')}</span>
            <button
              type="button"
              className="agy-wb-text-btn"
              onClick={() => void loadSnapshot()}
            >
              {t('workbench.retry')}
            </button>
          </div>
        )}

        {loading && !snapshot ? (
          <div className="agy-wb-empty">
            <p className="agy-wb-empty-desc">{t('workbench.loading')}</p>
          </div>
        ) : !snapshot || (isCompletelyIdle && activeTab === 'tree') ? (
          <div className="agy-wb-empty">
            <div className="agy-wb-empty-icon">
              <GeminiAuroraIcon size={20} />
            </div>
            <h3 className="agy-wb-empty-title">{t('workbench.emptyTitle')}</h3>
            <p className="agy-wb-empty-desc">{t('workbench.emptyDesc')}</p>
          </div>
        ) : activeTab === 'tree' ? (
          <AgentTreeView
            snapshot={snapshot}
            selectedNodeKey={null}
            onSelectNode={setSelectedNode}
            onOpenBoard={() => setActiveTab('board')}
            t={t}
          />
        ) : activeTab === 'board' ? (
          <SwarmBoardView
            snapshot={snapshot}
            onSelectNode={setSelectedNode}
            t={t}
          />
        ) : (
          <SwarmMembersView
            snapshot={snapshot}
            selectedNodeKey={null}
            onSelectNode={setSelectedNode}
            t={t}
          />
        )}
      </div>
    </div>
  )
}
