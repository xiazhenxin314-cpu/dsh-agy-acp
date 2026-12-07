/**
 * Paradigm C Localized Glyph-to-Graphic Flowing Mark styles and 0-GPU static fallbacks.
 * Single convergence @keyframes animating transform/opacity only, 2s joy-spin easter egg,
 * WCAG 2px focus-visible outlines, hover-gated interactivity, and static/contrast overrides.
 */
export const glyphCss = `
@keyframes agy-glyph-converge {
  0% {
    opacity: var(--agy-glyph-op-start, .92);
    transform: translate(var(--agy-glyph-dx, 0px), var(--agy-glyph-dy, 0px)) scale(var(--agy-glyph-scale-start, .92)) rotate(var(--agy-glyph-rot-start, 0deg));
  }
  72% {
    opacity: var(--agy-glyph-op-mid, 1);
    transform: translate(0px, 0px) scale(var(--agy-glyph-scale-mid, 1)) rotate(0deg);
  }
  100% {
    opacity: var(--agy-glyph-op-end, 0);
    transform: translate(var(--agy-glyph-dx-end, 0px), var(--agy-glyph-dy-end, 0px)) scale(var(--agy-glyph-scale-end, .35)) rotate(0deg);
  }
}

@keyframes agy-star-joy-spin {
  0% { transform: scale(1) rotate(0deg); }
  10% { transform: scale(.90) rotate(-18deg); }
  38% { transform: scale(1.16) rotate(380deg); }
  68% { transform: scale(1.12) rotate(760deg); }
  88% { transform: scale(1.04) rotate(1096deg); }
  100% { transform: scale(1) rotate(1080deg); }
}

.agy-acp-hero-mark {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  flex-shrink: 0;
  border-radius: 999px;
  cursor: pointer;
  user-select: none;
  outline: none;
}

.agy-acp-hero-whale-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  flex-shrink: 0;
  border-radius: 999px;
  outline: none;
}

.agy-acp-hero-particles {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 76px;
  height: 76px;
  transform: translate(-50%, -50%);
  pointer-events: none;
  z-index: 3;
}

.agy-acp-hero-whale-wrap[role="button"] {
  cursor: pointer;
  user-select: none;
}

.agy-acp-hero-mark:focus-visible,
.agy-acp-hero-whale-wrap[role="button"]:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-link, currentColor));
  outline-offset: 2px;
}

.agy-acp-hero-mark-halo {
  position: absolute;
  inset: -4px;
  border-radius: 999px;
  pointer-events: none;
  opacity: .42;
  background: radial-gradient(
    circle,
    color-mix(in srgb, var(--agy-neon-primary, currentColor) 26%, transparent) 0%,
    color-mix(in srgb, var(--agy-neon-secondary, currentColor) 14%, transparent) 48%,
    transparent 72%
  );
  transition:
    opacity var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1)),
    transform var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1));
}

html:not([data-agy-theme]) .agy-acp-hero-mark-halo {
  display: none;
}

.agy-acp-glyph-mark {
  position: relative;
  z-index: 1;
  display: block;
  overflow: visible;
  max-width: 38px;
  max-height: 38px;
  transition: transform var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1));
}

.agy-acp-hero-whale {
  display: block;
  color: var(--dsw-alias-label-primary, currentColor);
}

.agy-acp-glyph-endpoint {
  opacity: 1;
  transform-box: fill-box;
  transform-origin: center;
}

.agy-acp-glyph-lattice,
.agy-acp-glyph-glint {
  opacity: 0;
  pointer-events: none;
  transform-box: fill-box;
  transform-origin: center;
}

.agy-acp-glyph-node {
  transform-box: fill-box;
  transform-origin: center;
}

.agy-acp-glyph-ticks {
  opacity: .85;
  pointer-events: none;
}

html[data-agy-theme]:not([data-agy-static="true"]) .agy-acp-glyph-mark:not([data-spinning="true"]) .agy-acp-glyph-endpoint.agy-acp-glyph-converging {
  animation: agy-glyph-converge var(--agy-glyph-dur, 450ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1)) var(--agy-glyph-delay, 0ms) 1 both;
}

html[data-agy-theme]:not([data-agy-static="true"]) .agy-acp-glyph-mark:not([data-spinning="true"]) .agy-acp-glyph-lattice.agy-acp-glyph-converging {
  opacity: 1;
}

html[data-agy-theme]:not([data-agy-static="true"]) .agy-acp-glyph-mark:not([data-spinning="true"]) .agy-acp-glyph-lattice.agy-acp-glyph-converging .agy-acp-glyph-node {
  animation: agy-glyph-converge var(--agy-glyph-dur, 425ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1)) var(--agy-glyph-delay, 0ms) 1 both;
}

html[data-agy-theme]:not([data-agy-static="true"]) .agy-acp-glyph-mark:not([data-spinning="true"]) .agy-acp-glyph-glint.agy-acp-glyph-converging {
  animation: agy-glyph-converge var(--agy-glyph-dur, 320ms) var(--ds-ease-in-out, cubic-bezier(.22, 1, .36, 1)) var(--agy-glyph-delay, 160ms) 1 both;
}

html:not([data-agy-static="true"]) .agy-acp-hero-mark[data-spinning="true"] .agy-acp-glyph-mark,
html:not([data-agy-static="true"]) .agy-acp-hero-mark[data-spinning="true"] .agy-acp-hero-mark-star {
  animation: agy-star-joy-spin 2000ms cubic-bezier(.22, 1, .36, 1) 1;
}

@media (hover: hover) {
  html:not([data-agy-static="true"]) .agy-acp-hero-mark:hover:not([data-spinning="true"]) .agy-acp-glyph-mark,
  html:not([data-agy-static="true"]) .agy-acp-hero-mark:hover:not([data-spinning="true"]) .agy-acp-hero-mark-star {
    transform: scale(1.08) rotate(12deg);
  }
  html[data-agy-theme]:not([data-agy-static="true"]) .agy-acp-hero-mark:hover:not([data-spinning="true"]) .agy-acp-hero-mark-halo {
    opacity: .78;
    transform: scale(1.12);
  }
  html[data-agy-theme]:not([data-agy-static="true"]) .agy-acp-hero-whale-wrap[role="button"]:hover .agy-acp-glyph-mark {
    transform: scale(1.05);
  }
}

html[data-agy-static="true"] .agy-acp-glyph-mark,
html[data-agy-static="true"] .agy-acp-hero-mark-star,
html[data-agy-static="true"] .agy-acp-glyph-endpoint,
html[data-agy-static="true"] .agy-acp-glyph-lattice,
html[data-agy-static="true"] .agy-acp-glyph-node,
html[data-agy-static="true"] .agy-acp-glyph-glint,
html[data-agy-static="true"] .agy-acp-hero-mark-halo {
  animation: none !important;
  transition: none !important;
}

html[data-agy-static="true"] .agy-acp-hero-mark-halo,
html[data-agy-static="true"] .agy-acp-hero-particles,
html[data-agy-static="true"] .agy-acp-glyph-lattice,
html[data-agy-static="true"] .agy-acp-glyph-glint {
  display: none !important;
  filter: none !important;
}

html[data-agy-static="true"] .agy-acp-glyph-endpoint {
  opacity: 1 !important;
  transform: none !important;
}

@media (prefers-reduced-motion: reduce), (prefers-contrast: more), (forced-colors: active) {
  .agy-acp-glyph-mark,
  .agy-acp-hero-mark-star,
  .agy-acp-glyph-endpoint,
  .agy-acp-glyph-lattice,
  .agy-acp-glyph-node,
  .agy-acp-glyph-glint,
  .agy-acp-hero-mark-halo {
    animation: none !important;
    transition: none !important;
  }

  .agy-acp-hero-mark-halo,
  .agy-acp-hero-particles,
  .agy-acp-glyph-lattice,
  .agy-acp-glyph-glint {
    display: none !important;
    filter: none !important;
  }

  .agy-acp-glyph-endpoint {
    opacity: 1 !important;
    transform: none !important;
  }
}

@media (prefers-contrast: more), (forced-colors: active) {
  .agy-acp-hero-mark:focus-visible,
  .agy-acp-hero-whale-wrap[role="button"]:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
    box-shadow: none;
  }

  .agy-acp-glyph-ticks {
    opacity: 1;
    color: CanvasText;
  }

  .agy-acp-hero-whale {
    color: CanvasText;
  }
}
`
