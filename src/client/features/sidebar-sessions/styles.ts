export const sidebarSessionsCss = `
.agy-acp-row-engine {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex: none;
  opacity: .92;
}
.agy-acp-row-engine[data-session-engine="dsh"] {
  opacity: .76;
}
.agy-acp-row-engine-marker {
  display: none !important;
}
.agy-acp-row-hover-engine {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  line-height: 1.3;
  color: var(--dsw-alias-label-secondary);
}

/* Engine-synced sidebar session filtering (preserves blank New Session rows and currently selected row). */
html[data-agy-engine="agy-acp"][data-agy-filter-sidebar="true"] [data-row-key^="session:"]:not([aria-selected="true"]):has([data-session-engine="dsh"]) {
  display: none !important;
}
html[data-agy-engine="dsh"][data-agy-filter-sidebar="true"] [data-row-key^="session:"]:not([aria-selected="true"]):has([data-session-engine="agy-acp"]) {
  display: none !important;
}
`
