export const telemetryCss = `
.agy-acp-dock-anchor {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}

.agy-acp-dock-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  max-width: 100%;
  padding: 1px 8px;
  border: none;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font: inherit;
  font-variant-numeric: tabular-nums;
  line-height: inherit;
  white-space: nowrap;
  transition: background var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, ease), color var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, ease);
}

button.agy-acp-dock-pill {
  cursor: pointer;
}

button.agy-acp-dock-pill[aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
}

@media (hover: hover) {
  button.agy-acp-dock-pill:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-secondary);
  }
}

.agy-acp-dock-pill:focus-visible {
  outline: 2px solid var(--dsw-alias-link);
  outline-offset: 1px;
}

.agy-acp-dock-pill svg {
  width: 14px;
  height: 14px;
  flex: none;
}

.agy-acp-dock-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.agy-acp-dock-sep {
  color: var(--dsw-alias-separator-primary);
  margin: 0 2px;
}

.agy-acp-context-ring-track {
  fill: none;
  stroke: var(--dsw-alias-border-l3);
  stroke-width: 2;
}

.agy-acp-context-ring-fill {
  fill: none;
  stroke: var(--dsw-alias-label-tertiary);
  stroke-width: 2;
  stroke-linecap: round;
  transition: stroke-dasharray var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, ease), stroke var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, ease);
}

.agy-acp-dock-pill[data-pressure="warn"] .agy-acp-context-ring-fill {
  stroke: var(--dsw-alias-state-warn-primary);
}

.agy-acp-dock-pill[data-pressure="high"] .agy-acp-context-ring-fill {
  stroke: var(--dsw-alias-state-error-primary);
}

.agy-acp-telemetry-popover {
  position: fixed;
  z-index: 95;
  box-sizing: border-box;
  width: max-content;
  min-width: min(260px, calc(100vw - 24px));
  max-width: min(380px, calc(100vw - 24px));
  padding: 14px 16px;
  border: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
  border-radius: var(--dsw-radius-lg, 12px);
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1));
  box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(0, 0, 0, .18));
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  cursor: default;
  max-height: calc(100dvh - 24px);
  overflow-y: auto;
}

.agy-acp-telemetry-dialog-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 8px;
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.agy-acp-telemetry-dialog-heading {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.agy-acp-telemetry-dialog-heading svg {
  width: 14px;
  height: 14px;
  flex: none;
}

.agy-acp-telemetry-dialog-value {
  font-variant-numeric: tabular-nums;
}

.agy-acp-telemetry-dialog-rule {
  margin-bottom: 10px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}

.agy-acp-telemetry-dialog-grid {
  display: grid;
  grid-template-columns: minmax(84px, auto) minmax(0, 1fr);
  gap: 6px 16px;
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
}

.agy-acp-telemetry-dialog-grid dt,
.agy-acp-telemetry-dialog-grid dd {
  min-width: 0;
  margin: 0;
}

.agy-acp-telemetry-dialog-grid dd {
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
  text-align: right;
  overflow-wrap: anywhere;
}

.agy-acp-context-bar {
  display: flex;
  height: 4px;
  margin: 2px 0 10px;
  border-radius: 999px;
  background: var(--dsw-alias-interactive-bg-hover);
  overflow: hidden;
}

.agy-acp-context-bar-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--dsw-alias-button-info-fill, var(--dsw-alias-link));
  transition: width var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, ease);
}

.agy-acp-context-bar-fill[data-pressure="warn"] {
  background: var(--dsw-alias-state-warn-primary);
}

.agy-acp-context-bar-fill[data-pressure="high"] {
  background: var(--dsw-alias-state-error-primary);
}

.agy-acp-turn-telemetry {
  display: inline-flex;
  align-items: center;
}

.agy-acp-turn-telemetry-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  border: 0;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  white-space: nowrap;
  transition: background var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, ease), color var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, ease);
}

.agy-acp-turn-telemetry-trigger[aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
}

@media (hover: hover) {
  .agy-acp-turn-telemetry-trigger:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-secondary);
  }
}

.agy-acp-turn-telemetry-trigger:focus-visible {
  outline: 2px solid var(--dsw-alias-link);
  outline-offset: 1px;
}

.agy-acp-turn-telemetry-trigger svg {
  width: 13px;
  height: 13px;
  flex: none;
}

html[data-agy-static="true"] .agy-acp-dock-pill,
html[data-agy-static="true"] .agy-acp-context-ring-fill,
html[data-agy-static="true"] .agy-acp-context-bar-fill,
html[data-agy-static="true"] .agy-acp-turn-telemetry-trigger {
  transition: none !important;
  animation: none !important;
}

@media (prefers-reduced-motion: reduce) {
  .agy-acp-dock-pill,
  .agy-acp-context-ring-fill,
  .agy-acp-context-bar-fill,
  .agy-acp-turn-telemetry-trigger {
    transition: none;
    animation: none;
  }
}
`
