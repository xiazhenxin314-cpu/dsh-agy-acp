/**
 * Atmospheric surface depth, Gemini Hero chromatic typography,
 * outward prismatic neon halo + rotating flowing light border for the Antigravity Hero composer,
 * click-to-spin star easter egg, smooth custom copy cross-fade, 0-GPU static mode,
 * and Hero preset visibility rule.
 * Zero CSS-module hash selectors; targets semantic DSH data-attributes and plugin classes only.
 */
export const surfaceCss = `
@property --agy-beam-angle {
  syntax: '<angle>';
  inherits: false;
  initial-value: 32deg;
}

@keyframes agy-beam-orbit {
  from { --agy-beam-angle: 0deg; }
  to { --agy-beam-angle: 360deg; }
}

@keyframes agy-star-joy-spin {
  0% { transform: scale(1) rotate(0deg); }
  10% { transform: scale(.90) rotate(-18deg); }
  38% { transform: scale(1.16) rotate(380deg); }
  68% { transform: scale(1.12) rotate(760deg); }
  88% { transform: scale(1.04) rotate(1096deg); }
  100% { transform: scale(1) rotate(1080deg); }
}

@keyframes agy-star-halo-bloom {
  0%, 100% { opacity: .68; transform: scale(1); }
  40% { opacity: 1; transform: scale(1.38); }
  75% { opacity: .90; transform: scale(1.20); }
}

/* ── Theme optical accents & ambient top-edge specular hairline ── */
html[data-agy-theme="gemini-optical"] {
  --agy-acp-specular: #60a5fa;
  --agy-acp-ambient-1: rgba(49, 134, 255, .10);
  --agy-acp-ambient-2: rgba(168, 85, 247, .07);
}
html[data-agy-theme="prism-titanium"] {
  --agy-acp-specular: #93c5fd;
  --agy-acp-ambient-1: rgba(96, 165, 250, .07);
  --agy-acp-ambient-2: rgba(56, 189, 248, .05);
}
html[data-agy-theme="editorial-warm"] {
  --agy-acp-specular: #e59377;
  --agy-acp-ambient-1: rgba(217, 119, 87, .08);
  --agy-acp-ambient-2: rgba(234, 179, 8, .05);
}
html[data-agy-theme]::after {
  content: "";
  position: fixed;
  inset: 0 0 auto;
  height: 1.5px;
  z-index: 20;
  pointer-events: none;
  background: linear-gradient(90deg, transparent 5%, var(--agy-acp-specular) 50%, transparent 95%);
  opacity: .68;
}
html[data-agy-theme] [data-conversation-content] {
  background-image:
    radial-gradient(62% 46% at 50% 0%, var(--agy-acp-ambient-1), transparent 72%),
    radial-gradient(48% 36% at 78% 12%, var(--agy-acp-ambient-2), transparent 70%);
}
html[data-agy-theme="gemini-optical"][data-agy-scheme="dark"] [data-conversation-content],
html[data-agy-theme="gemini-optical"] body[data-ds-dark-theme] [data-conversation-content] {
  background-image:
    radial-gradient(64% 48% at 50% 0%, rgba(49, 134, 255, .18), transparent 72%),
    radial-gradient(42% 38% at 22% 18%, rgba(56, 189, 248, .10), transparent 68%),
    radial-gradient(44% 38% at 80% 14%, rgba(168, 85, 247, .12), transparent 68%);
}

/* ── Hero preset & session header AgentPresetLabel ("PTC 模式") auto-hide in Antigravity mode ── */
html[data-agy-engine="agy-acp"][data-agy-hide-preset="true"] [data-slot="conversation.hero.agentPreset"] {
  display: none !important;
}
html[data-agy-engine="agy-acp"] [data-slot="conversation.session.header.actions"] [data-slot-item][data-plugin="@deepseek-ai/dsh-client-ui-agent-preset"] {
  display: none !important;
}

/* ── Antigravity Hero Frame & Atmospheric Aurora Stage ── */
.agy-acp-hero-frame {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  width: 100%;
  height: 100%;
  isolation: isolate;
}
.agy-acp-hero-frame[data-agy-hero-active="true"] canvas {
  opacity: 0 !important;
  pointer-events: none !important;
}
.agy-acp-hero-aurora {
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  overflow: hidden;
  background:
    radial-gradient(46% 36% at 50% 34%, rgba(49, 134, 255, .14), transparent 70%),
    radial-gradient(30% 26% at 34% 44%, rgba(251, 188, 4, .09), transparent 70%),
    radial-gradient(32% 28% at 66% 42%, rgba(168, 85, 247, .11), transparent 70%),
    radial-gradient(28% 24% at 52% 58%, rgba(52, 168, 83, .08), transparent 72%);
}
html[data-agy-scheme="dark"] .agy-acp-hero-aurora,
body[data-ds-dark-theme] .agy-acp-hero-aurora {
  background:
    radial-gradient(48% 36% at 50% 34%, rgba(49, 134, 255, .24), transparent 70%),
    radial-gradient(32% 26% at 32% 44%, rgba(56, 189, 248, .14), transparent 70%),
    radial-gradient(34% 28% at 68% 40%, rgba(168, 85, 247, .19), transparent 70%),
    radial-gradient(26% 24% at 56% 58%, rgba(234, 67, 53, .11), transparent 74%);
}
.agy-acp-hero-frame > :not(.agy-acp-hero-aurora) {
  position: relative;
  z-index: 1;
}

/* ── Hero Gemini Brand Mark (Clickable 2s Spin Easter Egg) & Chromatic Display Title ── */
.agy-acp-hero-mark {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  border-radius: 999px;
  cursor: pointer;
  user-select: none;
  outline: none;
}
.agy-acp-hero-mark:focus-visible {
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-link) 45%, transparent);
}
.agy-acp-hero-mark-halo {
  position: absolute;
  inset: -6px;
  border-radius: 999px;
  pointer-events: none;
  background: conic-gradient(from 40deg, rgba(49, 134, 255, .42), rgba(52, 168, 83, .30), rgba(251, 188, 4, .34), rgba(234, 67, 53, .34), rgba(168, 85, 247, .38), rgba(49, 134, 255, .42));
  filter: blur(11px);
  opacity: .52;
  transition: opacity 220ms cubic-bezier(.22, 1, .36, 1), transform 220ms cubic-bezier(.22, 1, .36, 1);
}
html[data-agy-scheme="dark"] .agy-acp-hero-mark-halo,
body[data-ds-dark-theme] .agy-acp-hero-mark-halo {
  opacity: .75;
}
.agy-acp-hero-mark-star {
  position: relative;
  z-index: 1;
  transition: transform 240ms cubic-bezier(.22, 1, .36, 1);
}
.agy-acp-hero-mark:hover:not([data-spinning="true"]) .agy-acp-hero-mark-star {
  transform: scale(1.08) rotate(12deg);
}
.agy-acp-hero-mark:hover:not([data-spinning="true"]) .agy-acp-hero-mark-halo {
  opacity: .92;
  transform: scale(1.12);
}
.agy-acp-hero-mark[data-spinning="true"] .agy-acp-hero-mark-star {
  animation: agy-star-joy-spin 2000ms cubic-bezier(.22, 1, .36, 1) 1;
}
.agy-acp-hero-mark[data-spinning="true"] .agy-acp-hero-mark-halo {
  animation: agy-star-halo-bloom 2000ms cubic-bezier(.22, 1, .36, 1) 1;
}
.agy-acp-hero-whale-wrap {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.agy-acp-hero-whale {
  display: block;
  color: var(--dsw-alias-label-primary);
}

/* Smooth cross-fade for customized Hero headline & badge */
html[data-agy-engine] [data-conversation-content][data-content-phase="hero"] span:has(> [data-slot="conversation.hero.brand.mark"]) + span > span {
  transition: opacity 230ms cubic-bezier(.22, 1, .36, 1), transform 230ms cubic-bezier(.22, 1, .36, 1);
}
.agy-acp-hero-copy-fading {
  opacity: 0 !important;
  transform: translateY(3px) !important;
  transition: opacity 170ms cubic-bezier(.22, 1, .36, 1), transform 170ms cubic-bezier(.22, 1, .36, 1) !important;
}

/* Transform the Hero display title & preview badge into Gemini optical styling in Antigravity mode */
html[data-agy-engine="agy-acp"] [data-conversation-content][data-content-phase="hero"] span:has(> [data-slot="conversation.hero.brand.mark"]) + span > span:first-child {
  font-weight: 600;
  letter-spacing: -0.025em;
  background: linear-gradient(106deg, #1d4ed8 0%, #3186ff 32%, #7c3aed 68%, #db2777 100%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
html[data-agy-engine="agy-acp"][data-agy-scheme="dark"] [data-conversation-content][data-content-phase="hero"] span:has(> [data-slot="conversation.hero.brand.mark"]) + span > span:first-child,
html[data-agy-engine="agy-acp"] body[data-ds-dark-theme] [data-conversation-content][data-content-phase="hero"] span:has(> [data-slot="conversation.hero.brand.mark"]) + span > span:first-child {
  background: linear-gradient(106deg, #e0f2fe 0%, #60a5fa 28%, #a78bfa 62%, #f472b6 100%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  filter: drop-shadow(0 2px 14px rgba(77, 139, 255, .28));
}
html[data-agy-engine="agy-acp"] [data-conversation-content][data-content-phase="hero"] span:has(> [data-slot="conversation.hero.brand.mark"]) + span > span:last-child:not(:first-child) {
  border-color: rgba(77, 139, 255, .32);
  background: linear-gradient(135deg, rgba(49, 134, 255, .13), rgba(168, 85, 247, .12));
  color: #2563eb;
}
html[data-agy-engine="agy-acp"][data-agy-scheme="dark"] [data-conversation-content][data-content-phase="hero"] span:has(> [data-slot="conversation.hero.brand.mark"]) + span > span:last-child:not(:first-child),
html[data-agy-engine="agy-acp"] body[data-ds-dark-theme] [data-conversation-content][data-content-phase="hero"] span:has(> [data-slot="conversation.hero.brand.mark"]) + span > span:last-child:not(:first-child) {
  border-color: rgba(125, 211, 252, .34);
  background: linear-gradient(135deg, rgba(49, 134, 255, .22), rgba(168, 85, 247, .20));
  color: #93c5fd;
}

/* ── Antigravity Hero Composer Card: Opaque Inner Surface + Strict Outward Prismatic Neon Halo ── */
/* Keep z-index: auto so [data-composer-card] does NOT form a stacking context; ::after (z-index: -1) paints strictly behind the opaque card background. */
html[data-agy-engine="agy-acp"] [data-conversation-content][data-content-phase="hero"] [data-composer-card] {
  position: relative;
  overflow: visible !important;
  z-index: auto;
  background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1)) !important;
  border-color: transparent !important;
  box-shadow:
    0 12px 36px -10px rgba(49, 134, 255, .24),
    0 0 28px -6px rgba(168, 85, 247, .16),
    0 0 0 1px rgba(49, 134, 255, .12);
  transition: box-shadow 220ms cubic-bezier(.22, 1, .36, 1);
}
html[data-agy-engine="agy-acp"][data-agy-scheme="dark"] [data-conversation-content][data-content-phase="hero"] [data-composer-card],
html[data-agy-engine="agy-acp"] body[data-ds-dark-theme] [data-conversation-content][data-content-phase="hero"] [data-composer-card] {
  box-shadow:
    0 16px 46px -10px rgba(49, 134, 255, .40),
    0 0 38px -6px rgba(56, 189, 248, .24),
    0 0 44px -10px rgba(168, 85, 247, .26);
}
html[data-agy-engine="agy-acp"] [data-conversation-content][data-content-phase="hero"] [data-composer-card]::before {
  content: "";
  position: absolute;
  inset: -1.5px;
  border-radius: inherit;
  padding: 1.75px;
  pointer-events: none;
  z-index: 2;
  background: conic-gradient(
    from var(--agy-beam-angle),
    #3186ff 0deg,
    #38bdf8 62deg,
    #34a853 128deg,
    #fbbc04 192deg,
    #ea4335 252deg,
    #a855f7 308deg,
    #3186ff 360deg
  );
  -webkit-mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
  -webkit-mask-composite: xor;
  mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
  mask-composite: exclude;
  opacity: .84;
  animation: agy-beam-orbit 6.4s linear infinite;
  transition: opacity 220ms cubic-bezier(.22, 1, .36, 1);
}
html[data-agy-engine="agy-acp"] [data-conversation-content][data-content-phase="hero"] [data-composer-card]::after {
  content: "";
  position: absolute;
  inset: -5px;
  border-radius: inherit;
  pointer-events: none;
  z-index: -1;
  background: conic-gradient(
    from var(--agy-beam-angle),
    rgba(49, 134, 255, .85) 0deg,
    rgba(56, 189, 248, .85) 68deg,
    rgba(52, 168, 83, .72) 132deg,
    rgba(251, 188, 4, .72) 196deg,
    rgba(234, 67, 53, .75) 254deg,
    rgba(168, 85, 247, .85) 310deg,
    rgba(49, 134, 255, .85) 360deg
  );
  filter: blur(18px);
  opacity: .20;
  animation: agy-beam-orbit 6.4s linear infinite;
  transition: opacity 220ms cubic-bezier(.22, 1, .36, 1);
}
html[data-agy-engine="agy-acp"][data-agy-scheme="dark"] [data-conversation-content][data-content-phase="hero"] [data-composer-card]::after,
html[data-agy-engine="agy-acp"] body[data-ds-dark-theme] [data-conversation-content][data-content-phase="hero"] [data-composer-card]::after {
  opacity: .38;
}
html[data-agy-engine="agy-acp"] [data-conversation-content][data-content-phase="hero"] [data-composer-card]:focus-within::before {
  opacity: 1;
  animation-duration: 3.8s;
}
html[data-agy-engine="agy-acp"] [data-conversation-content][data-content-phase="hero"] [data-composer-card]:focus-within::after {
  opacity: .34;
  animation-duration: 3.8s;
}
html[data-agy-engine="agy-acp"][data-agy-scheme="dark"] [data-conversation-content][data-content-phase="hero"] [data-composer-card]:focus-within::after,
html[data-agy-engine="agy-acp"] body[data-ds-dark-theme] [data-conversation-content][data-content-phase="hero"] [data-composer-card]:focus-within::after {
  opacity: .56;
}

/* Subtle calm aurora hairline for active docked Antigravity chat composer */
html[data-agy-engine="agy-acp"] [data-conversation-content][data-content-phase="active"] [data-composer-card]:focus-within {
  box-shadow: 0 0 0 1.5px rgba(49, 134, 255, .42), 0 8px 24px -10px rgba(49, 134, 255, .28);
}

/* ── 0-GPU Static Visual Mode ── */
html[data-agy-static="true"] [data-conversation-content][data-content-phase="hero"] [data-composer-card]::before {
  animation: none !important;
  --agy-beam-angle: 32deg;
  opacity: .9;
  transition: none !important;
}
html[data-agy-static="true"] [data-conversation-content][data-content-phase="hero"] [data-composer-card]::after,
html[data-agy-static="true"] .agy-acp-hero-mark-halo {
  display: none !important;
  animation: none !important;
  filter: none !important;
}
html[data-agy-static="true"] [data-conversation-content][data-content-phase="hero"] [data-composer-card] {
  box-shadow: 0 0 0 1px rgba(49, 134, 255, .22) !important;
  transition: none !important;
}
html[data-agy-static="true"] [data-conversation-content][data-content-phase="hero"] span:has(> [data-slot="conversation.hero.brand.mark"]) + span > span:first-child {
  filter: none !important;
}
html[data-agy-static="true"] .agy-acp-hero-mark-star,
html[data-agy-static="true"] .agy-acp-brand-gemini,
html[data-agy-static="true"] .agy-acp-brand-whale {
  animation: none !important;
  transition: none !important;
  filter: none !important;
}
html[data-agy-static="true"] .agy-acp-hero-mark:hover .agy-acp-hero-mark-star {
  transform: none;
}

/* ── Focus rings ── */
.agy-acp-engine-switch:focus-visible, .agy-acp-theme-trigger:focus-visible,
.agy-acp-theme-option:focus-visible, .agy-acp-tool-path:focus-visible, .agy-acp-tool-detail > summary:focus-visible {
  outline: 2px solid var(--dsw-alias-link); outline-offset: 2px;
}
html[data-agy-theme] :is(.agy-acp-engine-switch, .agy-acp-theme-trigger, .agy-acp-theme-option):focus-visible {
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--agy-acp-specular) 28%, transparent);
}

@media (prefers-reduced-motion: reduce) {
  html[data-agy-engine="agy-acp"] [data-conversation-content][data-content-phase="hero"] [data-composer-card]::before,
  html[data-agy-engine="agy-acp"] [data-conversation-content][data-content-phase="hero"] [data-composer-card]::after {
    animation: none;
    --agy-beam-angle: 32deg;
  }
  .agy-acp-hero-mark-star, .agy-acp-hero-mark-halo,
  html[data-agy-engine] [data-conversation-content][data-content-phase="hero"] span:has(> [data-slot="conversation.hero.brand.mark"]) + span > span {
    animation: none;
    transition: none;
  }
}
`
