export const engineCss = `
.agy-acp-engine-slot { flex: 1 1 auto; min-width: 0; display: grid; gap: 6px; }
.agy-acp-engine-owner { display: flex; gap: 6px; min-width: 0; }
.agy-acp-engine-owner[data-wide="false"] { flex-direction: column; align-items: flex-start; gap: 4px; }
.agy-acp-engine-bar { box-sizing: border-box; display: flex; align-items: center; }
.agy-acp-engine-bar[data-wide="true"] {
  min-width: 0; height: 34px; width: 100%; padding-inline: 6px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; corner-shape: round;
  background: var(--dsw-alias-bg-layer-1); gap: 6px;
}
.agy-acp-engine-switch {
  --agy-acp-track: linear-gradient(125deg, light-dark(#1e3a8a, #11224d), light-dark(#2563eb, #1e40af));
  --agy-acp-glow: inset 0 0 0 .5px light-dark(rgba(195, 218, 255, .45), rgba(147, 197, 253, .32));
  --agy-acp-dot: #3b82f6;
  margin-inline-start: auto; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  padding: 3px 4px; border: 0; border-radius: 8px; corner-shape: round; background: transparent;
  color: var(--dsw-alias-label-primary); font: 500 11px/1 var(--dsw-font-family, system-ui, sans-serif);
  letter-spacing: .03em; cursor: pointer; flex: none;
  transition: background-color var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1)),
    opacity var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1));
}
.agy-acp-engine-switch[data-engine="AGY"] {
  --agy-acp-track: linear-gradient(125deg, light-dark(#0d5bd9, #1d5fd6), light-dark(#0284c7, #38bdf8) 55%, light-dark(#06b6d4, #67e8f9));
  --agy-acp-glow: inset 0 1px 0 light-dark(rgba(231, 252, 255, .45), rgba(255, 255, 255, .28)), 0 1px 6px light-dark(rgba(13, 91, 217, .28), rgba(56, 189, 248, .45));
  --agy-acp-dot: #06b6d4;
}
.agy-acp-engine-track, .agy-acp-engine-thumb, .agy-acp-engine-dot {
  position: relative; display: inline-block; border-radius: 999px; corner-shape: round;
}
.agy-acp-engine-track {
  width: 38px; height: 20px; background: var(--agy-acp-track); box-shadow: var(--agy-acp-glow);
  transition: background var(--ds-transition-duration, 220ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1)),
    box-shadow var(--ds-transition-duration, 220ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1)),
    opacity var(--ds-transition-duration, 220ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1));
}
.agy-acp-engine-thumb {
  position: absolute; left: 2px; top: 2px; width: 16px; height: 16px;
  background: #f8fbff; box-shadow: 0 1px 2.5px rgba(11, 23, 58, .38);
  transition: transform var(--ds-transition-duration, 220ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1)),
    width var(--ds-transition-duration, 220ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1));
}
.agy-acp-engine-switch[data-engine="AGY"] .agy-acp-engine-thumb { transform: translateX(18px); }
.agy-acp-engine-switch:active:not(:disabled) .agy-acp-engine-thumb { width: 19px; }
.agy-acp-engine-switch[data-engine="AGY"]:active:not(:disabled) .agy-acp-engine-thumb { transform: translateX(15px); }
.agy-acp-engine-switch[data-locked="true"] .agy-acp-engine-track { filter: saturate(.78); opacity: .82; }
.agy-acp-engine-switch:disabled { opacity: .55; cursor: default; }
.agy-acp-engine-caption {
  min-width: 22px; display: inline-flex; align-items: center; justify-content: center; gap: 3px;
  color: var(--dsw-alias-label-secondary);
}
.agy-acp-brand-gemini, .agy-acp-brand-whale {
  display: block; flex: none;
  transition: transform var(--ds-transition-duration, 200ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1)),
    filter var(--ds-transition-duration, 200ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1));
}
@media (hover: hover) {
  .agy-acp-engine-switch:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
  .agy-acp-engine-switch:hover:not(:disabled) .agy-acp-brand-gemini {
    transform: scale(1.08);
    filter: drop-shadow(0 0 6px rgba(49, 134, 255, .45));
  }
  .agy-acp-engine-switch:hover:not(:disabled) .agy-acp-brand-whale {
    transform: scale(1.06);
  }
  .agy-acp-lock-cancel:hover { background: var(--dsw-alias-interactive-bg-hover); }
  .agy-acp-lock-confirm:hover { background: var(--dsw-alias-button-info-hover); }
}
.agy-acp-engine-switch[data-engine="AGY"] .agy-acp-engine-caption { color: var(--dsw-alias-label-primary); }
.agy-acp-engine-bar[data-wide="false"] .agy-acp-engine-switch {
  position: relative; margin: 0; width: 36px; height: 36px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px; corner-shape: round;
  background: var(--dsw-alias-bg-layer-1); box-shadow: 0 2px 8px rgba(15, 23, 42, .08);
  color: var(--dsw-alias-label-primary);
}
.agy-acp-engine-bar[data-wide="false"] .agy-acp-engine-switch[data-engine="AGY"] {
  border-color: rgba(49, 134, 255, .36);
  box-shadow: 0 0 12px -2px rgba(49, 134, 255, .36);
}
.agy-acp-engine-dot { width: 6px; height: 6px; flex: none; background: var(--agy-acp-dot, #467ae4); }
.agy-acp-engine-bar[data-wide="false"] .agy-acp-engine-dot {
  position: absolute; bottom: 4px; inset-inline-end: 4px; background: #e8fbff;
  box-shadow: 0 0 0 1.5px rgba(8, 22, 54, .24);
}
.agy-acp-engine-switch[data-problem="true"] .agy-acp-engine-dot { background: #ffba8b; }
.agy-acp-rail-lock {
  position: absolute; bottom: 2px; inset-inline-start: 2px; display: grid; place-items: center;
  background: #14254e; color: #f5faff; width: 15px; height: 15px; border-radius: 5px; corner-shape: round;
}
.agy-acp-engine-error[data-wide="false"] { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; }
html[data-windows-titlebar] .agy-acp-engine-bar[data-wide="false"] { display: none; }
.agy-acp-engine-indicator {
  display: none; gap: 4px; align-items: center; padding: 3px 7px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px; corner-shape: round;
  color: var(--dsw-alias-label-secondary); font: 500 10px/1.25 var(--dsw-font-family, system-ui, sans-serif);
}
/* The alpha.3 AppFrame reflects the fold state on this ancestor. */
[data-sidebar-collapsed] .agy-acp-engine-indicator { display: inline-flex; }
.agy-acp-engine-indicator[data-engine="AGY"] { --agy-acp-dot: #0a92b6; }
.agy-acp-lock-popover {
  box-sizing: border-box; position: fixed; inset: auto; margin: 0;
  width: min(272px, calc(100vw - 16px)); padding: 12px;
  border: 1px solid var(--agy-control-border, var(--dsw-alias-border-l4)); border-radius: 12px; corner-shape: round;
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-card-fill)); color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(8, 15, 36, .16));
  font: 400 12px/1.45 var(--dsw-font-family, system-ui, sans-serif);
}
.agy-acp-lock-popover:popover-open { display: grid; gap: 8px; }
.agy-acp-lock-title { display: flex; align-items: center; gap: 6px; font-weight: 500; font-size: 12.5px; }
.agy-acp-lock-desc { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.agy-acp-lock-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 8px; margin-top: 2px; }
.agy-acp-lock-cancel, .agy-acp-lock-confirm {
  padding: 6px 12px; border-radius: 7px; corner-shape: round; white-space: nowrap; flex-shrink: 0;
  font: 500 12px/1.2 var(--dsw-font-family, system-ui, sans-serif); cursor: pointer;
}
.agy-acp-lock-cancel {
  border: 1px solid var(--agy-control-border, var(--dsw-alias-border-l3)); background: transparent; color: var(--dsw-alias-label-secondary);
}
.agy-acp-lock-confirm {
  border: 0; background: var(--dsw-alias-button-info-fill); color: var(--dsw-alias-label-on-color, #ffffff);
}
@media (prefers-reduced-motion: reduce) {
  .agy-acp-engine-switch, .agy-acp-engine-track, .agy-acp-engine-thumb,
  .agy-acp-brand-gemini, .agy-acp-brand-whale { transition: none; }
  .agy-acp-engine-switch:active:not(:disabled) .agy-acp-engine-thumb { width: 16px; }
  .agy-acp-engine-switch[data-engine="AGY"]:active:not(:disabled) .agy-acp-engine-thumb { transform: translateX(18px); }
}
html[data-agy-static="true"] .agy-acp-engine-switch,
html[data-agy-static="true"] .agy-acp-engine-track,
html[data-agy-static="true"] .agy-acp-engine-thumb,
html[data-agy-static="true"] .agy-acp-brand-gemini,
html[data-agy-static="true"] .agy-acp-brand-whale { transition: none; }
html[data-agy-static="true"] .agy-acp-engine-switch:hover:not(:disabled) .agy-acp-brand-gemini,
html[data-agy-static="true"] .agy-acp-engine-switch:hover:not(:disabled) .agy-acp-brand-whale { transform: none; filter: none; }
html[data-agy-static="true"] .agy-acp-engine-switch:active:not(:disabled) .agy-acp-engine-thumb { width: 16px; }
html[data-agy-static="true"] .agy-acp-engine-switch[data-engine="AGY"]:active:not(:disabled) .agy-acp-engine-thumb { transform: translateX(18px); }
`
