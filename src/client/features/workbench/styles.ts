export const WORKBENCH_STYLES = `
/* ── Antigravity Workbench Header Launcher ── */
.agy-wb-launcher {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--dsw-alias-border-l2, var(--color-border-default, rgba(128, 128, 128, 0.28)));
  border-radius: 7px;
  corner-shape: round;
  background: var(--dsw-alias-bg-layer-1, var(--color-bg-primary, transparent));
  color: var(--dsw-alias-label-secondary, var(--color-text-secondary, #4b5563));
  font: 500 12px/1 system-ui, -apple-system, sans-serif;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1)),
    border-color var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1)),
    color var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1));
}
@media (hover: hover) {
  .agy-wb-launcher:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--color-surface-hover, rgba(128, 128, 128, 0.08)));
    color: var(--dsw-alias-label-primary, var(--color-text-primary, #111827));
  }
}
.agy-wb-launcher:focus-visible {
  outline: 2px solid var(--dsw-alias-link, var(--color-accent-primary, #2563eb));
  outline-offset: 2px;
}
.agy-wb-launcher-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  corner-shape: round;
  background: color-mix(in srgb, var(--dsw-alias-link, var(--color-accent-primary, #2563eb)) 16%, transparent);
  color: var(--dsw-alias-link, var(--color-accent-primary, #2563eb));
  font-size: 10.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

/* ── Antigravity Workbench Root Panel ── */
.agy-wb-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  background: var(--dsw-alias-bg-layer-1, var(--color-bg-primary, #ffffff));
  color: var(--dsw-alias-label-primary, var(--color-text-primary, #111827));
  font: 400 12.5px/1.45 system-ui, -apple-system, sans-serif;
}

.agy-wb-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 40px;
  padding: 6px 10px 6px 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, var(--color-border-subtle, rgba(128, 128, 128, 0.16)));
}
.agy-wb-header-title {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1 1 auto;
}
.agy-wb-header-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, var(--color-text-primary, #111827));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agy-wb-header-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.agy-wb-count-chip {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary, var(--color-text-secondary, #4b5563));
  white-space: nowrap;
}
.agy-wb-count-chip[data-active="true"] {
  color: var(--dsw-alias-link, var(--color-accent-primary, #2563eb));
  font-weight: 500;
}

.agy-wb-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  corner-shape: round;
  background: transparent;
  color: var(--dsw-alias-label-secondary, var(--color-text-secondary, #4b5563));
  cursor: pointer;
  transition: background-color var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1)),
    color var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1));
}
@media (hover: hover) {
  .agy-wb-icon-btn:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover, var(--color-surface-hover, rgba(128, 128, 128, 0.08)));
    color: var(--dsw-alias-label-primary, var(--color-text-primary, #111827));
  }
}
.agy-wb-icon-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

/* ── Tab Bar ── */
.agy-wb-tabs {
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, var(--color-border-subtle, rgba(128, 128, 128, 0.16)));
  background: var(--dsw-alias-bg-layer-2, var(--color-surface-secondary, rgba(128, 128, 128, 0.04)));
}
.agy-wb-tab-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: 6px;
  corner-shape: round;
  background: transparent;
  color: var(--dsw-alias-label-secondary, var(--color-text-secondary, #4b5563));
  font: 500 12px/1 system-ui, -apple-system, sans-serif;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1)),
    color var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1)),
    border-color var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1));
}
@media (hover: hover) {
  .agy-wb-tab-btn:hover {
    color: var(--dsw-alias-label-primary, var(--color-text-primary, #111827));
    background: var(--dsw-alias-interactive-bg-hover, var(--color-surface-hover, rgba(128, 128, 128, 0.06)));
  }
}
.agy-wb-tab-btn[aria-selected="true"] {
  background: var(--dsw-alias-bg-layer-1, var(--color-bg-primary, #ffffff));
  border-color: var(--dsw-alias-border-l2, var(--color-border-default, rgba(128, 128, 128, 0.25)));
  color: var(--dsw-alias-label-primary, var(--color-text-primary, #111827));
  font-weight: 500;
}
.agy-wb-tab-count {
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary, var(--color-text-tertiary, #6b7280));
}

/* ── Scrollable Body ── */
.agy-wb-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* ── Empty & Notice States ── */
.agy-wb-empty {
  margin: auto 0;
  padding: 28px 16px;
  display: grid;
  justify-items: center;
  text-align: center;
  gap: 8px;
}
.agy-wb-empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  corner-shape: round;
  background: var(--dsw-alias-bg-layer-2, var(--color-surface-secondary, #f3f4f6));
  border: 1px solid var(--dsw-alias-border-l1, var(--color-border-subtle, rgba(128, 128, 128, 0.16)));
}
.agy-wb-empty-title {
  margin: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, var(--color-text-primary, #111827));
}
.agy-wb-empty-desc {
  margin: 0;
  max-width: 34ch;
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-tertiary, var(--color-text-tertiary, #6b7280));
}
.agy-wb-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  corner-shape: round;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 30%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 8%, transparent);
  color: var(--dsw-alias-state-error-primary, #dc2626);
  font-size: 12px;
}
.agy-wb-text-btn {
  padding: 3px 8px;
  border: 1px solid currentColor;
  border-radius: 6px;
  corner-shape: round;
  background: transparent;
  color: inherit;
  font: 500 11.5px/1.2 system-ui, -apple-system, sans-serif;
  cursor: pointer;
}

/* ── Status & Tag Pills ── */
.agy-wb-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 19px;
  padding: 0 7px;
  border-radius: 999px;
  corner-shape: round;
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
}
.agy-wb-pill[data-tone="running"] {
  background: color-mix(in srgb, var(--dsw-alias-link, var(--color-accent-primary, #2563eb)) 14%, transparent);
  color: var(--dsw-alias-link, var(--color-accent-primary, #2563eb));
}
.agy-wb-pill[data-tone="waiting"] {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d97706) 14%, transparent);
  color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, #d97706));
}
.agy-wb-pill[data-tone="done"] {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #16a34a) 13%, transparent);
  color: var(--dsw-alias-state-success-primary, #16a34a);
}
.agy-wb-pill[data-tone="failed"] {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 13%, transparent);
  color: var(--dsw-alias-state-error-primary, #dc2626);
}
.agy-wb-pill[data-tone="stopped"] {
  background: var(--dsw-alias-bg-layer-3, var(--color-surface-tertiary, rgba(128, 128, 128, 0.14)));
  color: var(--dsw-alias-label-secondary, var(--color-text-secondary, #4b5563));
}
.agy-wb-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  corner-shape: round;
  background: currentColor;
  flex: none;
}
.agy-wb-pill[data-tone="running"] .agy-wb-dot {
  animation: agy-wb-pulse 1.6s ease-in-out infinite;
}
@keyframes agy-wb-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}
html[data-agy-static="true"] .agy-wb-pill[data-tone="running"] .agy-wb-dot {
  animation: none !important;
}
html[data-agy-static="true"] .agy-wb-launcher,
html[data-agy-static="true"] .agy-wb-icon-btn,
html[data-agy-static="true"] .agy-wb-tab-btn,
html[data-agy-static="true"] .agy-wb-root-card,
html[data-agy-static="true"] .agy-wb-node-card,
html[data-agy-static="true"] .agy-wb-progress-fill {
  transition: none !important;
}
@media (prefers-reduced-motion: reduce) {
  .agy-wb-pill[data-tone="running"] .agy-wb-dot { animation: none !important; }
  .agy-wb-launcher,
  .agy-wb-icon-btn,
  .agy-wb-tab-btn,
  .agy-wb-root-card,
  .agy-wb-node-card,
  .agy-wb-progress-fill {
    transition: none !important;
  }
}

.agy-wb-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 18px;
  padding: 0 6px;
  border-radius: 5px;
  corner-shape: round;
  background: var(--dsw-alias-bg-layer-2, var(--color-surface-secondary, #f3f4f6));
  border: 1px solid var(--dsw-alias-border-l1, var(--color-border-subtle, rgba(128, 128, 128, 0.16)));
  color: var(--dsw-alias-label-secondary, var(--color-text-secondary, #4b5563));
  font-size: 10.5px;
  line-height: 1;
  white-space: nowrap;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.agy-wb-tag-img {
  color: var(--dsw-alias-link, var(--color-accent-primary, #2563eb));
  border-color: color-mix(in srgb, var(--dsw-alias-link, var(--color-accent-primary, #2563eb)) 28%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-link, var(--color-accent-primary, #2563eb)) 8%, transparent);
}

/* ── Tree & Connector Geometry (DSH-better-sidebar inspired) ── */
.agy-wb-tree {
  display: flex;
  flex-direction: column;
  gap: 0;
}
.agy-wb-root-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 11px;
  border: 1px solid var(--dsw-alias-border-l2, var(--color-border-default, rgba(128, 128, 128, 0.25)));
  border-left: 3px solid var(--dsw-alias-link, var(--color-accent-primary, #2563eb));
  border-radius: 9px;
  corner-shape: round;
  background: var(--dsw-alias-card-fill, var(--color-surface-primary, var(--dsw-alias-bg-layer-1)));
  text-align: start;
  width: 100%;
  box-sizing: border-box;
  font: inherit;
  color: inherit;
}
.agy-wb-root-card[data-clickable="true"] {
  cursor: pointer;
  transition: background-color var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1)),
    border-color var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1));
}
@media (hover: hover) {
  .agy-wb-root-card[data-clickable="true"]:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--color-surface-hover, rgba(128, 128, 128, 0.05)));
  }
}

.agy-wb-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}
.agy-wb-card-title-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}
.agy-wb-card-name {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, var(--color-text-primary, #111827));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agy-wb-card-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  font-variant-numeric: tabular-nums;
}
.agy-wb-card-activity {
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--dsw-alias-label-secondary, var(--color-text-secondary, #4b5563));
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}
.agy-wb-card-error {
  font-size: 11.5px;
  line-height: 1.35;
  color: var(--dsw-alias-state-error-primary, #dc2626);
  word-break: break-word;
}

.agy-wb-branch-list {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 10px;
  padding-left: 20px;
}
.agy-wb-branch-list::before {
  content: '';
  position: absolute;
  left: 9px;
  top: 0;
  bottom: 18px;
  width: 1.5px;
  background: var(--dsw-alias-border-l2, var(--color-border-default, rgba(128, 128, 128, 0.3)));
}
.agy-wb-branch-item {
  position: relative;
}
.agy-wb-branch-item::before {
  content: '';
  position: absolute;
  left: -11px;
  top: 18px;
  width: 11px;
  height: 1.5px;
  background: var(--dsw-alias-border-l2, var(--color-border-default, rgba(128, 128, 128, 0.3)));
}

.agy-wb-node-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  box-sizing: border-box;
  padding: 9px 10px;
  border: 1px solid var(--dsw-alias-border-l2, var(--color-border-default, rgba(128, 128, 128, 0.25)));
  border-radius: 9px;
  corner-shape: round;
  background: var(--dsw-alias-card-fill, var(--color-surface-primary, var(--dsw-alias-bg-layer-1)));
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: pointer;
  transition: background-color var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1)),
    border-color var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1));
}
@media (hover: hover) {
  .agy-wb-node-card:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--color-surface-hover, rgba(128, 128, 128, 0.05)));
    border-color: var(--dsw-alias-border-l3, var(--color-border-strong, rgba(128, 128, 128, 0.4)));
  }
  .agy-wb-node-card[data-settled="true"]:hover {
    opacity: 1;
  }
}
.agy-wb-node-card[data-selected="true"] {
  border-color: var(--dsw-alias-link, var(--color-accent-primary, #2563eb));
}
.agy-wb-node-card[data-settled="true"] {
  opacity: 0.86;
}

.agy-wb-fold-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  width: 100%;
  padding: 6px 10px;
  border: 1px dashed var(--dsw-alias-border-l2, var(--color-border-default, rgba(128, 128, 128, 0.3)));
  border-radius: 8px;
  corner-shape: round;
  background: transparent;
  color: var(--dsw-alias-label-secondary, var(--color-text-secondary, #4b5563));
  font: 500 11.5px/1.2 system-ui, -apple-system, sans-serif;
  cursor: pointer;
}
@media (hover: hover) {
  .agy-wb-fold-btn:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--color-surface-hover, rgba(128, 128, 128, 0.06)));
    color: var(--dsw-alias-label-primary, var(--color-text-primary, #111827));
  }
}

/* ── Plan Overview Card ── */
.agy-wb-section-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 11px;
  border: 1px solid var(--dsw-alias-border-l2, var(--color-border-default, rgba(128, 128, 128, 0.22)));
  border-radius: 9px;
  corner-shape: round;
  background: var(--dsw-alias-bg-layer-2, var(--color-surface-secondary, rgba(128, 128, 128, 0.04)));
}
.agy-wb-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.agy-wb-section-title {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary, var(--color-text-secondary, #4b5563));
}
.agy-wb-goal-text {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--dsw-alias-label-primary, var(--color-text-primary, #111827));
}
.agy-wb-progress-bar {
  height: 4px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-3, rgba(128, 128, 128, 0.16));
  overflow: hidden;
}
.agy-wb-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--dsw-alias-state-success-primary, #16a34a);
  transition: width var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1));
}

.agy-wb-task-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.agy-wb-task-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 7px;
  corner-shape: round;
  background: var(--dsw-alias-bg-layer-1, var(--color-bg-primary, #ffffff));
  border: 1px solid var(--dsw-alias-border-l1, var(--color-border-subtle, rgba(128, 128, 128, 0.16)));
}
.agy-wb-task-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, var(--color-text-primary, #111827));
}
.agy-wb-task-sub {
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, var(--color-text-tertiary, #6b7280));
}

/* ── Board Feed ── */
.agy-wb-board-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.agy-wb-board-msg {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 9px 10px;
  border: 1px solid var(--dsw-alias-border-l1, var(--color-border-subtle, rgba(128, 128, 128, 0.18)));
  border-radius: 9px;
  corner-shape: round;
  background: var(--dsw-alias-card-fill, var(--color-surface-primary, var(--dsw-alias-bg-layer-1)));
}
.agy-wb-board-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.agy-wb-seq-pill {
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 10.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--dsw-alias-bg-layer-2, var(--color-surface-secondary, #f3f4f6));
  color: var(--dsw-alias-label-secondary, var(--color-text-secondary, #4b5563));
}
.agy-wb-author {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, var(--color-text-primary, #111827));
}
.agy-wb-time {
  margin-inline-start: auto;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary, var(--color-text-tertiary, #6b7280));
}
.agy-wb-board-body {
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary, var(--color-text-primary, #111827));
  white-space: pre-wrap;
  word-break: break-word;
}
.agy-wb-mention {
  display: inline-block;
  padding: 0 5px;
  margin: 0 1px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--dsw-alias-link, var(--color-accent-primary, #2563eb)) 12%, transparent);
  color: var(--dsw-alias-link, var(--color-accent-primary, #2563eb));
  font-weight: 500;
  font-size: 11.5px;
}

/* ── Transcript Drawer ── */
.agy-wb-drawer {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.agy-wb-drawer-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, var(--color-border-subtle, rgba(128, 128, 128, 0.16)));
  background: var(--dsw-alias-bg-layer-2, var(--color-surface-secondary, rgba(128, 128, 128, 0.04)));
}
.agy-wb-back-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--dsw-alias-border-l2, var(--color-border-default, rgba(128, 128, 128, 0.25)));
  border-radius: 6px;
  corner-shape: round;
  background: var(--dsw-alias-bg-layer-1, var(--color-bg-primary, #ffffff));
  color: var(--dsw-alias-label-primary, var(--color-text-primary, #111827));
  font: 500 12px/1 system-ui, -apple-system, sans-serif;
  cursor: pointer;
  flex: none;
}
@media (hover: hover) {
  .agy-wb-back-btn:hover {
    background: var(--dsw-alias-interactive-bg-hover, var(--color-surface-hover, rgba(128, 128, 128, 0.08)));
  }
}
.agy-wb-drawer-title {
  min-width: 0;
  flex: 1 1 auto;
  font-size: 12.5px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agy-wb-entry-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.agy-wb-entry {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px 10px;
  border-radius: 8px;
  corner-shape: round;
  border: 1px solid var(--dsw-alias-border-l1, var(--color-border-subtle, rgba(128, 128, 128, 0.16)));
  background: var(--dsw-alias-card-fill, var(--color-surface-primary, var(--dsw-alias-bg-layer-1)));
}
.agy-wb-entry[data-kind="user"] {
  background: color-mix(in srgb, var(--dsw-alias-link, var(--color-accent-primary, #2563eb)) 7%, var(--dsw-alias-bg-layer-1, #ffffff));
  border-color: color-mix(in srgb, var(--dsw-alias-link, var(--color-accent-primary, #2563eb)) 22%, transparent);
}
.agy-wb-entry[data-kind="error"] {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 8%, var(--dsw-alias-bg-layer-1, #ffffff));
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 28%, transparent);
}
.agy-wb-entry-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.agy-wb-entry-role {
  font-size: 11px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary, var(--color-text-secondary, #4b5563));
}
.agy-wb-entry[data-kind="error"] .agy-wb-entry-role {
  color: var(--dsw-alias-state-error-primary, #dc2626);
}
.agy-wb-entry-text {
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--dsw-alias-label-primary, var(--color-text-primary, #111827));
}
.agy-wb-details > summary {
  cursor: pointer;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary, var(--color-text-secondary, #4b5563));
}
.agy-wb-code {
  margin: 5px 0 0;
  padding: 6px 8px;
  max-height: 220px;
  overflow: auto;
  border-radius: 6px;
  background: var(--dsw-alias-markdown-code-block, var(--color-surface-secondary, #f3f4f6));
  color: var(--dsw-alias-label-primary, var(--color-text-primary, #111827));
  font: 11px/1.5 var(--ds-font-family-code, ui-monospace, monospace);
  white-space: pre-wrap;
  word-break: break-word;
}

/* ── Artifact Thumbnails & Lightbox ── */
.agy-wb-artifact-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(84px, 1fr));
  gap: 8px;
}
.agy-wb-artifact-thumb {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 4px;
  border: 1px solid var(--dsw-alias-border-l2, var(--color-border-default, rgba(128, 128, 128, 0.25)));
  border-radius: 8px;
  corner-shape: round;
  background: var(--dsw-alias-bg-layer-2, var(--color-surface-secondary, #f3f4f6));
  cursor: pointer;
  text-align: start;
  color: inherit;
  font: inherit;
}
@media (hover: hover) {
  .agy-wb-artifact-thumb:hover {
    border-color: var(--dsw-alias-link, var(--color-accent-primary, #2563eb));
  }
}
.agy-wb-artifact-img {
  width: 100%;
  height: 72px;
  object-fit: cover;
  border-radius: 5px;
  display: block;
}
.agy-wb-artifact-name {
  font-size: 10.5px;
  color: var(--dsw-alias-label-secondary, var(--color-text-secondary, #4b5563));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agy-wb-lightbox {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 20px;
  background: rgba(10, 14, 24, 0.82);
}
.agy-wb-lightbox-img {
  max-width: min(92vw, 960px);
  max-height: 82vh;
  border-radius: 8px;
  object-fit: contain;
  background: var(--dsw-alias-bg-layer-1, #ffffff);
}
.agy-wb-lightbox-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  color: var(--dsw-alias-label-on-color, #ffffff);
  font-size: 12.5px;
}
`
