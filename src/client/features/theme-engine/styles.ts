export const themeCss = `
.agy-acp-theme-trigger, .agy-acp-theme-option {
  display: flex; align-items: center; gap: 7px; padding: 5px 6px;
  border: 0; border-radius: 7px; corner-shape: round; background: transparent;
  color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer;
  transition: background-color var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1)),
    color var(--ds-transition-duration, 150ms) var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1));
}
.agy-acp-theme-trigger { min-width: 0; font-size: 11px; font-weight: 500; }
.agy-acp-theme-short { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
@media (hover: hover) {
  .agy-acp-theme-trigger:hover, .agy-acp-theme-option:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
.agy-acp-theme-option[aria-checked="true"] { background: var(--dsw-alias-interactive-bg-active); }
.agy-acp-theme-option:disabled { cursor: default; opacity: .6; }
.agy-acp-theme-swatch {
  display: inline-block; width: 10px; height: 10px; flex: none;
  border-radius: 999px; corner-shape: round;
  background: var(--dsw-alias-label-tertiary);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3);
}
.agy-acp-theme-swatch[data-theme="gemini-optical"] { background: linear-gradient(135deg, #2b68ec, #008da6); }
.agy-acp-theme-swatch[data-theme="prism-titanium"] { background: linear-gradient(135deg, #566781, #90a6be); }
.agy-acp-theme-swatch[data-theme="editorial-warm"] { background: linear-gradient(135deg, #a53f20, #c97a3e); }
.agy-acp-theme-trigger .agy-acp-theme-swatch:not([data-theme="dsh-native"]) {
  background: linear-gradient(135deg, var(--agy-swatch-start, var(--dsw-alias-label-tertiary)), var(--agy-swatch-end, var(--dsw-alias-label-secondary)));
}
.agy-acp-theme-popover {
  box-sizing: border-box; position: fixed; inset: auto; margin: 0; overflow: auto;
  width: min(238px, calc(100vw - 16px)); padding: 7px;
  border: 1px solid var(--agy-control-border, var(--dsw-alias-border-l4)); border-radius: 12px; corner-shape: round;
  background: var(--dsw-alias-bg-overlay); color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(8, 15, 36, .15));
  font: 400 13px/1.4 var(--dsw-font-family, system-ui, sans-serif);
}
.agy-acp-theme-popover:popover-open { display: grid; gap: 3px; }
.agy-acp-theme-heading {
  display: flex; align-items: center; gap: 6px;
  padding: 3px 6px 5px; color: var(--dsw-alias-label-secondary);
  font-weight: 500; font-size: 11px; letter-spacing: .02em;
}
.agy-acp-theme-option { text-align: start; font-weight: 400; }
.agy-acp-theme-check { color: var(--dsw-alias-link); margin-inline-start: auto; }
.agy-acp-theme-foot {
  margin-top: 4px; padding: 6px 6px 2px;
  border-top: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 1.35;
}
.agy-acp-theme-settings {
  display: grid; gap: 8px; padding-block: 10px;
  color: var(--dsw-alias-label-primary); font-size: 13px;
}
.agy-acp-theme-settings label {
  display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;
  color: var(--dsw-alias-label-secondary);
}
.agy-acp-theme-settings select,
.agy-acp-theme-reset {
  color: var(--dsw-alias-label-primary); font: inherit; font-weight: 500; padding: 4px 8px;
  background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--agy-control-border, var(--dsw-alias-border-l4));
  border-radius: 6px; corner-shape: round; max-width: 100%;
}
.agy-acp-theme-reset { justify-self: start; cursor: pointer; }
.agy-acp-theme-reset:disabled { opacity: .55; cursor: default; }
.agy-acp-theme-reset-hint { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 1.4; }
.agy-acp-error { color: var(--dsw-alias-state-error-primary); font: 12px/1.4 var(--dsw-font-family, system-ui, sans-serif); overflow-wrap: anywhere; }
@media (prefers-reduced-motion: reduce) {
  .agy-acp-theme-trigger, .agy-acp-theme-option { transition: none; }
}
html[data-agy-static="true"] .agy-acp-theme-trigger,
html[data-agy-static="true"] .agy-acp-theme-option { transition: none; }
.agy-acp-theme-preview-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px;
}
.agy-acp-theme-preview-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 8px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  text-align: left;
  cursor: pointer;
  font: inherit;
  transition: border-color 150ms ease, background-color 150ms ease;
}
.agy-acp-theme-preview-card[data-selected="true"] {
  border-color: var(--dsw-alias-border-selected, var(--dsw-alias-link));
  background: var(--dsw-alias-appearance-selected-fill, var(--dsw-alias-bg-layer-2));
}
.agy-acp-theme-preview-bar {
  display: block;
  width: 100%;
  height: 28px;
  border-radius: 6px;
  background: linear-gradient(110deg, var(--dsw-alias-bg-layer-2), var(--dsw-alias-bg-layer-3));
  border: 1px solid var(--dsw-alias-border-l2);
}
.agy-acp-theme-preview-bar[data-theme="gemini-optical"] {
  background: linear-gradient(110deg, #1d4ed8 0%, #3186ff 38%, #7c3aed 72%, #db2777 100%);
}
.agy-acp-theme-preview-bar[data-theme="prism-titanium"] {
  background: linear-gradient(110deg, #1e293b 0%, #475569 40%, #38bdf8 76%, #818cf8 100%);
}
.agy-acp-theme-preview-bar[data-theme="editorial-warm"] {
  background: linear-gradient(110deg, #9a3412 0%, #ea580c 40%, #d97706 74%, #f472b6 100%);
}
.agy-acp-theme-preview-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
}
.agy-acp-theme-preview-name { font-weight: 500; }
.agy-acp-theme-preview-active { font-size: 11px; color: var(--dsw-alias-link); }
.agy-acp-ascii-preview {
  position: relative;
  width: 100%;
  height: 116px;
  border-radius: 12px;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  display: flex;
  align-items: flex-end;
  justify-content: flex-start;
  padding: 8px 10px;
}
.agy-acp-ascii-preview[data-disabled="true"] { opacity: .6; }
.agy-acp-ascii-preview-label {
  position: relative;
  z-index: 2;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  padding: 2px 8px;
}
.agy-acp-seg-group {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 6px;
}
.agy-acp-seg-btn {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  padding: 4px 9px;
  border-radius: 7px;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}
.agy-acp-seg-btn[data-active="true"] {
  border-color: var(--dsw-alias-border-selected, var(--dsw-alias-link));
  background: var(--dsw-alias-appearance-selected-fill, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-label-primary);
}
.agy-acp-seg-btn:disabled { opacity: .5; cursor: default; }
.agy-acp-theme-preview-card:focus-visible,
.agy-acp-seg-btn:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-link));
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .agy-acp-theme-preview-card, .agy-acp-seg-btn { transition: none; }
}
html[data-agy-static="true"] .agy-acp-theme-preview-card,
html[data-agy-static="true"] .agy-acp-seg-btn { transition: none; }
`
