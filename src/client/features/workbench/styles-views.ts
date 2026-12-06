/** Workbench transcript drawer, swarm board, and launcher styles. */
export const WORKBENCH_VIEWS_STYLES = `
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

/* The drawer body owns the scrollport: .agy-wb-root/.agy-wb-body clip their
   overflow, so without this rule transcript content is unreachable. */
.agy-wb-transcript-body,
.agy-wb-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 10px 12px;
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
