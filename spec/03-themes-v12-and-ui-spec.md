# Spec 03: Dual-Engine Visual Shell, Themes Blueprint v1.2 & Live Calibration

> Reconciles all user UI/aesthetic requirements across the session with `docs/themes-visual-blueprint.md` (v1.2), `docs/themes-ecosystem-triage.md` (Option 2, `D1–D7`), and the live `:3181` visual calibration fixes (`commit d424094`).

---

## 1. Left-Sidebar Dual-Engine Toggle & Session Filtering (`sidebar-session`, `sidebar-sessions`)

- **Slot & Design (`EngineToggleBar.tsx`, `BrandIcons.tsx`)**:
  - Mounted via `sidebar.session.action` HOC near `"新会话"` (without patching un-slotted areas between `"更多"` and `"工作区"`).
  - Visual switch transitions from **DeepSeek Deep Blue** to **Antigravity Neon**, displaying custom crisp SVG brand marks beside the slider:
    - **DeepSeek Harness**: Custom DeepSeek Whale mark (`WhaleMark`, inline SVG).
    - **Antigravity**: 4-color Gemini Aurora Sparkle (`GeminiAuroraMark`, inline SVG — also reused as `icon.svg`, Settings navigation icon, Hero mark, and Antigravity session badges).
  - Blank session -> updates active target engine (`POST /api/agy-acp/session-engine`); locked session -> clicking the switch immediately creates/opens a new blank session under the target engine (no confirmation popover; with fallback when the locked session is in `Ungrouped`) while leaving the old session's Turn-1 lock untouched.
- **Unified User Workspaces & Sidebar Session Badges (`SessionEngineBadge.tsx`, `overflow-sync.ts`)**:
  - Workspaces stay unified around the user's directories (no engine-exclusive workspaces); both DSH (whale icon) and Antigravity (four-color star) sessions appear side by side by default (`filterSidebarByEngine` default `false`, with optional single-engine filtering retained in Settings).
  - Row engine classification merges durable `agySessionIds` with live `sessions.list` summary `projectionValues.agyAcpRuntime` so forked AGY sessions are classified immediately without requiring a status refresh.
  - `overflow-sync.ts`: Reconciles empty hidden-session overflow counters when `filterSidebarByEngine` is enabled so sidebar groups never display a spurious `"展开其余"` toggle when zero hidden sessions remain.

---

## 2. Hero Branding, Customization & Accessibility (`conversation-hero`, `HeroCordisToggle.tsx`, `useHeroCopySync.ts`)

- **Custom Hero Headline & Badge (`heroTitle` / `heroBadge`)**:
  - Configurable in Antigravity Settings and persisted per `DSH_HOME` (`configEditor.edit`).
  - Active **only** in Antigravity mode; switches with smooth fade-in / fade-out transitions rather than abrupt text snaps.
- **Hero Agent Preset Auto-Hide (`hideHeroPresetInAgy`)**: Default `true`; hides the DSH-only Hero Agent Preset selector while Antigravity ACP is active to avoid user confusion.
- **Hero Cordis Toggle (`HeroCordisToggle.tsx`)**:
  - Compact pill toggle (`"Cordis"`) inside the Hero bar when `@xiaoxia/dsh-agy-acp/cordis` is enabled and Antigravity mode is active; hidden in DSH mode.
  - Enables `cordis_inspect`, `plugin_manager`, and `plugin_market` for that session (strictly excluding `run_code`).
- **Four-Point Star Easter Egg & `0-GPU` Static Toggle**:
  - Clicking the Hero four-point Aurora star triggers a rhythmic 2-second spin animation.
  - `staticVisualMode` (`0-GPU require`) switch in Antigravity Settings toggles `html[data-agy-static="true"]`, cleanly disabling continuous GPU animations, blur filters, and rising particles while maintaining full readability and color contrast.

---

## 3. Themes Blueprint v1.2 Architecture (`./themes`, `src/client/features/theme-engine/`)

- **Engine Activation & Option 2 Architecture (`controller.ts`)**:
  - Full theme engine activates only when the optional `@xiaoxia/dsh-agy-acp/themes` subpath plugin is enabled (exposed via `/api/agy-acp/status` -> `themesEnabled`).
  - **Independent Per-Engine Persistence**: `dshTheme` (default `'dsh-native'`) and `agyTheme` (default `'gemini-optical'`) persist independently so switching back and forth between DSH and Antigravity never corrupts or resets either engine's chosen skin.
  - **Authoritative Light/Dark Resolution (`ThemeRuntime`)**: Resolves host `colorScheme` authoritatively via `ctx.theme.mode` / DOM polarity classes instead of guessing with fragile media-query fallbacks.
  - **Atomic Theme Switching (`theme:transitioning`)**: Coordinates `ctx.theme.overrideTokens(...)` and `html[data-agy-theme]` updates within a guarded transition window (`html[data-agy-theme-transitioning="true"]` cleared on next animation frame).
