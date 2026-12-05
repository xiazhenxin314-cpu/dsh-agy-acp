/**
 * Model selector isolation (`[data-model-menu]`), stock `ModelSelect` hiding in Antigravity mode,
 * and dedicated `.agy-acp-model-picker` pill + popover styling.
 *
 * @module client/features/model-selector/styles
 */
export const modelSelectorCss = `
html[data-agy-engine="agy-acp"] [data-model-menu] [role="menuitemradio"]:has([data-provider-id]:not([data-provider-id="agy-acp"])) {
  display: none !important;
}
html[data-agy-engine="agy-acp"] [data-model-menu] [data-menu-group]:has([data-provider-id]):not(:has([data-provider-id="agy-acp"])) {
  display: none !important;
}
html[data-agy-engine="agy-acp"] [data-model-menu] [data-slot="conversation.input.model.options"] {
  display: none !important;
}

html:not([data-agy-engine="agy-acp"]) [data-model-menu] [role="menuitemradio"]:has([data-provider-id="agy-acp"]) {
  display: none !important;
}
html:not([data-agy-engine="agy-acp"]) [data-model-menu] [data-menu-group]:has([data-provider-id="agy-acp"]):not(:has([data-provider-id]:not([data-provider-id="agy-acp"]))) {
  display: none !important;
}

/* Hide stock DSH ModelSelect when active session is Antigravity */
html[data-agy-engine="agy-acp"] [data-slot="conversation.input.model"],
[data-slot="conversation.input.right"]:has([data-agy-model-picker]) ~ [data-slot="conversation.input.model"] {
  display: none !important;
}

.agy-acp-model-picker {
  position: relative;
  display: inline-flex;
  align-items: center;
  min-width: 0;
}

.agy-acp-model-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  max-width: 320px;
  height: 28px;
  padding: 0 7px 0 8px;
  border: 1px solid transparent;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: 400 13px/20px var(--dsw-font-family, system-ui, sans-serif);
  cursor: pointer;
  transition: background-color var(--ds-transition-duration, 150ms) ease, color var(--ds-transition-duration, 150ms) ease;
}

@media (hover: hover) {
  .agy-acp-model-trigger:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}

.agy-acp-model-trigger[aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.agy-acp-model-trigger:focus-visible,
.agy-acp-model-option:focus-visible,
.agy-acp-model-effort-chip:focus-visible,
.agy-acp-model-search:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-link, #2563eb));
  outline-offset: 1px;
}

.agy-acp-model-trigger:disabled {
  color: var(--dsw-alias-label-dimmed, var(--dsw-alias-label-tertiary));
  opacity: 0.72;
  cursor: default;
}

.agy-acp-model-trigger-icon {
  flex: none;
}

.agy-acp-model-trigger-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.agy-acp-model-trigger-effort {
  flex-shrink: 1000;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary));
  font-size: 12px;
}

.agy-acp-model-chevron {
  flex: none;
  color: var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary));
  transition: transform var(--ds-transition-duration, 120ms) ease;
}

.agy-acp-model-trigger[aria-expanded="true"] .agy-acp-model-chevron {
  transform: rotate(180deg);
}

.agy-acp-model-popover {
  position: fixed;
  z-index: 1100;
  box-sizing: border-box;
  width: min(320px, calc(100vw - 24px));
  max-height: min(400px, calc(100dvh - 80px));
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border: 1px solid var(--agy-control-border, var(--dsw-alias-border-l3, var(--dsw-alias-border-l2)));
  border-radius: var(--dsw-radius-lg, 12px);
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(8, 15, 36, .18));
  font: 400 13px/1.4 var(--dsw-font-family, system-ui, sans-serif);
  overflow: hidden;
}

.agy-acp-model-popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 4px;
}

.agy-acp-model-popover-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}

.agy-acp-model-search {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12.5px;
}

.agy-acp-model-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow-y: auto;
  max-height: 220px;
}

.agy-acp-model-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 7px 8px;
  border: 1px solid transparent;
  border-radius: var(--dsw-radius-md, 8px);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  text-align: left;
  cursor: pointer;
  font: inherit;
  transition: background-color var(--ds-transition-duration, 120ms) ease, border-color var(--ds-transition-duration, 120ms) ease;
}

@media (hover: hover) {
  .agy-acp-model-option:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.agy-acp-model-option[aria-checked="true"] {
  background: var(--dsw-alias-appearance-selected-fill, var(--dsw-alias-interactive-bg-active));
  border-color: var(--dsw-alias-appearance-selected-border, var(--dsw-alias-border-selected, var(--dsw-alias-border-l3)));
}

.agy-acp-model-option-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 1px;
}

.agy-acp-model-option-name {
  font-size: 13px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agy-acp-model-option-desc {
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
  line-height: 1.35;
}

.agy-acp-model-option-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.agy-acp-model-ctx {
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary));
}

.agy-acp-model-check {
  color: var(--dsw-alias-link);
  font-weight: 500;
}

.agy-acp-model-effort-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 2px 2px;
  border-top: 1px solid var(--dsw-alias-border-l2);
}

.agy-acp-model-section-label {
  font-size: 11px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}

.agy-acp-model-efforts {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.agy-acp-model-effort-chip {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--agy-control-border, var(--dsw-alias-border-l3, var(--dsw-alias-border-l2)));
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font: 500 11.5px/1.2 var(--dsw-font-family, system-ui, sans-serif);
  cursor: pointer;
  transition: background-color var(--ds-transition-duration, 120ms) ease, color var(--ds-transition-duration, 120ms) ease;
}

@media (hover: hover) {
  .agy-acp-model-effort-chip:hover:not(:disabled):not([aria-checked="true"]) {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}

.agy-acp-model-effort-chip[aria-checked="true"] {
  background: var(--dsw-alias-button-info-fill, var(--dsw-alias-link));
  border-color: var(--dsw-alias-button-info-fill, var(--dsw-alias-link));
  color: var(--dsw-alias-label-on-color, #ffffff);
}

.agy-acp-model-empty {
  padding: 10px 8px;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}

.agy-acp-model-error {
  padding: 4px 6px 2px;
  font-size: 11.5px;
  color: var(--dsw-alias-state-error-primary);
}

html[data-agy-static="true"] .agy-acp-model-trigger,
html[data-agy-static="true"] .agy-acp-model-chevron,
html[data-agy-static="true"] .agy-acp-model-option,
html[data-agy-static="true"] .agy-acp-model-effort-chip {
  transition: none !important;
}

@media (prefers-reduced-motion: reduce) {
  .agy-acp-model-trigger,
  .agy-acp-model-chevron,
  .agy-acp-model-option,
  .agy-acp-model-effort-chip {
    transition: none;
  }
}
`
