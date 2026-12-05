/**
 * Static-first, compositor-friendly CSS for the 6-state Composer Neon Flow FSM.
 * - Matches exact [data-composer-card] geometry (inset 0, --dsw-radius-panel, superellipse(1.5)) so squircle corners align sub-pixel tight with ZERO corner gaps.
 * - Restores vivid Thunder Rainbow prismatic perimeter + soft outward directional aura (in hero/active) + optional rising glyph sparks in dynamic mode.
 * - Removes harsh solid blue mouse-click outline; keyboard focus remains WCAG-compliant via html[data-input-modality="keyboard"].
 * - Strictly gated on html[data-agy-theme]; zero bleed in dsh-native, zero @property animation, zero persistent will-change.
 */
export const composerCss = `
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
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="focused-idle"][data-agy-composer-phase="hero"]) {
  box-shadow:
    var(--dsw-elevation-soft),
    0 14px 38px -8px color-mix(in srgb, var(--agy-spark-a, #3186ff) 30%, transparent),
    0 0 30px -4px color-mix(in srgb, var(--agy-spark-b, #a855f7) 22%, transparent);
}
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="focused-idle"][data-agy-composer-phase="active"]) {
  box-shadow:
    var(--dsw-elevation-soft),
    0 8px 26px -6px color-mix(in srgb, var(--agy-spark-a, #3186ff) 24%, transparent),
    0 0 20px -4px color-mix(in srgb, var(--agy-spark-b, #a855f7) 16%, transparent);
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="focused-idle"] > .agy-acp-composer-ring {
  opacity: 1;
  padding: 2px;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="focused-idle"] > .agy-acp-composer-ring::before {
  animation: agy-composer-ring-cw 3.8s linear infinite;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="focused-idle"] > .agy-acp-composer-aura {
  opacity: .34;
}
html[data-agy-theme][data-agy-scheme="dark"] [data-agy-composer-overlay-marker][data-agy-composer-state="focused-idle"] > .agy-acp-composer-aura {
  opacity: .52;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="focused-idle"] > .agy-acp-composer-aura::before {
  animation: agy-composer-ring-cw 3.8s linear infinite;
}

/* 3. typing-active: crisp bright prism flow + rising glyph sparks */
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="typing-active"][data-agy-composer-phase="hero"]) {
  box-shadow:
    var(--dsw-elevation-soft),
    0 14px 40px -6px color-mix(in srgb, var(--agy-spark-a, #3186ff) 32%, transparent),
    0 0 32px -4px color-mix(in srgb, var(--agy-spark-c, #ec4899) 24%, transparent);
}
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="typing-active"][data-agy-composer-phase="active"]) {
  box-shadow:
    var(--dsw-elevation-soft),
    0 8px 28px -6px color-mix(in srgb, var(--agy-spark-a, #3186ff) 26%, transparent),
    0 0 22px -4px color-mix(in srgb, var(--agy-spark-b, #a855f7) 20%, transparent);
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="typing-active"] > .agy-acp-composer-ring {
  opacity: .84;
  padding: 2px;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="typing-active"]:not([data-agy-editor-focused="false"]) > .agy-acp-composer-ring {
  opacity: 1;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="typing-active"]:not([data-agy-editor-focused="false"]) > .agy-acp-composer-ring::before {
  animation: agy-composer-ring-cw 2.8s linear infinite;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="typing-active"] > .agy-acp-composer-aura {
  opacity: .36;
}
html[data-agy-theme][data-agy-scheme="dark"] [data-agy-composer-overlay-marker][data-agy-composer-state="typing-active"] > .agy-acp-composer-aura {
  opacity: .56;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="typing-active"]:not([data-agy-editor-focused="false"]) > .agy-acp-composer-aura::before {
  animation: agy-composer-ring-cw 2.8s linear infinite;
}

/* 4. submitting: energetic bright prism surge */
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="submitting"]) {
  box-shadow:
    var(--dsw-elevation-soft),
    0 10px 32px -4px color-mix(in srgb, var(--agy-spark-b, #a855f7) 34%, transparent),
    0 0 24px -2px color-mix(in srgb, var(--agy-spark-a, #3186ff) 26%, transparent);
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="submitting"] > .agy-acp-composer-ring {
  opacity: 1;
  padding: 2px;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="submitting"] > .agy-acp-composer-ring::before {
  animation: agy-composer-ring-cw 1.2s linear infinite;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="submitting"] > .agy-acp-composer-aura {
  opacity: .42;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="submitting"] > .agy-acp-composer-aura::before {
  animation: agy-composer-ring-cw 1.2s linear infinite;
}

/* 5. model-working: vibrant counterclockwise Thunder Rainbow orbit + glowing prism aura */
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="model-working"][data-agy-composer-phase="hero"]) {
  box-shadow:
    var(--dsw-elevation-soft),
    0 12px 42px -4px color-mix(in srgb, var(--agy-spark-b, #a855f7) 36%, transparent),
    0 0 32px 2px color-mix(in srgb, var(--agy-spark-a, #3186ff) 26%, transparent);
}
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="model-working"][data-agy-composer-phase="active"]) {
  box-shadow:
    var(--dsw-elevation-soft),
    0 8px 30px -4px color-mix(in srgb, var(--agy-spark-b, #a855f7) 30%, transparent),
    0 0 22px 1px color-mix(in srgb, var(--agy-spark-a, #3186ff) 22%, transparent);
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="model-working"] > .agy-acp-composer-ring {
  opacity: 1;
  padding: 2px;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="model-working"] > .agy-acp-composer-ring::before {
  animation: agy-composer-ring-ccw 3.2s linear infinite;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="model-working"][data-agy-composer-phase="hero"] > .agy-acp-composer-ring::before {
  animation-duration: 2.4s;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="model-working"] > .agy-acp-composer-aura {
  opacity: .38;
}
html[data-agy-theme][data-agy-scheme="dark"] [data-agy-composer-overlay-marker][data-agy-composer-state="model-working"] > .agy-acp-composer-aura {
  opacity: .58;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="model-working"] > .agy-acp-composer-aura::before {
  animation: agy-composer-ring-ccw 3.2s linear infinite;
}

/* 6a. error-or-locked (error): broken-dash border + '!' trailing notch, zero glow/rotation */
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="error-or-locked"][data-agy-lock-kind="error"]) {
  box-shadow: var(--dsw-elevation-soft);
}
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="error-or-locked"][data-agy-lock-kind="error"])::before {
  display: block;
  border: 1.5px dashed var(--agy-neon-error, var(--dsw-alias-state-error-primary));
  background:
    linear-gradient(180deg, var(--agy-neon-error, var(--dsw-alias-state-error-primary)), var(--agy-neon-error, var(--dsw-alias-state-error-primary))) right 3px top calc(50% - 5px) / 2px 6px no-repeat,
    linear-gradient(180deg, var(--agy-neon-error, var(--dsw-alias-state-error-primary)), var(--agy-neon-error, var(--dsw-alias-state-error-primary))) right 3px top calc(50% + 3px) / 2px 2px no-repeat;
}

/* 6b. error-or-locked (locked): warning ink dashed stroke + lock indicator, zero glow/rotation */
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="error-or-locked"][data-agy-lock-kind="locked"]) {
  box-shadow: var(--dsw-elevation-soft);
}
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="error-or-locked"][data-agy-lock-kind="locked"][data-agy-workspace-trigger="false"])::before {
  display: block;
  border: 1.5px dashed var(--agy-neon-locked, var(--dsw-alias-state-warn-primary));
  background:
    linear-gradient(90deg, var(--agy-neon-locked, var(--dsw-alias-state-warn-primary)), var(--agy-neon-locked, var(--dsw-alias-state-warn-primary))) right 3px top calc(50% - 4px) / 5px 2px no-repeat,
    linear-gradient(90deg, var(--agy-neon-locked, var(--dsw-alias-state-warn-primary)), var(--agy-neon-locked, var(--dsw-alias-state-warn-primary))) right 2px top calc(50% - 1px) / 7px 5px no-repeat;
}
/* Yield dashed stroke to host .cardWorkspaceTrigger::after when no-workspace trigger is active */
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="error-or-locked"][data-agy-lock-kind="locked"][data-agy-workspace-trigger="true"])::before {
  display: block;
  border: 0;
  background:
    linear-gradient(90deg, var(--agy-neon-locked, var(--dsw-alias-state-warn-primary)), var(--agy-neon-locked, var(--dsw-alias-state-warn-primary))) right 4px top calc(50% - 4px) / 5px 2px no-repeat,
    linear-gradient(90deg, var(--agy-neon-locked, var(--dsw-alias-state-warn-primary)), var(--agy-neon-locked, var(--dsw-alias-state-warn-primary))) right 3px top calc(50% - 1px) / 7px 5px no-repeat;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="error-or-locked"] > .agy-acp-composer-ring,
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="error-or-locked"] > .agy-acp-composer-aura,
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="error-or-locked"] > .agy-acp-composer-sparks {
  display: none;
}

/* ── Mask fallback for engines without mask-composite: exclude (E09) ── */
@supports not (mask-composite: exclude) {
  html[data-agy-theme] .agy-acp-composer-ring {
    display: none !important;
  }
  html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-overlay-marker])::before {
    display: block;
    border: 1.5px solid var(--agy-neon-primary, var(--dsw-alias-link));
  }
}

/* ── Responsive halo narrowing & touch ergonomics (E23) ── */
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-overlay-marker][data-agy-card-width="compact"]) {
  box-shadow:
    var(--dsw-elevation-soft),
    0 6px 18px -6px color-mix(in srgb, var(--agy-spark-a, #3186ff) 20%, transparent);
}
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-overlay-marker][data-agy-card-width="narrow"]) {
  box-shadow: var(--dsw-elevation-soft);
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-card-width="narrow"] > .agy-acp-composer-sparks,
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-card-width="narrow"] > .agy-acp-composer-aura {
  display: none;
}
@media (max-width: 560px) {
  html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-overlay-marker]) {
    box-shadow:
      var(--dsw-elevation-soft),
      0 6px 18px -6px color-mix(in srgb, var(--agy-spark-a, #3186ff) 20%, transparent);
  }
}
@media (max-width: 460px) {
  html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-overlay-marker]) {
    box-shadow: var(--dsw-elevation-soft);
  }
  html[data-agy-theme] .agy-acp-composer-sparks,
  html[data-agy-theme] .agy-acp-composer-aura {
    display: none;
  }
}

@media (pointer: coarse) {
  html[data-agy-theme] [data-composer-card] [data-composer-input][role="textbox"] {
    font-size: max(16px, var(--dsh-content-font-size, 14px));
  }
}

/* ── 0-GPU Static / Reduced-Motion / High-Contrast / Forced-Colors Fallbacks (E12) ── */
html[data-agy-static="true"] .agy-acp-composer-ring::before,
html[data-agy-theme] [data-agy-motion="static"] > .agy-acp-composer-ring::before {
  animation: none !important;
}
html[data-agy-static="true"] .agy-acp-composer-aura,
html[data-agy-static="true"] .agy-acp-composer-sparks,
html[data-agy-theme] [data-agy-motion="static"] > .agy-acp-composer-aura,
html[data-agy-theme] [data-agy-motion="static"] > .agy-acp-composer-sparks {
  display: none !important;
  animation: none !important;
  filter: none !important;
}
html[data-agy-static="true"] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-overlay-marker]),
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-motion="static"]) {
  box-shadow: var(--dsw-elevation-soft) !important;
  transition: none !important;
}
html[data-agy-static="true"] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-overlay-marker])::before,
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-motion="static"])::before {
  display: block;
  transition: none !important;
}
html[data-agy-static="true"] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="idle-empty"])::before,
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-motion="static"][data-agy-composer-state="idle-empty"])::before {
  border: 1px solid var(--dsw-alias-border-l3);
}
html[data-agy-static="true"] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="focused-idle"])::before,
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-motion="static"][data-agy-composer-state="focused-idle"])::before {
  border: 2px solid var(--dsw-focus-ring-color, var(--agy-neon-primary, var(--dsw-alias-link)));
}
html[data-agy-static="true"] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="typing-active"])::before,
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-motion="static"][data-agy-composer-state="typing-active"])::before {
  border: 1.5px solid var(--agy-neon-primary, var(--dsw-alias-link));
  background:
    linear-gradient(90deg, var(--agy-neon-primary, var(--dsw-alias-link)), var(--agy-neon-primary, var(--dsw-alias-link))) 0 calc(50% - 5px) / 4px 2px no-repeat,
    linear-gradient(90deg, var(--agy-neon-secondary, var(--dsw-alias-link)), var(--agy-neon-secondary, var(--dsw-alias-link))) 0 calc(50% + 3px) / 4px 2px no-repeat;
}
html[data-agy-static="true"] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="submitting"])::before,
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-motion="static"][data-agy-composer-state="submitting"])::before {
  border: 1.5px solid var(--agy-neon-working, var(--agy-neon-primary, var(--dsw-alias-link)));
}
html[data-agy-static="true"] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="model-working"])::before,
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-motion="static"][data-agy-composer-state="model-working"])::before {
  border: 1.5px solid var(--agy-neon-working, var(--dsw-alias-link));
  background:
    linear-gradient(90deg, var(--agy-neon-working, var(--dsw-alias-link)), var(--agy-neon-working, var(--dsw-alias-link))) 24px 0 / 28px 2.5px no-repeat,
    linear-gradient(90deg, var(--agy-neon-secondary, var(--dsw-alias-link)), var(--agy-neon-secondary, var(--dsw-alias-link))) 60px 0 / 14px 2.5px no-repeat,
    linear-gradient(90deg, var(--agy-neon-working, var(--dsw-alias-link)), var(--agy-neon-working, var(--dsw-alias-link))) 82px 0 / 6px 2.5px no-repeat;
}

@media (prefers-reduced-motion: reduce) {
  html[data-agy-theme] .agy-acp-composer-ring::before,
  html[data-agy-theme] .agy-acp-composer-aura,
  html[data-agy-theme] .agy-acp-composer-sparks {
    display: none !important;
    animation: none !important;
    filter: none !important;
  }
  html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-overlay-marker]),
  html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-overlay-marker])::before {
    transition: none !important;
  }
}

@media (prefers-contrast: more), (forced-colors: active) {
  html[data-agy-theme] .agy-acp-composer-ring,
  html[data-agy-theme] .agy-acp-composer-aura,
  html[data-agy-theme] .agy-acp-composer-sparks {
    display: none !important;
    animation: none !important;
  }
  html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-overlay-marker]) {
    box-shadow: var(--dsw-elevation-soft) !important;
  }
  html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-overlay-marker])::before {
    display: block;
    border: 1.5px solid CanvasText;
  }
  html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="focused-idle"]) {
    outline: 2px solid Highlight;
    outline-offset: -1px;
  }
}
`