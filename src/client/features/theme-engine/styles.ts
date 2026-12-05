export const themeCss = `
.agy-acp-theme-trigger, .agy-acp-theme-option {
  display: flex; align-items: center; gap: 7px; padding: 5px 6px;
  border: 0; border-radius: 7px; corner-shape: round; background: transparent;
  color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer;
}
.agy-acp-theme-trigger { min-width: 0; font-size: 11px; font-weight: 600; }
.agy-acp-theme-short { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.agy-acp-theme-trigger:hover, .agy-acp-theme-option:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.agy-acp-theme-option[aria-pressed="true"] { background: var(--dsw-alias-interactive-bg-active); }
.agy-acp-theme-option:disabled { cursor: default; }
.agy-acp-theme-swatch {
  display: inline-block; width: 10px; height: 10px; flex: none;
  border-radius: 999px; corner-shape: round;
  background: var(--dsw-alias-label-tertiary); box-shadow: inset 0 0 0 1px #182c4a38;
}
.agy-acp-theme-swatch[data-theme="gemini-optical"] { background: linear-gradient(135deg, #2b68ec, #54e5fa); }
.agy-acp-theme-swatch[data-theme="prism-titanium"] { background: linear-gradient(135deg, #a6bfd7, #566781); }
.agy-acp-theme-swatch[data-theme="editorial-warm"] { background: linear-gradient(135deg, #e7b78f, #a53f20); }
.agy-acp-theme-popover {
  box-sizing: border-box; position: fixed; inset: auto; margin: 0; overflow: auto;
  width: min(238px, calc(100vw - 16px)); padding: 7px;
  border: 1px solid var(--dsw-alias-border-l3); border-radius: 12px; corner-shape: round;
  background: var(--dsw-alias-card-fill); color: var(--dsw-alias-label-primary);
  box-shadow: 0 12px 32px rgba(8, 15, 36, .15);
  font: 13px/1.4 system-ui, sans-serif;
}
.agy-acp-theme-popover:popover-open { display: grid; gap: 3px; }
.agy-acp-theme-heading {
  padding: 2px 6px 5px; color: var(--dsw-alias-label-secondary);
  font-weight: 650; font-size: 11px; letter-spacing: .035em;
}
.agy-acp-theme-option { text-align: start; }
.agy-acp-theme-check { color: var(--dsw-alias-link); margin-inline-start: auto; }
.agy-acp-theme-link {
  display: flex; align-items: center; gap: 6px; margin-top: 4px; padding: 8px 4px 4px;
  border-top: 1px solid var(--dsw-alias-border-l2); font-size: 12px;
}
.agy-acp-theme-link input, .agy-acp-theme-settings input { accent-color: var(--dsw-alias-link); }
.agy-acp-theme-settings {
  display: grid; gap: 8px; padding-block: 10px;
  color: var(--dsw-alias-label-primary); font-size: 13px;
}
.agy-acp-theme-settings label {
  display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;
  color: var(--dsw-alias-label-secondary);
}
.agy-acp-theme-settings select {
  color: var(--dsw-alias-label-primary); font: inherit; padding: 4px 6px;
  background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l3);
  border-radius: 6px; corner-shape: round; max-width: 100%;
}
.agy-acp-error { color: var(--dsw-alias-state-error-primary); font: 12px/1.4 system-ui, sans-serif; overflow-wrap: anywhere; }
`
