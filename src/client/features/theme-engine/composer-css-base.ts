/**
 * Composer Neon Flow keyframes, opaque surface preservation, perimeter ring, aura & sparks.
 *
 * @module client/features/theme-engine/composer-css-base
 */
export const composerCssBase = `
@keyframes agy-composer-ring-cw {
  from { transform: translate(-50%, -50%) rotate(0deg); }
  to { transform: translate(-50%, -50%) rotate(1turn); }
}

@keyframes agy-composer-ring-ccw {
  from { transform: translate(-50%, -50%) rotate(0deg); }
  to { transform: translate(-50%, -50%) rotate(-1turn); }
}

@keyframes agy-spark-float {
  0% {
    opacity: 0;
    transform: translate3d(0, 6px, 0) scale(.72);
  }
  22% {
    opacity: .84;
  }
  75% {
    opacity: .62;
  }
  100% {
    opacity: 0;
    transform: translate3d(var(--agy-spark-dx, 0px), -34px, 0) scale(.92);
  }
}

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
  border-color: transparent !important;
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

/* ── Zero-size overlay marker + exact card-aligned perimeter ring & background prism aura ── */
html[data-agy-theme] [data-agy-composer-overlay-marker] {
  position: absolute;
  inset: 0 0 auto;
  width: 100%;
  height: 0;
  overflow: visible;
  pointer-events: none;
}

html[data-agy-theme] .agy-acp-composer-aura {
  position: absolute;
  top: -4px;
  left: -4px;
  width: calc(100% + 8px);
  height: calc(var(--agy-card-ring-h, 0px) + 8px);
  border-radius: calc(var(--dsw-radius-panel, 28px) + 4px);
  overflow: hidden;
  pointer-events: none;
  z-index: -1;
  filter: blur(18px);
  opacity: 0;
  transition: opacity var(--ds-transition-duration, 220ms) var(--ds-ease-in-out, cubic-bezier(.4, 0, .2, 1));
}

html[data-agy-theme] .agy-acp-composer-aura::before {
  content: "";
  position: absolute;
  left: 50%;
  top: 50%;
  width: max(150%, 420px);
  aspect-ratio: 1;
  pointer-events: none;
  background: var(--agy-aura-prism, var(--agy-ring-prism));
  transform: translate(-50%, -50%) rotate(0deg);
}

html[data-agy-theme] .agy-acp-composer-ring {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: var(--agy-card-ring-h, 0px);
  border-radius: var(--dsw-radius-panel, 28px);
  padding: 1.75px;
  box-sizing: border-box;
  overflow: clip;
  pointer-events: none;
  z-index: 2;
  -webkit-mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
  -webkit-mask-composite: xor;
  mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
  mask-composite: exclude;
  opacity: 0;
  transition: opacity var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(.4, 0, .2, 1));
}

@supports (corner-shape: superellipse(1.5)) {
  html[data-agy-theme] .agy-acp-composer-ring,
  html[data-agy-theme] .agy-acp-composer-aura,
  html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-overlay-marker])::before {
    corner-shape: var(--dsw-corner-shape, superellipse(1.5));
  }
}

html[data-agy-theme] .agy-acp-composer-ring::before {
  content: "";
  position: absolute;
  left: 50%;
  top: 50%;
  width: max(150%, 420px);
  aspect-ratio: 1;
  pointer-events: none;
  background: var(--agy-ring-prism);
  transform: translate(-50%, -50%) rotate(0deg);
}

/* ── Subtle Rising Glyph Sparks (above card, below z-index 100 menus) ── */
html[data-agy-theme] .agy-acp-composer-sparks {
  contain: layout style;
  position: absolute;
  left: 24px;
  right: 24px;
  top: 0;
  height: 40px;
  transform: translateY(-100%);
  overflow: visible;
  pointer-events: none;
  z-index: 0;
  opacity: .56;
  transition: opacity var(--ds-transition-duration, 220ms) var(--ds-ease-in-out, cubic-bezier(.4, 0, .2, 1));
}

html[data-agy-theme] [data-agy-composer-state="typing-active"] > .agy-acp-composer-sparks,
html[data-agy-theme] [data-agy-composer-state="model-working"] > .agy-acp-composer-sparks {
  opacity: .92;
}

html[data-agy-theme] .agy-acp-composer-spark {
  position: absolute;
  bottom: 2px;
  font: 500 10.5px/1 var(--ds-font-family-code, ui-monospace, monospace);
  user-select: none;
  pointer-events: none;
  animation-name: agy-spark-float;
  animation-timing-function: ease-out;
  animation-iteration-count: infinite;
}

html[data-agy-theme] .agy-acp-composer-spark[data-tone="a"] { color: var(--agy-spark-a, #3186ff); }
html[data-agy-theme] .agy-acp-composer-spark[data-tone="b"] { color: var(--agy-spark-b, #a855f7); }
html[data-agy-theme] .agy-acp-composer-spark[data-tone="c"] { color: var(--agy-spark-c, #ec4899); }
html[data-agy-theme] .agy-acp-composer-spark[data-tone="d"] { color: var(--agy-spark-d, #f59e0b); }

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

/* 1. idle-empty: Hero luminous rotating Thunder Rainbow ring + prism aura; Active clean calm prism rim */
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="idle-empty"][data-agy-composer-phase="hero"]) {
  box-shadow:
    var(--dsw-elevation-soft),
    0 12px 34px -10px color-mix(in srgb, var(--agy-spark-a, #3186ff) 24%, transparent),
    0 0 26px -6px color-mix(in srgb, var(--agy-spark-b, #a855f7) 18%, transparent);
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="idle-empty"][data-agy-composer-phase="hero"] > .agy-acp-composer-ring {
  opacity: .90;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="idle-empty"][data-agy-composer-phase="hero"] > .agy-acp-composer-ring::before {
  animation: agy-composer-ring-cw 6.4s linear infinite;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="idle-empty"][data-agy-composer-phase="hero"] > .agy-acp-composer-aura {
  opacity: .24;
}
html[data-agy-theme="gemini-optical"][data-agy-scheme="dark"] [data-agy-composer-overlay-marker][data-agy-composer-state="idle-empty"][data-agy-composer-phase="hero"] > .agy-acp-composer-aura,
html[data-agy-theme][data-agy-scheme="dark"] [data-agy-composer-overlay-marker][data-agy-composer-state="idle-empty"][data-agy-composer-phase="hero"] > .agy-acp-composer-aura {
  opacity: .40;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="idle-empty"][data-agy-composer-phase="hero"] > .agy-acp-composer-aura::before {
  animation: agy-composer-ring-cw 6.4s linear infinite;
}

html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="idle-empty"][data-agy-composer-phase="active"]) {
  box-shadow:
    var(--dsw-elevation-soft),
    0 6px 20px -8px color-mix(in srgb, var(--agy-spark-a, #3186ff) 18%, transparent),
    0 0 16px -6px color-mix(in srgb, var(--agy-spark-b, #a855f7) 12%, transparent);
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="idle-empty"][data-agy-composer-phase="active"] > .agy-acp-composer-ring {
  opacity: .72;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="idle-empty"][data-agy-composer-phase="active"] > .agy-acp-composer-aura {
  opacity: .12;
}

/* 2. focused-idle: vivid rainbow glow boost (no ugly solid blue box on click; keyboard-only 2px WCAG outline) */
html[data-agy-theme][data-input-modality="keyboard"] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="focused-idle"]):focus-within {
  outline: 2px solid var(--dsw-focus-ring-color, var(--agy-neon-primary, var(--dsw-alias-link)));
  outline-offset: 2px;
}
`
