/**
 * Composer outer-border comet state shadows, error/locked cues, and mosaic-free 0-GPU static fallbacks.
 *
 * @module client/features/theme-engine/composer-css-states
 */
export const composerCssStates = `
/* 1. idle-empty & focused-idle */
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="idle-empty"][data-agy-composer-phase="hero"]) {
  box-shadow: var(--dsw-elevation-soft);
}
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="focused-idle"][data-agy-composer-phase="hero"]),
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="focused-idle"][data-agy-composer-phase="active"]) {
  box-shadow:
    var(--dsw-elevation-soft),
    0 6px 20px -8px color-mix(in srgb, var(--agy-spark-a, #3186ff) 18%, transparent);
}

/* 3. typing-active & 4. submitting & 5. model-working */
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="typing-active"]),
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="submitting"]),
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="model-working"]) {
  box-shadow:
    var(--dsw-elevation-soft),
    0 10px 28px -8px color-mix(in srgb, var(--agy-spark-a, #3186ff) 24%, transparent);
}

/* 6a. error-or-locked (error): broken-dash border + '!' trailing notch */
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

/* 6b. error-or-locked (locked): warning ink dashed stroke + lock indicator */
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
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="error-or-locked"][data-agy-lock-kind="locked"][data-agy-workspace-trigger="true"])::before {
  display: block;
  border: 0;
  background:
    linear-gradient(90deg, var(--agy-neon-locked, var(--dsw-alias-state-warn-primary)), var(--agy-neon-locked, var(--dsw-alias-state-warn-primary))) right 4px top calc(50% - 4px) / 5px 2px no-repeat,
    linear-gradient(90deg, var(--agy-neon-locked, var(--dsw-alias-state-warn-primary)), var(--agy-neon-locked, var(--dsw-alias-state-warn-primary))) right 3px top calc(50% - 1px) / 7px 5px no-repeat;
}
html[data-agy-theme] [data-agy-composer-overlay-marker][data-agy-composer-state="error-or-locked"] > .agy-acp-composer-comet {
  display: none;
}

@media (pointer: coarse) {
  html[data-agy-theme] [data-composer-card] [data-composer-input][role="textbox"] {
    font-size: max(16px, var(--dsh-content-font-size, 14px));
  }
}

/* ── 0-GPU Static / Reduced-Motion Crisp Gradient Border Fallbacks (Zero Mosaic!) ── */
html[data-agy-static="true"] .agy-acp-composer-comet,
html[data-agy-theme] [data-agy-motion="static"] > .agy-acp-composer-comet {
  display: none !important;
}

html[data-agy-static="true"] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-overlay-marker]),
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-motion="static"]) {
  border: 1.5px solid transparent !important;
  background-image:
    linear-gradient(var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1)), var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1))),
    var(--agy-ring-prism) !important;
  background-origin: padding-box, border-box !important;
  background-clip: padding-box, border-box !important;
  box-shadow: var(--dsw-elevation-soft) !important;
  transition: none !important;
}

html[data-agy-static="true"] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="focused-idle"]),
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-motion="static"][data-agy-composer-state="focused-idle"]),
html[data-agy-static="true"] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="typing-active"]),
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-motion="static"][data-agy-composer-state="typing-active"]),
html[data-agy-static="true"] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-state="model-working"]),
html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-motion="static"][data-agy-composer-state="model-working"]) {
  border-width: 1.75px !important;
}

@media (prefers-reduced-motion: reduce) {
  html[data-agy-theme] .agy-acp-composer-comet {
    display: none !important;
  }
  html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-overlay-marker]) {
    border: 1.5px solid transparent !important;
    background-image:
      linear-gradient(var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1)), var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1))),
      var(--agy-ring-prism) !important;
    background-origin: padding-box, border-box !important;
    background-clip: padding-box, border-box !important;
    transition: none !important;
  }
}

@media (prefers-contrast: more), (forced-colors: active) {
  html[data-agy-theme] .agy-acp-composer-comet {
    display: none !important;
  }
  html[data-agy-theme] [data-composer-card]:has(> [data-composer-overlay] [data-agy-composer-overlay-marker]) {
    background-image: none !important;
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
