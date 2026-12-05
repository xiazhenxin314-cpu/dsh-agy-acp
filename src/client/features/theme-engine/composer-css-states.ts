/**
 * Composer Neon Flow active/submitting/working/error/locked states and static/reduced-motion fallbacks.
 *
 * @module client/features/theme-engine/composer-css-states
 */
export const composerCssStates = `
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