- **4 Theme Presets & 164 Tokens (`presets.ts`, `surface-css.ts`, `priority.ts`)**:
  - `dsh-native`, `gemini-optical` (default AGY theme), `prism-titanium`, `editorial-warm`.
  - Complete light + dark palette token sets audited for WCAG contrast fidelity (P0 light/dark contrast pairs closed; zero GPL-3.0 code copied from `refer/obsidian-prism`).
  - `surface-css.ts` styles surface depth, Hero title typography gradient (`--agy-hero-title-grad`), and **readable main-input text legibility** regardless of vivid perimeter glow.
- **ThemePicker & Paradigm C Brand Glyph (`ThemePicker.tsx`, `ThemeSettings.tsx`, `GlyphMark.tsx`, `glyph-css.ts`)**:
  - `ThemePicker` implements the ARIA toolbar/radiogroup quartet (`role`, `aria-checked`/`aria-selected`, roving `tabIndex`, Left/Right/Home/End keyboard navigation) plus `resetDefaults`.
  - `GlyphMark` renders Paradigm C crisp geometric glyphs without heavy text/style tags.

---

## 4. Composer Neon Flow & Live `:3181` Visual Calibration (`composer-state.ts`, `composer-css.ts`, `slots/conversation-input/register.tsx`)

### 6-State Composer Visual FSM (`composer-state.ts`)
Pure decision table + per-card debounced state machine with zero DOM text scraping (`activeEditingInputs` tracked via `WeakSet<HTMLElement>`):
- **Visual States**: `'hidden' | 'idle-empty' | 'focused-idle' | 'typing-active' | 'submitting' | 'model-working' | 'error-or-locked'` (6 visible non-hidden states + `'hidden'`).
- **Timing Constants**:
  - `COMPOSER_SUBMITTING_ENTER_MS = 60`
  - `COMPOSER_WORKING_ENTER_MS = 120`
  - `COMPOSER_WORKING_EXIT_MS = 220`
  - `COMPOSER_IDLE_CLEAR_MS = 100`
  - `COMPOSER_BLUR_RECHECK_MS = 80`
- Stamps `data-agy-composer-state`, `data-agy-composer-phase`, `data-agy-composer-run`, etc. without ever reading or mirroring draft text into DOM attributes.

### Critical Live `:3181` Calibration Fixes (`d424094`)
Real-machine screenshots from `dsh-xiazhenxin :3181` uncovered and resolved five concrete defects:
1. **Strict Cordis Service Crash Guard (`createOptionalBlockService`)**:
   - Accessing `ctx.conversation` inside an un-injected scope throws `Error: cannot get property "conversation" without inject` under strict Cordis proxies.
   - `conversation-input/register.tsx` isolates optional service resolution inside `ctx.inject(['conversation'], ...)` with graceful fallback so `composer:overlay` always mounts cleanly.
2. **Host `<Anchor data-slot-item>` Wrapper Penetration (`composer-css.ts`)**:
   - DSH's `ScopedSlotOutlet` wraps slot blocks inside `<div data-slot-item="" style="display: contents">`.
   - Card parent matching uses `:has(> [data-composer-overlay] [data-agy-composer-overlay])` (matching both direct and `[data-slot-item]`-wrapped overlay roots).
3. **`superellipse(1.5)` Corner Parity**:
   - Early square corners showed visible corner gaps against DSH's organic pill surface (`corner-shape.css`).
   - `.agy-acp-composer-ring` and `.agy-acp-composer-aura` strictly bind to `inset: 0`, `border-radius: var(--dsw-radius-panel, 28px)`, and `corner-shape: var(--dsw-corner-shape, superellipse(1.5))`.
4. **Mouse-Click Focus Outline Removal**:
   - Removed jarring solid blue ring on pointer focus; `2px` focus indicator (`:focus-visible`) is restricted strictly to `html[data-input-modality="keyboard"]`.
5. **Thunder Rainbow Perimeter + Outer Aura + Rising Glyph Sparks (`motion-policy.ts`)**:
   - Restored vivid Thunder Rainbow spectrum (`--agy-ring-prism`, `--agy-aura-prism`, `--agy-hero-title-grad`) across perimeter ring and soft outer `.agy-acp-composer-aura` halo.
   - Added compositor-only rising symbol sparks (`.agy-acp-composer-sparks` animating only `transform` and `opacity`).
   - All ambient/halo/particle motion is completely suppressed under `html[data-agy-static="true"]`, `@media (prefers-reduced-motion: reduce)`, `@media (prefers-contrast: more)`, and `@media (forced-colors: active)`.
