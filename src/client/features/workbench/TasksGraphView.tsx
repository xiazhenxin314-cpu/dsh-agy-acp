/**
 * Workflow-graph canvas for the right-sidebar Tasks view, aligned with
 * `DSH-better-sidebar/src/client/TasksGraph.tsx` & `tasks-card.tsx`:
 * - Dotted-grid canvas (`16px` pitch) with background-only drag pan & wheel zoom
 * - Dual-segment node cards (identity top + 22px native activity bottom bar)
 * - Per-group fold aggregate node for settled leaf agents
 * - Bottom-right floating control cluster (Graph/Tree toggle, Fold toggle, Zoom)
 *
 * @module client/features/workbench/TasksGraphView
 */

import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react'
import type { AgyWorkbenchSnapshot } from '../../../shared/workbench-contracts.js'
import {
  buildAgentNodes,
  formatMessageTemplate,
  resolveCardBarText,
  statusLabelKey,
  type WorkbenchAgentNode,
} from './api.js'
export { resolveCardBarText }
import type { WorkbenchTranslate } from './AgentTreeView.js'

export type TasksViewMode = 'graph' | 'tree'

export interface TasksGraphViewProps {
  readonly snapshot: AgyWorkbenchSnapshot
  readonly folded: boolean
  readonly onToggleFold: () => void
  readonly onSwitchMode: (mode: TasksViewMode) => void
  readonly onSelectNode: (node: WorkbenchAgentNode) => void
  readonly t: WorkbenchTranslate
}

interface LayoutBox {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly kind: 'coordinator' | 'agent' | 'fold'
  readonly node?: WorkbenchAgentNode
  readonly foldedNodes?: readonly WorkbenchAgentNode[]
}

const CARD_W = 204
const CARD_H = 74
const FOLD_H = 54
const GAP_X = 20
const GAP_Y = 44
const PAD = 24
const MIN_SCALE = 0.45
const MAX_SCALE = 1.6


export function TasksControlCluster({
  mode,
  folded,
  hasFoldable,
  scale,
  onSwitchMode,
  onToggleFold,
  onZoomIn,
  onZoomOut,
  onFit,
}: {
  readonly mode: TasksViewMode
  readonly folded: boolean
  readonly hasFoldable: boolean
  readonly scale?: number
  readonly onSwitchMode: (next: TasksViewMode) => void
  readonly onToggleFold: () => void
  readonly onZoomIn?: () => void
  readonly onZoomOut?: () => void
  readonly onFit?: () => void
}) {
  return (
    <div className="agy-tg-controls" role="toolbar" aria-label="Tasks view controls">
      <button
        type="button"
        className="agy-tg-ctrl-btn"
        data-active={mode === 'graph' ? 'true' : undefined}
        onClick={() => onSwitchMode(mode === 'graph' ? 'tree' : 'graph')}
        title={mode === 'graph' ? 'Switch to Tree view' : 'Switch to Graph view'}
      >
        {mode === 'graph' ? 'Tree' : 'Graph'}
      </button>
      {hasFoldable && (
        <button
          type="button"
          className="agy-tg-ctrl-btn"
          data-active={folded ? 'true' : undefined}
          onClick={onToggleFold}
          title={folded ? 'Expand settled agents' : 'Fold settled agents'}
        >
          {folded ? 'Expand' : 'Fold'}
        </button>
      )}
      {mode === 'graph' && onZoomOut && onZoomIn && onFit && (
        <>
          <span className="agy-tg-ctrl-sep" aria-hidden="true" />
          <button type="button" className="agy-tg-ctrl-btn" onClick={onZoomOut} aria-label="Zoom out">
            −
          </button>
          <span className="agy-tg-ctrl-pct">{Math.round((scale ?? 1) * 100)}%</span>
          <button type="button" className="agy-tg-ctrl-btn" onClick={onZoomIn} aria-label="Zoom in">
            +
          </button>
          <button type="button" className="agy-tg-ctrl-btn" onClick={onFit} title="Reset view">
            Fit
          </button>
        </>
      )}
    </div>
  )
}

