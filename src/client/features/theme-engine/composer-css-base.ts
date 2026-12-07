/**
 * Composer outer-border dot-matrix comet canvas & opaque surface preservation.
 *
 * @module client/features/theme-engine/composer-css-base
 */
export const composerCssBase = `
/* ── Opaque surface preservation across [data-composer-seat], [data-composer-card], [data-composer-dock] (E05) ── */
html[data-agy-theme] [data-conversation-content][data-content-phase="active"] [data-composer-seat] {
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--dsw-alias-bg-base) 0%, transparent) 0px,
    var(--dsw-alias-bg-base) 36px
  );
}

html[data-agy-theme] [data-conversation-content][data-content-phase="active"] [data-composer-dock] {
  background: var(--dsw-alias-bg-base);
}

html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-overlay-marker]) {
  position: relative;
  overflow: visible !important;
  z-index: auto;
  background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1)) !important;
  border-color: var(--dsw-alias-border-l2) !important;
  --dsw-elevation-stroke-color: transparent;
  box-shadow: var(--dsw-elevation-soft);
  transition: box-shadow var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(.4, 0, .2, 1));
}

html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="hidden"]) {
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l2);
}

html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="hidden"])::before {
  display: none;
}

/* ── Zero-size overlay marker + outer-perimeter dot-matrix comet canvas ── */
html[data-agy-theme] [data-agy-composer-overlay-marker] {
  position: absolute;
  inset: 0 0 auto;
  width: 100%;
  height: 0;
  overflow: visible;
  pointer-events: none;
}

html[data-agy-theme] .agy-acp-composer-comet {
  position: absolute;
  top: -18px;
  left: -18px;
  width: calc(100% + 36px);
  height: calc(var(--agy-card-ring-h, 0px) + 36px);
  pointer-events: none;
  z-index: 2;
}

/* ── Static-mode / Error / Locked geometric cues on [data-composer-card]::before ── */
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-overlay-marker])::before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-sizing: border-box;
  pointer-events: none;
  z-index: 2;
  border: 0;
  display: none;
}

@supports (corner-shape: superellipse(1.5)) {
  html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-overlay-marker])::before {
    corner-shape: var(--dsw-corner-shape, superellipse(1.5));
  }
}

/* 2. focused-idle: keyboard-only 2px WCAG outline */
html[data-agy-theme][data-input-modality="keyboard"] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="focused-idle"]):focus-within {
  outline: 2px solid var(--dsw-focus-ring-color, var(--agy-neon-primary, var(--dsw-alias-link)));
  outline-offset: 2px;
}
`
