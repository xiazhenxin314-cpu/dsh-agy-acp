/**
 * Tasks Graph canvas and Tasks Tree styles aligned with
 * `DSH-better-sidebar/src/client/tasks-graph.module.css` using pure `--dsw-*` tokens.
 *
 * @module client/features/workbench/styles-graph
 */

export const WORKBENCH_GRAPH_STYLES = `
/* ── Tasks Graph canvas (DSH-better-sidebar dotted grid + dual-segment cards) ── */
.agy-tg-view {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.agy-tg-canvas {
  position: absolute;
  inset: 0;
  cursor: grab;
  touch-action: none;
  user-select: none;
  background-image: radial-gradient(circle, var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.28)) 0.65px, transparent 0.65px);
  background-size: 16px 16px;
}

.agy-tg-canvas-dragging {
  cursor: grabbing;
}

.agy-tg-inner {
  position: absolute;
  top: 0;
  left: 0;
  transform-origin: 0 0;
}

.agy-tg-edges {
  position: absolute;
  top: 0;
  left: 0;
  overflow: visible;
  pointer-events: none;
}

.agy-tg-edge {
  fill: none;
  stroke: var(--dsw-alias-label-tertiary, rgba(128, 128, 128, 0.6));
  stroke-width: 1.5;
  stroke-linecap: round;
}

.agy-tg-edge-team {
  stroke: var(--dsw-alias-state-business-primary, #4f8cff);
  stroke-dasharray: 3 3;
  opacity: 0.9;
}

.agy-tg-edge-fold {
  stroke-dasharray: 1 4;
  opacity: 0.55;
}

.agy-tg-card {
  position: absolute;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 0;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24));
  background: var(--dsw-alias-bg-layer-1, rgba(24, 24, 28, 0.96));
  color: var(--dsw-alias-label-primary, inherit);
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  transition: border-color 120ms ease, background 120ms ease;
}

.agy-tg-card:hover {
  border-color: var(--dsw-alias-state-business-primary, #4f8cff);
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.1));
}

.agy-tg-card-root {
  border-left: 2px solid var(--dsw-alias-state-business-primary, #4f8cff);
}

.agy-tg-card[data-settled='true'] {
  opacity: 0.82;
}

.agy-tg-card-fold {
  border-style: dashed;
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.06));
}

.agy-tg-card-top {
  padding: 6px 8px 5px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.agy-tg-card-head {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  min-width: 0;
}

.agy-tg-kind-badge {
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 9px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  padding: 1px 4px;
  border-radius: 3px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24));
  color: var(--dsw-alias-label-secondary, inherit);
  flex-shrink: 0;
}

.agy-tg-card-title {
  font-size: 12px;
  font-weight: 500;
  line-height: 1.3;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.agy-tg-card-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 10px;
  color: var(--dsw-alias-label-tertiary, inherit);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agy-tg-card-bar {
  height: 22px;
  padding: 0 8px;
  display: flex;
  align-items: center;
  gap: 6px;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14));
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.05));
  font-size: 10px;
  color: var(--dsw-alias-label-secondary, inherit);
}

.agy-tg-bar-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Bottom-right floating control cluster (shared by Graph & Tree) */
.agy-tg-controls {
  position: absolute;
  right: 10px;
  bottom: 10px;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24));
  background: var(--dsw-alias-bg-layer-1, rgba(24, 24, 28, 0.94));
  box-shadow: var(--dsw-shadow-lv2, 0 2px 8px rgba(0, 0, 0, 0.14));
  z-index: 4;
}

.agy-tg-ctrl-btn {
  height: 22px;
  padding: 0 7px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  font-size: 11px;
  cursor: pointer;
}

.agy-tg-ctrl-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.14));
  color: var(--dsw-alias-label-primary, inherit);
}

.agy-tg-ctrl-btn[data-active='true'] {
  color: var(--dsw-alias-state-business-primary, #4f8cff);
  font-weight: 500;
}

.agy-tg-ctrl-sep {
  width: 1px;
  height: 14px;
  background: var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.2));
  margin: 0 2px;
}

.agy-tg-ctrl-pct {
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 10px;
  min-width: 32px;
  text-align: center;
  color: var(--dsw-alias-label-tertiary, inherit);
}

/* ── Tasks Tree (32px rhythm + hairline thread) ── */
.agy-tt-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.agy-tt-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 8px 10px 44px;
}

.agy-tt-children {
  margin-left: 11px;
  padding-left: 10px;
  border-left: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.2));
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 2px;
}

.agy-tt-row {
  width: 100%;
  min-height: 32px;
  padding: 5px 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-primary, inherit);
  display: flex;
  align-items: center;
  gap: 8px;
  text-align: left;
  cursor: pointer;
}

.agy-tt-row:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.1));
}

.agy-tt-row-root {
  border-left: 2px solid var(--dsw-alias-state-business-primary, #4f8cff);
  border-radius: 0 6px 6px 0;
}

.agy-tt-row[data-settled='true'] {
  opacity: 0.72;
}

.agy-tt-row-fold {
  border: 1px dashed var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24));
}

.agy-tt-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.agy-tt-row-title {
  font-size: 12px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agy-tt-row-meta {
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 11px;
  color: var(--dsw-alias-label-secondary, inherit);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agy-tt-row-chevron {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary, inherit);
}
`
