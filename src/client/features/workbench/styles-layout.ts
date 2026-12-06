/**
 * Layout and JobsDrawer styles aligned with
 * `DSH-better-sidebar/src/client/tasks-graph.module.css` using pure `--dsw-*` tokens.
 *
 * @module client/features/workbench/styles-layout
 */

export const WORKBENCH_LAYOUT_STYLES = `
/* ── Right-sidebar Tasks & Swarm Workbench (DSH-better-sidebar aligned) ── */
.agy-wb-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--dsw-alias-label-primary, var(--ds-text-primary, inherit));
  background: var(--dsw-alias-bg-layer-1, transparent);
  font-size: 12px;
  line-height: 1.45;
  overflow: hidden;
}

.agy-wb-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.16));
  flex-shrink: 0;
}

.agy-wb-header-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-weight: 500;
  font-size: 12px;
}

.agy-wb-header-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agy-wb-header-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.agy-wb-count-chip {
  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24));
  color: var(--dsw-alias-label-secondary, inherit);
}

.agy-wb-count-chip[data-active='true'] {
  color: var(--dsw-alias-state-business-primary, #4f8cff);
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #4f8cff) 45%, transparent);
}

.agy-wb-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.22));
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  cursor: pointer;
  font-size: 12px;
}

.agy-wb-icon-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
  color: var(--dsw-alias-label-primary, inherit);
}

/* Zero-noise Swarm strip */
.agy-wb-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14));
  flex-shrink: 0;
}

.agy-wb-tab-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.agy-wb-tab-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.1));
}

.agy-wb-tab-btn[aria-selected='true'] {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.14));
  border-color: var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24));
  color: var(--dsw-alias-label-primary, inherit);
}

.agy-wb-tab-count {
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 10px;
  opacity: 0.78;
}

.agy-wb-body {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.agy-wb-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 6px;
  padding: 24px 16px;
  color: var(--dsw-alias-label-secondary, inherit);
}

.agy-wb-empty-title {
  margin: 0;
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, inherit);
}

.agy-wb-empty-desc {
  margin: 0;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary, inherit);
}

.agy-wb-error-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px;
  font-size: 11px;
  color: var(--dsw-alias-state-error-primary, #e5484d);
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14));
}

.agy-wb-retry-btn {
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24));
  border-radius: 5px;
  background: transparent;
  color: inherit;
  font-size: 11px;
  padding: 2px 8px;
  cursor: pointer;
}

/* Status dots */
.agy-wb-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
  background: var(--dsw-alias-label-tertiary, #8c8c8c);
}

.agy-wb-dot[data-tone='running'] {
  background: var(--dsw-alias-state-business-primary, #4f8cff);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary, #4f8cff) 24%, transparent);
}

.agy-wb-dot[data-tone='waiting'] {
  background: var(--dsw-alias-state-warning-primary, #e59a24);
}

.agy-wb-dot[data-tone='done'] {
  background: var(--dsw-alias-state-success-primary, #2da44e);
}

.agy-wb-dot[data-tone='failed'] {
    background: var(--dsw-alias-state-error-primary, #e5484d);
}

/* Unknown peer status: hollow ring, never the settled "done" or "terminated" look. */
.agy-wb-dot[data-tone='unknown'] {
  background: transparent;
  border: 1px solid var(--dsw-alias-label-tertiary, #8c8c8c);
}

/* ── Bottom JobsDrawer (DSH-better-sidebar aligned) ── */
.agy-jobs-drawer {
  position: relative;
  flex-shrink: 0;
  border-top: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.22));
  background: var(--dsw-alias-bg-layer-1, transparent);
}

.agy-jobs-header {
  width: 100%;
  height: 30px;
  padding: 0 12px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.agy-jobs-header:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.08));
}

.agy-jobs-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agy-jobs-total {
  color: var(--dsw-alias-label-tertiary, inherit);
}

.agy-jobs-chevron {
  font-size: 9px;
  line-height: 1;
  color: var(--dsw-alias-label-tertiary, inherit);
}

.agy-jobs-counts {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 10px;
}

.agy-jobs-live-pill {
  color: var(--dsw-alias-state-business-primary, #4f8cff);
}

.agy-jobs-list {
  max-height: 156px;
  overflow-y: auto;
  padding: 2px 8px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.agy-jobs-row {
  width: 100%;
  height: 26px;
  padding: 0 8px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--dsw-alias-label-primary, inherit);
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11px;
  text-align: left;
  cursor: pointer;
}

.agy-jobs-row:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.1));
}

.agy-jobs-row-settled {
  opacity: 0.76;
}

.agy-jobs-row-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agy-jobs-row-owner {
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 10px;
  color: var(--dsw-alias-label-tertiary, inherit);
  flex-shrink: 0;
}

.agy-jobs-see-all {
  align-self: flex-start;
  margin-top: 2px;
  padding: 2px 8px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-state-business-primary, #4f8cff);
  font-size: 11px;
  cursor: pointer;
}

.agy-jobs-popover {
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: calc(100% + 6px);
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.28));
  background: var(--dsw-alias-bg-layer-1, rgba(24, 24, 28, 0.98));
  box-shadow: var(--dsw-shadow-lv3, 0 6px 20px rgba(0, 0, 0, 0.28));
  padding: 8px 10px;
  z-index: 10;
}

.agy-jobs-popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.agy-jobs-popover-title {
  font-size: 11px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agy-jobs-popover-img {
  width: 100%;
  max-height: 180px;
  object-fit: contain;
  border-radius: 5px;
}

.agy-jobs-popover-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 11px;
  word-break: break-all;
}

.agy-jobs-popover-link {
  color: var(--dsw-alias-state-business-primary, #4f8cff);
  text-decoration: none;
}

.agy-wb-launcher,
.agy-wb-launcher-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24));
  background: transparent;
  color: var(--dsw-alias-label-primary, inherit);
  font-size: 12px;
  cursor: pointer;
}

.agy-wb-launcher:hover,
.agy-wb-launcher-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
}

.agy-wb-launcher-badge {
  min-width: 15px;
  height: 15px;
  padding: 0 4px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 9.5px;
  font-weight: 500;
  line-height: 1;
  color: var(--dsw-alias-state-business-primary, #4f8cff);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #4f8cff) 16%, transparent);
}

html[data-agy-static="true"] .agy-tg-card,
html[data-agy-static="true"] .agy-wb-dot {
  transition: none !important;
  animation: none !important;
}

.agy-wb-pill[data-tone="waiting"] {
  color: var(--dsw-alias-state-warn-label, #b45309);
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-label, #b45309) 40%, transparent);
}
`
