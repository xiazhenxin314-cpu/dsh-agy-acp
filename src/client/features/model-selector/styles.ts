/**
 * Model selector isolation (`[data-model-menu]`), stock `ModelSelect` hiding in Antigravity mode,
 * and native-parity `.agy-acp-model-picker` trigger + two-level `MenuSurface` styling.
 *
 * @module client/features/model-selector/styles
 */
export const modelSelectorCss = `
/*
 * Stock composer model menu [data-model-menu]: never offer the other engine's
 * model rows. The /model slash popup is a separate surface that CSS cannot
 * govern, so nothing is registered for it: the Host refuses DSH selectModel on
 * AGY sessions (session/model-unavailable) and the AGY picker is the only model
 * entry this plugin offers.
 */
html[data-agy-engine="agy-acp"] [data-model-menu] [role="menuitemradio"]:has([data-provider-id]:not([data-provider-id="agy-acp"])) {
  display: none !important;
}
html[data-agy-engine="agy-acp"] [data-model-menu] [data-slot="conversation.input.model.options"] {
  display: none !important;
}

html:not([data-agy-engine="agy-acp"]) [data-model-menu] [role="menuitemradio"]:has([data-provider-id="agy-acp"]) {
  display: none !important;
}

/*
 * Hide the stock DSH model seat while this session runs Antigravity.
 * The two selectors stay split on purpose: a browser without :has() discards a
 * whole selector list, so the plain rule must survive on its own and keep the
 * seat hidden on those engines.
 */
html[data-agy-engine="agy-acp"] [data-slot="conversation.input.model"] {
  display: none !important;
}
[data-slot="conversation.input.right"]:has([data-agy-model-picker]) ~ [data-slot="conversation.input.model"] {
  display: none !important;
}

/*
 * DSH paints its own overlays (stat dialog, context meter, approval panel) at a
 * literal 1100 with no shared z-index token, so the menu declares the same
 * layer here. It is portaled to the document body, which paints after those
 * nodes, so equal stacking still resolves in the picker's favour.
 */
.agy-acp-model-picker {
  --agy-acp-popover-z: 1100;
  position: relative;
  display: inline-flex;
  align-items: center;
  min-width: 0;
}

.agy-acp-model-trigger {
  anchor-name: var(--agy-model-anchor);
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 360px;
  height: 28px;
  padding: 0 4px 0 8px;
  border: none;
  border-radius: var(--dsw-radius-sm, 6px);
  outline: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: 400 13px/20px var(--dsw-font-family, system-ui, sans-serif);
  cursor: pointer;
}

@media (hover: hover) {
  .agy-acp-model-trigger:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.agy-acp-model-trigger:focus-visible:not([data-selection-focus]) {
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb));
}

.agy-acp-model-trigger:disabled {
  color: var(--dsw-alias-label-dimmed, var(--dsw-alias-label-tertiary));
  cursor: default;
}

.agy-acp-model-trigger-icon {
  flex: 0 0 auto;
}

.agy-acp-model-trigger-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 400;
}

.agy-acp-model-trigger-effort {
  flex-shrink: 1000;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary));
}

.agy-acp-model-chevron {
  flex: 0 0 auto;
  color: var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary));
  transition: transform 120ms ease;
}

.agy-acp-model-trigger[aria-expanded="true"] .agy-acp-model-chevron {
  transform: rotate(180deg);
}

.agy-acp-model-spinner {
  flex: 0 0 auto;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 1.5px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.35));
  border-top-color: var(--dsw-alias-label-secondary);
  animation: agy-acp-model-spin 700ms linear infinite;
}

@keyframes agy-acp-model-spin {
  to { transform: rotate(360deg); }
}

/* Native MenuSurface + ModelSelect dropdown geometry and material. */
.agy-acp-model-menu {
  box-sizing: border-box;
  position: fixed;
  isolation: isolate;
  left: var(--agy-menu-fallback-left, 12px);
  top: var(--agy-menu-fallback-top, auto);
  bottom: var(--agy-menu-fallback-bottom, 56px);
  margin: 0;
  z-index: var(--agy-acp-popover-z, 1100);
  display: flex;
  flex-direction: column;
  width: fit-content;
  height: fit-content;
  min-width: min(240px, calc(100vw - 24px));
  max-width: min(420px, calc(100vw - 24px));
  max-height: min(360px, calc(100dvh - 96px));
  overflow: hidden;
  padding: 4px;
  border: 0;
  border-radius: var(--dsw-radius-lg, 12px);
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(8, 15, 36, 0.18));
  color: var(--dsw-alias-label-primary);
  font: 400 13px/20px var(--dsw-font-family, system-ui, sans-serif);
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}

@supports (position-anchor: --a) {
  .agy-acp-model-menu {
    position-anchor: var(--agy-model-anchor);
    top: max(12px, var(--dsh-frame-overlay-top, 12px));
    left: 12px;
    right: anchor(right);
    bottom: calc(anchor(top) + 8px);
    align-self: safe end;
    justify-self: safe end;
  }
}

.agy-acp-model-menu--root {
  width: min(240px, calc(100vw - 24px));
}

.agy-acp-model-menu-material {
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  background: var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1)));
  pointer-events: none;
}

/* Segmented AGY / DSH model source tabs. */
.agy-acp-model-source-tabs {
  box-sizing: border-box;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 2px;
  flex-shrink: 0;
  margin: 2px 2px 4px;
  padding: 2px;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.1));
}

.agy-acp-model-source-tab {
  appearance: none;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 24px;
  padding: 0 10px;
  border: none;
  border-radius: calc(var(--dsw-radius-md, 8px) - 2px);
  outline: none;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font: 500 12px/16px var(--dsw-font-family, system-ui, sans-serif);
  letter-spacing: 0.01em;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, box-shadow 120ms ease;
}

.agy-acp-model-source-tab[data-active="true"],
.agy-acp-model-source-tab[aria-selected="true"] {
  background: var(--dsw-alias-bg-elevated, #ffffff);
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

@media (hover: hover) {
  .agy-acp-model-source-tab:hover:not(:disabled):not([aria-selected="true"]) {
    color: var(--dsw-alias-label-primary);
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.agy-acp-model-source-tab:focus-visible {
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb));
}

.agy-acp-model-source-tab:disabled {
  opacity: 0.55;
  cursor: default;
}

/* Two-level root cells (1:1 with DSH ModelSelect.module.css .cell). */
.agy-acp-model-cell {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 6px;
  width: auto;
  min-width: 100%;
  height: 34px;
  padding: 0 8px;
  border: none;
  border-radius: var(--dsw-radius-md, 8px);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  font-weight: 400;
  cursor: pointer;
  text-align: left;
  outline: none;
}

.agy-acp-model-cell:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover);
}

@media (hover: hover) {
  .agy-acp-model-cell:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.agy-acp-model-cell:disabled {
  color: var(--dsw-alias-label-dimmed, var(--dsw-alias-label-tertiary));
  cursor: default;
}

.agy-acp-model-cell-label {
  flex: 0 0 auto;
  white-space: nowrap;
}

.agy-acp-model-cell-value {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: right;
  color: var(--dsw-alias-label-tertiary);
}

.agy-acp-model-cell-chevron {
  flex: 0 0 auto;
  width: 12px;
  height: 12px;
  color: var(--dsw-alias-label-tertiary);
}

/* Borderless search input (1:1 with ModelSelect.module.css .searchRow). */
.agy-acp-model-search-row {
  position: relative;
  flex-shrink: 0;
  margin: 2px 0 3px;
}

.agy-acp-model-search {
  box-sizing: border-box;
  display: flex;
  width: 100%;
  height: auto;
  padding: 5px 7px;
  border: 0 solid transparent;
  border-radius: var(--dsw-radius-md, 8px);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: 400 12px/normal var(--dsw-font-family, system-ui, sans-serif);
  outline: none;
}

.agy-acp-model-search--with-query {
  padding-right: 34px;
}

@media (pointer: coarse) {
  .agy-acp-model-search {
    font-size: 16px;
  }
}

.agy-acp-model-search::placeholder {
  color: var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary));
}

.agy-acp-model-search-clear {
  position: absolute;
  top: 50%;
  right: 4px;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}

.agy-acp-model-search-clear:focus-visible {
  outline: none;
  background: var(--dsw-alias-interactive-bg-hover);
}

@media (hover: hover) {
  .agy-acp-model-search-clear:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

/* Grouped list & headings (1:1 with MenuGroup.module.css + ModelSelect.module.css). */
.agy-acp-model-groups {
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
}

.agy-acp-model-group {
  position: relative;
}

.agy-acp-model-group + .agy-acp-model-group {
  margin-top: 3px;
}

.agy-acp-model-group-heading {
  position: sticky;
  top: 0;
  z-index: 1;
  padding: 4px 7px 2px;
  border-radius: var(--dsw-radius-md, 8px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
  font-weight: 500;
}

.agy-acp-model-option {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 6px;
  width: auto;
  min-width: 100%;
  max-width: 100%;
  min-height: 34px;
  padding: 5px 7px;
  border: none;
  border-radius: var(--dsw-radius-md, 8px);
  outline: none;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.agy-acp-model-option:focus-visible,
.agy-acp-model-option[data-highlighted]:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

@media (hover: hover) {
  .agy-acp-model-option:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.agy-acp-model-option:disabled {
  color: var(--dsw-alias-label-dimmed, var(--dsw-alias-label-tertiary));
  cursor: default;
}

.agy-acp-model-option-copy {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.agy-acp-model-option-name {
  overflow: hidden;
  color: inherit;
  font-size: 13px;
  line-height: 18px;
  font-weight: 400;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agy-acp-model-check {
  display: grid;
  place-items: center;
  flex: 0 0 14px;
  color: var(--dsw-alias-label-primary);
}

.agy-acp-model-check svg {
  width: 14px;
  height: 14px;
}

.agy-acp-model-empty {
  padding: 8px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}

.agy-acp-model-error {
  margin-top: 3px;
  padding: 6px 7px;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-interactive-bg-hover-danger, transparent);
  color: var(--dsw-alias-state-error-primary);
  font-size: 11px;
  line-height: 16px;
}

html[data-agy-static="true"] .agy-acp-model-chevron,
html[data-agy-static="true"] .agy-acp-model-spinner,
html[data-agy-static="true"] .agy-acp-model-source-tab {
  transition: none !important;
  animation: none !important;
}

@media (prefers-reduced-motion: reduce) {
  .agy-acp-model-chevron,
  .agy-acp-model-spinner,
  .agy-acp-model-source-tab {
    transition: none;
    animation: none;
  }
}
`
