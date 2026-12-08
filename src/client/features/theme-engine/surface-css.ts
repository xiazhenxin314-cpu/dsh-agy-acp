/**
 * Theme-gated atmospheric surface depth, optical top hairline, hero aurora & chromatic copy,
 * focus ring accents, and engine-scoped Hero/Session AgentPresetLabel visibility rule.
 * - Zero literal neon colors: consumes CSS variables injected by presets.ts.
 * - Zero body[data-ds-dark-theme] or html[data-ds-theme-source] selectors.
 * - Zero ancestor :has() selectors or blanket canvas hiding.
 */
export const surfaceCss = `
/* ── Optical top-edge specular hairline & subtle conversation ambient wash (theme-gated) ── */
html[data-agy-theme-transitioning="true"] *:not([data-agy-hero-badge="true"]):not(.agy-acp-hero-caret):not(.agy-acp-hero-mark-halo),
html[data-agy-theme-transitioning="true"] *::before,
html[data-agy-theme-transitioning="true"] *::after {
  transition-duration: 0ms !important;
}

html[data-agy-theme]::after {
  content: "";
  position: fixed;
  inset: 0 0 auto;
  height: 1.5px;
  z-index: 20;
  pointer-events: none;
  background: linear-gradient(90deg, transparent 5%, var(--agy-acp-specular, var(--dsw-alias-link)) 50%, transparent 95%);
  opacity: .68;
}

html[data-agy-theme] [data-conversation-content] {
  background-image:
    radial-gradient(62% 46% at 50% 0%, var(--agy-acp-ambient-1, transparent), transparent 72%),
    radial-gradient(48% 36% at 78% 12%, var(--agy-acp-ambient-2, transparent), transparent 70%);
}

html[data-agy-theme][data-agy-scheme="dark"] [data-conversation-content] {
  background-image:
    radial-gradient(64% 48% at 50% 0%, var(--agy-acp-ambient-1, transparent), transparent 72%),
    radial-gradient(42% 38% at 22% 18%, var(--agy-acp-ambient-2, transparent), transparent 68%),
    radial-gradient(44% 38% at 80% 14%, color-mix(in srgb, var(--agy-neon-working, var(--dsw-alias-link)) 10%, transparent), transparent 68%);
}

/* ── Hero preset & session header AgentPresetLabel ("PTC 模式") auto-hide in Antigravity mode (engine-scoped) ── */
html[data-agy-engine="agy-acp"][data-agy-hide-preset="true"] [data-slot="conversation.hero.agentPreset"] {
  display: none !important;
}
html[data-agy-engine="agy-acp"] [data-slot="conversation.session.header.actions"] [data-slot-item][data-plugin="@deepseek-ai/dsh-client-ui-agent-preset"] {
  display: none !important;
}

/* ── Cold-boot provisional AGY binding: keep the fallback Hero unpainted until the retained engine is authoritative ── */
/* The controller sets the marker only while an AGY cold-boot hint is pending and no engine has bound yet;
   it is removed on binding, status failure/disable, timer expiry, and dispose. The ':not([data-agy-engine="agy-acp"])'
   is a hard guarantee that an active AGY/DOM theme is never hidden even if a marker removal races a paint. */
html[data-agy-theme-boot-pending="true"]:not([data-agy-engine="agy-acp"]) [data-conversation-content][data-content-phase="hero"] {
  visibility: hidden !important;
  pointer-events: none !important;
}

/* ── Hero Frame & Atmospheric Aurora Stage (theme-gated; never touches host canvas or adds isolation) ── */
.agy-acp-hero-frame {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  width: 100%;
  height: 100%;
}

html[data-agy-theme] .agy-acp-hero-aurora {
  contain: layout paint style;
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  overflow: hidden;
  background:
    radial-gradient(46% 36% at 50% 34%, color-mix(in srgb, var(--agy-neon-primary, var(--dsw-alias-link)) 14%, transparent), transparent 70%),
    radial-gradient(30% 26% at 34% 44%, color-mix(in srgb, var(--agy-neon-secondary, var(--dsw-alias-link)) 10%, transparent), transparent 70%),
    radial-gradient(32% 28% at 66% 42%, color-mix(in srgb, var(--agy-neon-working, var(--dsw-alias-link)) 11%, transparent), transparent 70%),
    radial-gradient(28% 24% at 52% 58%, var(--agy-acp-ambient-2, transparent), transparent 72%);
}

html[data-agy-theme][data-agy-scheme="dark"] .agy-acp-hero-aurora {
  background:
    radial-gradient(48% 36% at 50% 34%, color-mix(in srgb, var(--agy-neon-primary, var(--dsw-alias-link)) 22%, transparent), transparent 70%),
    radial-gradient(32% 26% at 32% 44%, color-mix(in srgb, var(--agy-neon-secondary, var(--dsw-alias-link)) 14%, transparent), transparent 70%),
    radial-gradient(34% 28% at 68% 40%, color-mix(in srgb, var(--agy-neon-working, var(--dsw-alias-link)) 17%, transparent), transparent 70%),
    radial-gradient(26% 24% at 56% 58%, var(--agy-acp-ambient-2, transparent), transparent 74%);
}

.agy-acp-hero-ascii {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 0;
  pointer-events: none;
}

html[data-agy-theme] .agy-acp-hero-frame > :not(.agy-acp-hero-aurora):not(.agy-acp-hero-ascii) {
  position: relative;
  z-index: 1;
}

/* ── Plan A Optical-Centered Hero Headline, Out-of-Flow Caret & Floating Badge (0px layout shift) ── */
[data-agy-hero-group="true"] {
  position: relative;
  display: inline-flex;
  align-items: center;
}

[data-agy-hero-title="true"] {
  font-weight: 500;
  letter-spacing: -0.015em;
  white-space: nowrap;
}

[data-agy-hero-badge="true"] {
  position: absolute;
  left: calc(100% + 10px);
  top: 50%;
  white-space: nowrap;
  transform: translateY(-50%) translateX(0) scale(1);
  transition:
    opacity 220ms cubic-bezier(.22, 1, .36, 1),
    transform 260ms cubic-bezier(.22, 1, .36, 1);
}

[data-agy-hero-badge="true"].agy-acp-hero-copy-fading {
  opacity: 0 !important;
  transform: translateY(-50%) translateX(-6px) scale(.9) !important;
}

.agy-acp-hero-caret {
  position: absolute;
  left: calc(100% + 2px);
  top: 50%;
  width: 2.2px;
  height: 1.05em;
  border-radius: 2px;
  background: var(--agy-neon-primary, var(--dsw-alias-link, currentColor));
  box-shadow: 0 0 10px color-mix(in srgb, var(--agy-neon-primary, var(--dsw-alias-link, currentColor)) 80%, transparent);
  pointer-events: none;
  opacity: 0;
  transform: translateY(-50%) scaleY(.72);
  transition:
    opacity 150ms ease,
    transform 180ms cubic-bezier(.22, 1, .36, 1);
  z-index: 4;
}

.agy-acp-hero-caret[data-active="true"] {
  opacity: 1;
  transform: translateY(-50%) scaleY(1);
}

/* ── Smooth cross-fade fallback for customized Hero headline & badge (no ancestor :has()) ── */
html[data-agy-engine] [data-agy-hero-role="title"] {
  transition: opacity var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, cubic-bezier(.4, 0, .2, 1));
}

[data-agy-hero-title="true"].agy-acp-hero-copy-fading {
  opacity: 0 !important;
  transition: opacity var(--ds-transition-duration, 170ms) var(--ds-ease-in-out, cubic-bezier(.4, 0, .2, 1)) !important;
}

/* ── Theme-gated Hero display title & badge styling via explicit semantic roles ── */
html[data-agy-theme][data-agy-engine="agy-acp"] [data-conversation-content][data-content-phase="hero"] [data-agy-hero-role="title"] {
  font-weight: 500;
  letter-spacing: -0.015em;
  background: var(--agy-hero-title-grad, linear-gradient(106deg, var(--dsw-alias-link) 0%, var(--agy-neon-primary, var(--dsw-alias-link)) 50%, var(--agy-neon-working, var(--dsw-alias-link)) 100%));
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

html[data-agy-theme][data-agy-engine="agy-acp"][data-agy-scheme="dark"] [data-conversation-content][data-content-phase="hero"] [data-agy-hero-role="title"] {
  filter: drop-shadow(0 2px 14px color-mix(in srgb, var(--agy-neon-primary, var(--dsw-alias-link)) 28%, transparent));
}

html[data-agy-theme][data-agy-engine="agy-acp"] [data-conversation-content][data-content-phase="hero"] [data-agy-hero-role="badge"] {
  border-color: var(--agy-hero-badge-border, var(--dsw-alias-border-l3));
  background: var(--agy-hero-badge-bg, var(--dsw-alias-bg-layer-2));
  color: var(--agy-hero-badge-ink, var(--dsw-alias-link));
}

/* ── Focus rings ── */
.agy-acp-engine-switch:focus-visible,
.agy-acp-theme-trigger:focus-visible,
.agy-acp-theme-option:focus-visible,
.agy-acp-tool-path:focus-visible,
.agy-acp-tool-detail > summary:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-link));
  outline-offset: 2px;
}

html[data-agy-theme] :is(.agy-acp-engine-switch, .agy-acp-theme-trigger, .agy-acp-theme-option):focus-visible {
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--agy-acp-specular, var(--dsw-alias-link)) 28%, transparent);
}

/* ── 0-GPU Static / Reduced Motion / High Contrast / Forced Colors ── */
html[data-agy-static="true"] .agy-acp-hero-aurora,
html[data-agy-static="true"] .agy-acp-hero-ascii,
html[data-agy-static="true"] .agy-acp-hero-caret {
  display: none !important;
}

html[data-agy-static="true"] [data-conversation-content][data-content-phase="hero"] [data-agy-hero-role="title"] {
  filter: none !important;
}

html[data-agy-static="true"] [data-agy-hero-role="title"],
html[data-agy-static="true"] [data-agy-hero-role="badge"],
html[data-agy-static="true"] [data-agy-hero-badge="true"],
html[data-agy-static="true"] .agy-acp-hero-copy-fading {
  transition: none !important;
}

@media (prefers-reduced-motion: reduce) {
  .agy-acp-hero-aurora,
  .agy-acp-hero-ascii,
  .agy-acp-hero-caret {
    display: none;
  }
  [data-conversation-content][data-content-phase="hero"] [data-agy-hero-role="title"] {
    filter: none !important;
  }
  [data-agy-hero-role="title"],
  [data-agy-hero-role="badge"],
  [data-agy-hero-badge="true"],
  .agy-acp-hero-copy-fading {
    transition: none !important;
  }
}

@media (prefers-contrast: more), (forced-colors: active) {
  .agy-acp-hero-aurora,
  .agy-acp-hero-ascii,
  .agy-acp-hero-caret,
  html[data-agy-theme]::after {
    display: none;
  }
  html[data-agy-theme] [data-conversation-content] {
    background-image: none;
  }
  html[data-agy-theme][data-agy-engine="agy-acp"] [data-conversation-content][data-content-phase="hero"] [data-agy-hero-role="title"] {
    background: none;
    color: var(--dsw-alias-label-primary);
    filter: none;
  }
  :is(.agy-acp-engine-switch, .agy-acp-theme-trigger, .agy-acp-theme-option):focus-visible {
    box-shadow: none !important;
  }
}
`
