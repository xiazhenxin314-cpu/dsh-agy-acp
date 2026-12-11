export const settingsPanelCss = `
.agy-acp-general-row {
  display: flex; align-items: center; justify-content: space-between; gap: 16px;
  padding-block: 6px; color: var(--dsw-alias-label-primary); font-size: 13px;
}
.agy-acp-general-copy { display: grid; gap: 2px; min-width: 0; }
.agy-acp-general-title { font-weight: 500; color: var(--dsw-alias-label-primary); }
.agy-acp-general-hint { font-size: 12px; line-height: 17px; color: var(--dsw-alias-label-tertiary); }
.agy-acp-settings {
  box-sizing: border-box; width: 100%; padding: 8px 0;
  display: grid; gap: 16px; color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family, inherit); font-size: 13px; line-height: 1.5;
}
.agy-acp-settings-header { display: grid; gap: 4px; }
.agy-acp-settings-title { margin: 0; font-size: 16px; font-weight: 500; line-height: 24px; color: var(--dsw-alias-label-primary); }
.agy-acp-settings-subtitle { margin: 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-tertiary); }
.agy-acp-settings-tabs {
  display: inline-flex; align-items: center; gap: 4px; padding: 3px; max-width: 100%;
  border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1);
}
.agy-acp-settings-tab {
  display: inline-flex; align-items: center; gap: 6px; padding: 6px 14px;
  border: 0; border-radius: 999px; background: transparent; cursor: pointer;
  color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; line-height: 18px;
}
.agy-acp-settings-tab:hover { color: var(--dsw-alias-label-primary); }
.agy-acp-settings-tab[data-active="true"] {
  background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-primary); font-weight: 500;
}
.agy-acp-settings-tab:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 2px; }
.agy-acp-settings-tabpanel, .agy-acp-theme-panel { display: grid; gap: 16px; }
.agy-acp-settings-card {
  display: grid; gap: 14px; padding: 16px 18px;
  background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-1));
  border: 0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2));
  border-radius: var(--dsw-radius-xl, 12px); corner-shape: round;
}
.agy-acp-settings-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: nowrap; }
.agy-acp-settings-card-title-group { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; flex: 1 1 auto; min-width: 0; }
.agy-acp-settings-card-title { margin: 0; font-size: 14px; font-weight: 500; line-height: 20px; color: var(--dsw-alias-label-primary); }
.agy-acp-account-identity { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: -6px; }
.agy-acp-settings-actions { display: inline-flex; align-items: center; gap: 8px; flex: none; flex-wrap: nowrap; }
.agy-acp-pill {
  display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 8px;
  border-radius: 999px; corner-shape: round; font-size: 11.5px; font-weight: 500; line-height: 1; white-space: nowrap;
}
.agy-acp-pill[data-tone="success"] { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 13%, transparent); color: var(--dsw-alias-state-success-primary); }
.agy-acp-pill[data-tone="warn"] { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent); color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary)); }
.agy-acp-pill[data-tone="info"] { background: color-mix(in srgb, var(--dsw-alias-link) 12%, transparent); color: var(--dsw-alias-link); }
.agy-acp-pill[data-tone="muted"] { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.agy-acp-pill[data-tone="danger"] { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 13%, transparent); color: var(--dsw-alias-state-error-primary); }
.agy-acp-pill-dot { width: 6px; height: 6px; border-radius: 999px; corner-shape: round; background: currentColor; flex: none; }
.agy-acp-btn {
  box-sizing: border-box; height: 30px; padding: 0 12px; border-radius: 8px; corner-shape: round;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  font: inherit; font-weight: 500; font-size: 12.5px; line-height: 1; text-decoration: none; white-space: nowrap; cursor: pointer;
  transition: background var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1)), border-color var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1)), opacity var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1));
}
.agy-acp-btn-sm { height: 28px; padding: 0 10px; font-size: 12px; }
.agy-acp-readonly-value { display: inline-flex; align-items: center; gap: 8px; }
.agy-acp-btn[data-variant="primary"] { border: 0; background: var(--dsw-alias-button-info-fill); color: var(--dsw-alias-label-on-color, #ffffff); }
.agy-acp-btn[data-variant="secondary"] { border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
.agy-acp-btn[data-variant="danger"] {
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
  color: var(--dsw-alias-state-error-primary);
}
@media (hover: hover) {
  .agy-acp-btn[data-variant="primary"]:hover:not(:disabled) { background: var(--dsw-alias-button-info-hover); }
  .agy-acp-btn[data-variant="secondary"]:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
  .agy-acp-btn[data-variant="danger"]:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, transparent); }
}
.agy-acp-btn:disabled { opacity: .55; cursor: default; }
.agy-acp-btn:focus-visible, .agy-acp-settings-select:focus-visible,
.agy-acp-settings-input:focus-visible, .agy-acp-switch-input:focus-visible + .agy-acp-switch-track {
  outline: 2px solid var(--dsw-alias-link); outline-offset: 2px;
}
.agy-acp-settings-rows { display: grid; gap: 12px; }
.agy-acp-settings-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; transition: opacity var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1)); }
.agy-acp-settings-row[data-disabled="true"] { opacity: .48; }
.agy-acp-settings-row[data-disabled="true"] .agy-acp-settings-label { color: var(--dsw-alias-label-tertiary); }
.agy-acp-settings-row + .agy-acp-settings-row,
.agy-acp-settings-divider { padding-top: 12px; border-top: 1px solid var(--dsw-alias-border-l1); }
.agy-acp-settings-copy { display: grid; gap: 3px; min-width: 0; flex: 1 1 auto; }
.agy-acp-settings-label-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.agy-acp-settings-label { font-size: 13px; font-weight: 500; line-height: 18px; color: var(--dsw-alias-label-primary); }
.agy-acp-settings-desc { font-size: 12px; line-height: 17px; color: var(--dsw-alias-label-tertiary); }
.agy-acp-settings-control { flex: none; display: inline-flex; align-items: center; gap: 8px; }
.agy-acp-settings-select, .agy-acp-settings-input {
  box-sizing: border-box; height: 30px; padding: 0 10px;
  border: 1px solid var(--agy-control-border, var(--dsw-alias-border-l4, var(--dsw-alias-label-tertiary))); border-radius: 8px; corner-shape: round;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 12.5px; max-width: 100%;
}
.agy-acp-settings-input-remark { width: min(300px, 54vw); }
.agy-acp-settings-input-hero { width: min(240px, 46vw); }
.agy-acp-settings-input-callback { flex: 1 1 240px; min-width: 0; }
.agy-acp-switch { position: relative; display: inline-flex; align-items: center; cursor: pointer; }
.agy-acp-switch-input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: pointer; }
.agy-acp-switch-input:disabled { cursor: default; }
.agy-acp-switch-track {
  position: relative; display: inline-block; width: 36px; height: 20px;
  border-radius: 999px; corner-shape: round; background: var(--dsw-alias-bg-layer-3);
  box-shadow: inset 0 0 0 1.5px var(--agy-control-border, var(--dsw-alias-border-l4, var(--dsw-alias-label-tertiary)));
  transition: background var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1)), box-shadow var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1));
}
.agy-acp-switch-thumb {
  position: absolute; top: 2px; left: 2px; width: 16px; height: 16px;
  border-radius: 999px; corner-shape: round; background: var(--dsw-alias-switch-thumb, #ffffff);
  box-shadow: 0 0 0 1px var(--agy-control-border, var(--dsw-alias-border-l4, rgba(15, 23, 42, .38))), 0 1px 2.5px rgba(8, 15, 36, .3); transition: transform var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1));
}
.agy-acp-switch-input:checked + .agy-acp-switch-track { background: var(--dsw-alias-button-info-fill); box-shadow: none; }
.agy-acp-switch-input:checked + .agy-acp-switch-track .agy-acp-switch-thumb { transform: translateX(16px); box-shadow: 0 1px 2.5px rgba(8, 15, 36, .3); }
.agy-acp-switch-input:disabled + .agy-acp-switch-track { opacity: .55; }
.agy-acp-quota-section { display: grid; gap: 10px; }
.agy-acp-quota-title { font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
.agy-acp-quota-groups { display: grid; gap: 12px; }
.agy-acp-quota-group {
  display: grid; gap: 8px; padding: 11px 12px; background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; corner-shape: round;
}
.agy-acp-quota-group-name { font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
.agy-acp-quota-list { display: grid; gap: 9px; }
.agy-acp-quota-item { display: grid; gap: 5px; }
.agy-acp-quota-meta { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.agy-acp-quota-name { font-size: 12.5px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.agy-acp-quota-numbers { display: inline-flex; align-items: baseline; gap: 8px; font-size: 12px; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); }
.agy-acp-quota-reset { color: var(--dsw-alias-label-tertiary); }
.agy-acp-quota-bar { height: 6px; width: 100%; border-radius: 999px; corner-shape: round; background: var(--dsw-alias-bg-layer-3); overflow: hidden; }
.agy-acp-quota-fill { height: 100%; border-radius: 999px; corner-shape: round; background: var(--dsw-alias-state-business-primary); transition: width var(--ds-transition-duration, 200ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1)); }
.agy-acp-quota-fill[data-level="warn"] { background: var(--dsw-alias-state-warn-primary); }
.agy-acp-quota-fill[data-level="low"] { background: var(--dsw-alias-state-error-primary); }
.agy-acp-auth-drawer {
  display: grid; gap: 10px; padding: 12px 14px; background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; corner-shape: round;
}
.agy-acp-auth-drawer-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.agy-acp-callback-form { display: grid; gap: 6px; }
.agy-acp-callback-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.agy-acp-banner-warn, .agy-acp-banner-error { padding: 8px 11px; border-radius: 8px; corner-shape: round; font-size: 12px; line-height: 17px; }
.agy-acp-banner-warn { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent); color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary)); }
.agy-acp-banner-error { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 11%, transparent); color: var(--dsw-alias-state-error-primary); }
.agy-acp-settings-empty { margin: 0; font-size: 12.5px; color: var(--dsw-alias-label-tertiary); }
@media (max-width: 560px) {
  .agy-acp-settings { padding-block: 8px; }
  .agy-acp-settings-card-head { flex-wrap: wrap; }
  .agy-acp-settings-actions { flex-wrap: wrap; }
  .agy-acp-settings-row, .agy-acp-general-row { flex-direction: column; align-items: flex-start; gap: 10px; }
  .agy-acp-settings-input-remark, .agy-acp-settings-input-hero { width: 100%; }
}
html[data-agy-static="true"] .agy-acp-btn,
html[data-agy-static="true"] .agy-acp-settings-row,
html[data-agy-static="true"] .agy-acp-switch-track,
html[data-agy-static="true"] .agy-acp-switch-thumb,
html[data-agy-static="true"] .agy-acp-quota-fill {
  transition: none !important;
}
@media (prefers-reduced-motion: reduce) {
  .agy-acp-btn, .agy-acp-settings-row, .agy-acp-switch-track, .agy-acp-switch-thumb, .agy-acp-quota-fill { transition: none; }
}
`
