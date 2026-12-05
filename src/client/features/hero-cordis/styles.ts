export const heroCordisCss = `
.agy-acp-hero-cordis {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 28px;
  padding: 0 8px 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  corner-shape: round;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font: 500 12.5px/1 system-ui, -apple-system, sans-serif;
  white-space: nowrap;
  cursor: pointer;
  transition: background 180ms cubic-bezier(.22, 1, .36, 1),
    border-color 180ms cubic-bezier(.22, 1, .36, 1),
    color 180ms cubic-bezier(.22, 1, .36, 1),
    opacity 180ms cubic-bezier(.22, 1, .36, 1);
}
.agy-acp-hero-cordis:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.agy-acp-hero-cordis[data-active="true"] {
  border-color: color-mix(in srgb, var(--dsw-alias-link) 38%, var(--dsw-alias-border-l2));
  background: color-mix(in srgb, var(--dsw-alias-link) 8%, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
}
.agy-acp-hero-cordis[data-problem="true"] {
  border-color: var(--dsw-alias-state-error-primary);
}
.agy-acp-hero-cordis:disabled {
  opacity: .7;
  cursor: default;
}
.agy-acp-hero-cordis:focus-visible {
  outline: 2px solid var(--dsw-alias-link);
  outline-offset: 2px;
}
.agy-acp-hero-cordis-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.agy-acp-hero-cordis-track {
  position: relative;
  display: inline-block;
  width: 26px;
  height: 14px;
  flex: none;
  border-radius: 999px;
  corner-shape: round;
  background: var(--dsw-alias-bg-layer-3);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2);
  transition: background 200ms cubic-bezier(.22, 1, .36, 1), box-shadow 200ms cubic-bezier(.22, 1, .36, 1);
}
.agy-acp-hero-cordis[data-active="true"] .agy-acp-hero-cordis-track {
  background: linear-gradient(125deg, #1d5fd6, #0ea5e9 60%, #22d3ee);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .32), 0 0 8px -1px rgba(14, 165, 233, .42);
}
body[data-ds-dark-theme] .agy-acp-hero-cordis[data-active="true"] .agy-acp-hero-cordis-track {
  background: linear-gradient(125deg, #2563eb, #38bdf8 60%, #67e8f9);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .3), 0 0 10px -1px rgba(56, 189, 248, .5);
}
.agy-acp-hero-cordis-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 10px;
  height: 10px;
  border-radius: 999px;
  corner-shape: round;
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(8, 15, 36, .34);
  transition: transform 200ms cubic-bezier(.22, 1, .36, 1);
}
.agy-acp-hero-cordis[data-active="true"] .agy-acp-hero-cordis-thumb {
  transform: translateX(12px);
}
@media (prefers-reduced-motion: reduce) {
  .agy-acp-hero-cordis, .agy-acp-hero-cordis-track, .agy-acp-hero-cordis-thumb {
    transition: none;
  }
}
`
