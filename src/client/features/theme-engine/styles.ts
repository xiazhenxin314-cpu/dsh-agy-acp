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
`