export function TasksGraphView({
  snapshot,
  folded,
  onToggleFold,
  onSwitchMode,
  onSelectNode,
  t,
}: TasksGraphViewProps) {
  const [groupExpanded, setGroupExpanded] = useState(false)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [scale, setScale] = useState(0.92)
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null)

  const allChildren = useMemo(() => buildAgentNodes(snapshot), [snapshot])
  const hasRunning = allChildren.some((n) => n.statusTone === 'running')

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
      stepCount: allChildren.length,
      lastActivity: hasRunning
        ? formatMessageTemplate(t('workbench.activeSummary'), {
            active: allChildren.filter((n) => n.statusTone === 'running' || n.statusTone === 'waiting').length,
          })
        : null,
      error: null,
      artifacts: [],
      wakeMode: null,
      waitSince: null,
      lastReadSeq: null,
      updatedAt: snapshot.updatedAt,
    }),
    [snapshot, allChildren, hasRunning, t],
  )

  const settledLeaves = useMemo(
    () => allChildren.filter((n) => n.statusTone === 'done' || n.statusTone === 'stopped'),
    [allChildren],
  )
  const shouldFoldSettled = folded && !groupExpanded && settledLeaves.length >= 2

  const layout = useMemo(() => {
    const visibleChildren = shouldFoldSettled
      ? allChildren.filter((n) => n.statusTone !== 'done' && n.statusTone !== 'stopped')
      : allChildren

    const rowCount = visibleChildren.length + (shouldFoldSettled ? 1 : 0)
    const maxCols = Math.max(1, Math.min(2, rowCount))
    const totalW = Math.max(CARD_W, maxCols * CARD_W + (maxCols - 1) * GAP_X)

    const rootBox: LayoutBox = {
      id: 'coordinator',
      x: PAD + Math.floor((totalW - CARD_W) / 2),
      y: PAD,
      w: CARD_W,
      h: CARD_H,
      kind: 'coordinator',
      node: coordinatorNode,
    }

    const childBoxes: LayoutBox[] = []
    let cursor = 0
    for (const child of visibleChildren) {
      const col = cursor % maxCols
      const row = Math.floor(cursor / maxCols)
      childBoxes.push({
        id: child.key,
        x: PAD + col * (CARD_W + GAP_X),
        y: PAD + CARD_H + GAP_Y + row * (CARD_H + 16),
        w: CARD_W,
        h: CARD_H,
        kind: 'agent',
        node: child,
      })
      cursor += 1
    }

    if (shouldFoldSettled) {
      const col = cursor % maxCols
      const row = Math.floor(cursor / maxCols)
      childBoxes.push({
        id: 'fold-settled',
        x: PAD + col * (CARD_W + GAP_X),
        y: PAD + CARD_H + GAP_Y + row * (CARD_H + 16),
        w: CARD_W,
        h: FOLD_H,
        kind: 'fold',
        foldedNodes: settledLeaves,
      })
    }

    const maxBottom = childBoxes.reduce((acc, b) => Math.max(acc, b.y + b.h), rootBox.y + rootBox.h)
    return {
      rootBox,
      childBoxes,
      width: totalW + PAD * 2,
      height: maxBottom + PAD * 2,
    }
  }, [allChildren, coordinatorNode, settledLeaves, shouldFoldSettled])

  const handlePointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest('[data-tg-card="true"]')) return
    dragRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y }
    setDragging(true)
    e.currentTarget.setPointerCapture(e.pointerId)
  }, [pan.x, pan.y])

  const handlePointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    if (!d) return
    setPan({ x: d.origX + (e.clientX - d.startX), y: d.origY + (e.clientY - d.startY) })
  }, [])

  const handlePointerUp = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return
    dragRef.current = null
    setDragging(false)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }, [])

  const handleWheel = useCallback((e: ReactWheelEvent<HTMLDivElement>) => {
    const delta = e.deltaY < 0 ? 0.08 : -0.08
    setScale((prev) => Math.max(MIN_SCALE, Math.min(MAX_SCALE, Number((prev + delta).toFixed(2)))))
  }, [])

  const handleZoomIn = useCallback(() => {
    setScale((prev) => Math.min(MAX_SCALE, Number((prev + 0.12).toFixed(2))))
  }, [])

  const handleZoomOut = useCallback(() => {
    setScale((prev) => Math.max(MIN_SCALE, Number((prev - 0.12).toFixed(2))))
  }, [])

  const handleFit = useCallback(() => {
    setPan({ x: 0, y: 0 })
    setScale(0.92)
  }, [])

  const handleGlobalFold = useCallback(() => {
    setGroupExpanded(false)
    onToggleFold()
  }, [onToggleFold])

  const renderEdgePath = (from: LayoutBox, to: LayoutBox): string => {
    const x1 = from.x + from.w / 2
    const y1 = from.y + from.h
    const x2 = to.x + to.w / 2
    const y2 = to.y
    const midY = (y1 + y2) / 2
    return `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`
  }

  return (
    <div className="agy-tg-view">
      <div
        className={`agy-tg-canvas${dragging ? ' agy-tg-canvas-dragging' : ''}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
      >
        <div
          className="agy-tg-inner"
          style={{
            width: layout.width,
            height: layout.height,
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
          }}
        >
          <svg className="agy-tg-edges" width={layout.width} height={layout.height}>
            {layout.childBoxes.map((box) => (
              <path
                key={box.id}
                d={renderEdgePath(layout.rootBox, box)}
                className={
                  box.kind === 'fold'
                    ? 'agy-tg-edge agy-tg-edge-fold'
                    : box.node?.kind === 'swarm-worker'
                      ? 'agy-tg-edge agy-tg-edge-team'
                      : 'agy-tg-edge'
                }
              />
            ))}
          </svg>

          {/* Root coordinator card */}
          <button
            type="button"
            data-tg-card="true"
            data-running={coordinatorNode.statusTone === 'running' ? 'true' : undefined}
            className="agy-tg-card agy-tg-card-root"
            style={{ left: layout.rootBox.x, top: layout.rootBox.y, width: layout.rootBox.w, minHeight: layout.rootBox.h }}
            onClick={() => onSelectNode(coordinatorNode)}
            title={coordinatorNode.title}
          >
            <div className="agy-tg-card-top">
              <div className="agy-tg-card-head">
                <span className="agy-tg-kind-badge">{snapshot.mode === 'swarm' ? 'SWARM' : 'MAIN'}</span>
                <span className="agy-tg-card-title">{coordinatorNode.title}</span>
              </div>
              <div className="agy-tg-card-meta">
                <span>{allChildren.length} agents</span>
              </div>
            </div>
            <div className="agy-tg-card-bar">
              <span className="agy-wb-dot" data-tone={coordinatorNode.statusTone} aria-hidden="true" />
              <span className="agy-tg-bar-text">{resolveCardBarText(coordinatorNode, t)}</span>
            </div>
          </button>

          {/* Child agent & fold aggregate cards */}
          {layout.childBoxes.map((box) => {
            if (box.kind === 'fold' && box.foldedNodes) {
              return (
                <button
                  key={box.id}
                  type="button"
                  data-tg-card="true"
                  className="agy-tg-card agy-tg-card-fold"
                  style={{ left: box.x, top: box.y, width: box.w, minHeight: box.h }}
                  onClick={() => setGroupExpanded(true)}
                  title={box.foldedNodes.map((n) => n.title).join(', ')}
                >
                  <div className="agy-tg-card-top">
                    <div className="agy-tg-card-head">
                      <span className="agy-tg-kind-badge">+{box.foldedNodes.length}</span>
                      <span className="agy-tg-card-title">
                        {box.foldedNodes.map((n) => n.name).slice(0, 2).join(', ')}
                      </span>
                    </div>
                  </div>
                  <div className="agy-tg-card-bar">
                    <span className="agy-wb-dot" data-tone="done" aria-hidden="true" />
                    <span className="agy-tg-bar-text">{t('workbench.statusDone')}</span>
                  </div>
                </button>
              )
            }

            const node = box.node
            if (!node) return null
            return (
              <button
                key={box.id}
                type="button"
                data-tg-card="true"
                data-running={node.statusTone === 'running' ? 'true' : undefined}
                data-settled={node.statusTone === 'done' || node.statusTone === 'stopped' ? 'true' : undefined}
                className="agy-tg-card"
                style={{ left: box.x, top: box.y, width: box.w, minHeight: box.h }}
                onClick={() => onSelectNode(node)}
                title={node.title}
              >
                <div className="agy-tg-card-top">
                  <div className="agy-tg-card-head">
                    <span className="agy-tg-kind-badge">
                      {node.role || (node.kind === 'swarm-worker' ? 'WORKER' : 'SUB')}
                    </span>
                    <span className="agy-tg-card-title">{node.title}</span>
                  </div>
                  <div className="agy-tg-card-meta">
                    {node.model && <span>{node.model}</span>}
                    {node.stepCount > 0 && <span>{node.stepCount} steps</span>}
                  </div>
                </div>
                <div className="agy-tg-card-bar">
                  <span className="agy-wb-dot" data-tone={node.statusTone} aria-hidden="true" />
                  <span className="agy-tg-bar-text">{resolveCardBarText(node, t)}</span>
                </div>
              </button>
            )
          })}
        </div>
      </div>

      <TasksControlCluster
        mode="graph"
        folded={folded && !groupExpanded}
        hasFoldable={settledLeaves.length >= 2}
        scale={scale}
        onSwitchMode={onSwitchMode}
        onToggleFold={handleGlobalFold}
        onZoomIn={handleZoomIn}
        onZoomOut={handleZoomOut}
        onFit={handleFit}
      />
    </div>
  )
}
