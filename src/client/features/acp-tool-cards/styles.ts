export const toolCardCss = `
.agy-acp-tool-card {
  display: grid; gap: 6px; padding: 8px 10px; min-width: 0;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; corner-shape: round;
  color: var(--dsw-alias-label-primary); background: var(--dsw-alias-card-fill);
  font-size: 12px; line-height: 1.45;
}
.agy-acp-tool-header { display: flex; align-items: center; gap: 7px; min-width: 0; }
.agy-acp-tool-kind, .agy-acp-tool-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agy-acp-tool-kind {
  max-width: 24%; padding: 2px 6px; text-transform: uppercase; font-size: 10px; letter-spacing: .035em;
  border-radius: 999px; corner-shape: round; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary);
}
.agy-acp-tool-title { font-weight: 500; }
.agy-acp-tool-status {
  margin-inline-start: auto; flex: none; display: flex; align-items: center; gap: 5px;
  color: var(--dsw-alias-label-secondary); font-size: 11px;
}
.agy-acp-tool-status-mark {
  width: 7px; height: 7px; box-sizing: border-box; display: inline-block;
  border-radius: 999px; corner-shape: round; background: var(--dsw-alias-state-success-primary);
}
.agy-acp-tool-card[data-status="failed"] .agy-acp-tool-status { color: var(--dsw-alias-state-error-primary); }
.agy-acp-tool-card[data-status="failed"] .agy-acp-tool-status-mark { background: currentColor; }
.agy-acp-tool-card:is([data-status="pending"], [data-status="in_progress"]) .agy-acp-tool-status-mark {
  width: 9px; height: 9px; border: 1px solid var(--dsw-alias-border-l3); border-top-color: currentColor;
  background: transparent; animation: agy-acp-spin 800ms linear infinite;
}
@keyframes agy-acp-spin { to { transform: rotate(1turn); } }
html[data-agy-static="true"] .agy-acp-tool-status .agy-acp-tool-status-mark { animation: none !important; }
@media (prefers-reduced-motion: reduce) { .agy-acp-tool-status .agy-acp-tool-status-mark { animation: none !important; } }
.agy-acp-tool-paths { display: flex; flex-wrap: wrap; gap: 4px 10px; min-width: 0; }
.agy-acp-tool-path {
  padding: 1px 3px; max-width: 100%; border: 0; background: transparent; color: var(--dsw-alias-link);
  font: inherit; cursor: pointer; text-decoration: underline; overflow-wrap: anywhere; text-align: start;
}
.agy-acp-tool-detail, .agy-acp-tool-command { min-width: 0; }
.agy-acp-tool-detail > summary { cursor: pointer; color: var(--dsw-alias-label-secondary); }
.agy-acp-tool-code {
  margin: 4px 0 0; padding: 6px 9px; max-height: 240px; overflow: auto;
  background: var(--dsw-alias-markdown-code-block); color: var(--dsw-alias-label-primary);
  border-radius: 6px; corner-shape: round;
  font: 11px/1.55 var(--ds-font-family-code, monospace);
}
.agy-acp-tool-cwd, .agy-acp-tool-truncated { color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.agy-acp-tool-diff { padding-inline: 0; }
.agy-acp-tool-diff span { display: block; width: max-content; min-width: 100%; box-sizing: border-box; padding: 0 9px; }
.agy-acp-tool-diff [data-change="added"] {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 13%, transparent);
}
.agy-acp-tool-diff [data-change="removed"] {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 13%, transparent);
}
.agy-acp-tool-diff [data-change="gap"] { color: var(--dsw-alias-label-tertiary); }
.agy-acp-tool-summary {
  display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; min-width: 0;
}
.agy-acp-tool-badge {
  flex: none; padding: 1px 7px; border-radius: 999px; corner-shape: round;
  font-size: 11px; font-weight: 500;
  background: color-mix(in srgb, var(--dsw-alias-link) 12%, transparent);
  color: var(--dsw-alias-link);
}
.agy-acp-tool-summary-text {
  color: var(--dsw-alias-label-secondary); font-size: 11.5px; line-height: 1.45; overflow-wrap: anywhere;
}
.agy-acp-tool-images {
  display: flex; flex-wrap: wrap; gap: 8px; min-width: 0;
}
.agy-acp-tool-thumb-btn {
  padding: 0; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; corner-shape: round;
  background: var(--dsw-alias-bg-layer-2); overflow: hidden; cursor: pointer;
}
.agy-acp-tool-thumb-btn:disabled { cursor: default; }
.agy-acp-tool-thumb-btn:focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; }
.agy-acp-tool-thumb {
  display: block; max-width: 180px; max-height: 128px; object-fit: cover;
}
.agy-acp-tool-resources {
  display: flex; flex-wrap: wrap; gap: 6px; min-width: 0;
}
.agy-acp-tool-resource-chip {
  display: inline-flex; align-items: center; gap: 6px; max-width: 100%;
  padding: 2px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px; corner-shape: round;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-link);
  font: inherit; font-size: 11px; text-decoration: none; cursor: pointer;
}
span.agy-acp-tool-resource-chip { color: var(--dsw-alias-label-secondary); cursor: default; }
.agy-acp-tool-resource-mime {
  color: var(--dsw-alias-label-tertiary); font-size: 10px;
}
`
