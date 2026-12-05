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
  transition:
    background var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1)),
    border-color var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1)),
    color var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1)),
    opacity var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1));
}
@media (hover: hover) {
  .agy-acp-hero-cordis:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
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
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-link, currentColor));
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
  transition:
    background var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1)),
    box-shadow var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1));
}
.agy-acp-hero-cordis[data-active="true"] .agy-acp-hero-cordis-track {
  background: linear-gradient(125deg, #1d5fd6, #0ea5e9 60%, #22d3ee);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .32), 0 0 8px -1px rgba(14, 165, 233, .42);
}
html[data-agy-scheme="dark"] .agy-acp-hero-cordis[data-active="true"] .agy-acp-hero-cordis-track {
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
  background: var(--dsw-alias-switch-thumb, #ffffff);
  box-shadow: 0 1px 2px rgba(8, 15, 36, .34);
  transition: transform var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1));
}
.agy-acp-hero-cordis[data-active="true"] .agy-acp-hero-cordis-thumb {
  transform: translateX(12px);
}
html[data-agy-static="true"] .agy-acp-hero-cordis,
html[data-agy-static="true"] .agy-acp-hero-cordis-track,
html[data-agy-static="true"] .agy-acp-hero-cordis-thumb {
  transition: none !important;
}
html[data-agy-static="true"] .agy-acp-hero-cordis[data-active="true"] .agy-acp-hero-cordis-track {
  background: var(--dsw-alias-button-info-fill, var(--dsw-alias-link, currentColor));
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3, var(--dsw-alias-border-l2));
}
@media (prefers-reduced-motion: reduce), (prefers-contrast: more), (forced-colors: active) {
  .agy-acp-hero-cordis, .agy-acp-hero-cordis-track, .agy-acp-hero-cordis-thumb {
    transition: none !important;
  }
}
@media (prefers-contrast: more), (forced-colors: active) {
  .agy-acp-hero-cordis:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
    box-shadow: none;
  }
  .agy-acp-hero-cordis[data-active="true"] .agy-acp-hero-cordis-track {
    background: var(--dsw-alias-button-info-fill, Highlight);
    box-shadow: inset 0 0 0 1px currentColor;
  }
  .agy-acp-hero-cordis-thumb {
    border: 1px solid currentColor;
    box-shadow: none;
  }
}
`
