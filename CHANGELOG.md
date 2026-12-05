# Changelog

All notable changes to `@xiaoxia/dsh-agy-acp` are documented in this file.

## [0.1.0] - 2026-12-05

### Added — Phase 6: Subpath MCP Modules, Dual-Engine UX, Auth & Truthful Trajectory

- **Three Modular Subpath Plugins (`cordis.patch.yml` & `package.json` `exports`)**:
  - `@xiaoxia/dsh-agy-acp/memory` (`agy-acp-memory`): Captures per-`DSH_HOME` `deployment:soul` and `deployment:memory` sections via `system-prompt/assemble`, forwards them via ACP `_meta.antigravity.systemPrompt.append`, and toggles together (`soulMemoryEnabled`) with `memory_*` MCP tools (`memory_recall`, `memory_write_root`, `memory_write_logfile`, `memory_correct`, `memory_creator`).
  - `@xiaoxia/dsh-agy-acp/cordis` (`agy-acp-cordis`): Exposes `cordis_inspect`, `plugin_manager`, and `plugin_market` over MCP while hard-excluding `run_code` across snapshot, catalog listing, and execution; adds a compact Hero `Cordis` toggle (`conversation.hero.options`, hidden outside Antigravity mode and locked after Turn 1).
  - `@xiaoxia/dsh-agy-acp/present` (`agy-acp-present`): Exposes DSH's native `present` deliverable tool over MCP and guarantees `deliverables/presented` session event emission so Chat renders file cards.
  - **Loopback HTTP+SSE MCP Bridge (`src/host/mcp/mcp-bridge.ts`)**: Zero-dependency `127.0.0.1:0` server with per-tenant `timingSafeEqual` Bearer auth, immediate `text/event-stream` responses, 15s `: keepalive` heartbeats, and `AbortSignal` disconnect cleanup.
- **Truthful Antigravity Trajectory (`src/host/adapter/trajectory-prompt.ts`, `src/host/tools/proxy-registry.ts`)**:
  - Replaces `system-prompt/assemble` sections for `agy-acp` turns after `./memory` capture so DSH Trajectory shows only `antigravity:runtime` (enabled MCP tools summary) plus forwarded `SOUL/MEMORY`, eliminating unforwarded DSH core identity prompts.
  - Ensures `agent/created` falls back to `agentDefaultModel` and reacts to `tools/change` on unlocked blank sessions so native DSH tools are restricted before Turn 1 `ToolStep.capture()` and never leak into Trajectory's `Tools` tab.
- **Dual-Engine Visual Overhaul (`/gemini-frontend-design`)**:
  - **Brand Marks & `Antigravity` Copy**: Pure-vector 4-color Gemini Aurora sparkle (`icon.svg`, `BrandIcons.tsx`) and DeepSeek blue whale across top-left engine switch, 56px rail, Plugins Manager, Settings left nav, Hero, and sidebar session rows; unified user-facing copy to `Antigravity`.
  - **Independent Per-Engine Skins**: Replaced conflicting `manualOverride` / `agyAutoLink` logic with independently persisted `dshTheme` and `agyTheme` presets across upgraded optical Light/Dark palettes (`Gemini Optical`, `Prism Titanium`, `Editorial Warm`, `DSH Native`).
  - **Hero Craft & 0-GPU Degradation**: Opaque high-contrast composer interior inside an outward prismatic neon halo + `@property` rotating border (`surface-css.ts`), **Static visual mode (0-GPU)** toggle (`staticVisualMode`), per-`DSH_HOME` customizable Hero headline & badge (`heroTitle`, `heroBadge`) with smooth cross-fade (`useHeroCopySync.ts`), clickable 2-second spinning Gemini star easter egg, and Hero Agent Preset auto-hide (`hideHeroPresetInAgy`).
  - **Sidebar Engine Badges & Filtering**: Session rows display blue whale / Gemini sparkle (`sidebar.session.row.leading`, `trailing`, `hover`) with engine-synced filtering (`filterSidebarByEngine`) and smart overflow-button hiding (`overflow-sync.ts`).
  - **Model Selector Family Isolation**: Filters `[data-model-menu]` cleanly without colliding on `conversation.input.model` child slots (preserving `@xiaoxia/dsh-model-badges`): Antigravity mode lists only `Antigravity ACP` models and hides Agent Teams; DeepSeek Harness mode hides `Antigravity ACP` and keeps Agent Teams.
- **Dedicated `Antigravity` Settings Tab (`settings.section` + `settings.section.icon`)**:
  - Shows live sign-in status, persisted email captured from official `agy acp --login` output (`accountEmail`), Google AI plan tier, full `agy usage --json` quota groups (`Gemini Models` & `Claude and GPT models`), browser Google login with password-masked authorization-code paste via `stdin` (no SSH required), auto-collapsing login drawer after sign-in, two-step ACP `logout`, and clean greyed-out disabled styling for unloaded sub-plugins.

### Fixed — Independent Code Reviews & Live Verification

- Fixed all 4 P1 and 6 P2 findings from Phase 6 independent code review (`代码审查报告/20261205-Phase6独立审查与处置.md`): chunk-split OAuth URL parsing, hung `--login` timeout kill & `loginLifetimeTimer.unref()`, `McpBridge` error/keepalive/close race guards, `agyAcpRuntime` projection `stateVersion: 2`, stale tier cleanup on external sign-out, `?refresh=1` cache bypass, `memory.ts` `agent/disposed` cleanup, ephemeral tenant `finally` release, and consistent `getOptionalService(ctx, 'agents')` usage.
- Fixed sequential `updateConfig` drops via a single-flight coalescing queue in `store.ts`.
- Verified `pnpm run typecheck`, `pnpm run build` (`clean: false`), `verify_dsh_plugin.py .` (0 errors, 0 warnings), `95/95` unit tests across `14` suites, outer `check-mount` & `check:standard`, and headless Chrome 152 E2E visual & Trajectory inspection on `:3182`.

### Added — Phase 1–5: Initial Baseline (`83434e9`)

- Initial `@xiaoxia/dsh-agy-acp` bundle scaffolding following `/dsh-plugin-standard` (Host / Shared / Client separation, `tsdown` client build with `clean: false`, 36×36 SVG icons, EN/ZH locales).
- `AgyProcessPool`, `AcpAgentLink` (`@agentclientprotocol/sdk` ACP v1 `stdio`), `AcpSessionStore` (`storageDomain`), `TurnBridgeManager`, `AgyAcpLlmAdapter`, `bridgeAcpPermission`, and `compaction-guard`.
- Turn-1 model-family hard gate (`agyAcpRuntime` projection + `selectModel` RPC guard + `agent/pre-step` / `llm/stream` backstops).
- Top-left Deep Blue -> Neon engine switch (`sidebar.session.action`, `shell.leading`, `conversation.input.left`), hybrid token theme engine (`./themes`), and ACP tool cards (`acp_read`, `acp_edit`, `acp_execute`).
- Independent Phase 1–5 code review & fixes (`代码审查报告/20261205-独立审查与处置.md`) and initial `:3182` / `:3181` live validation.
