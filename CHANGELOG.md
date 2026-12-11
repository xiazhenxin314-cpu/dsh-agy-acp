# Changelog

All notable changes to `@xiaoxia/dsh-agy-acp` are documented in this file.

## [Unreleased] — Unified `@xiaoxia/dsh-agy-acp/bridge` (4-in-1 Tools & Context Bridge)

- **4-in-1 Submodule Consolidation**: Replaced the 4 legacy bridge subpath plugins (`./memory`, `./cordis`, `./present`, `./image-gen`) with a single Cordis sub-plugin `@xiaoxia/dsh-agy-acp/bridge` (`agy-acp-bridge`). Core (`src/host/`) now holds only a thin IoC hook (`BridgeHostContract`) with zero hardcoded third-party plugin knowledge.
- **Adapter Isolation & Stability**: Added `ThirdPartyBridgeAdapter` + `AdapterSupervisor` (`src/host/bridge/adapters/{present,soul-memory,image-gen}.ts`) so third-party tool hotplug or single-adapter failures degrade in isolation without crashing core or sibling adapters. All tool execution flows through `ctx.tools.execute()` without `log`.
- **Unified Settings Tab (「工具&上下文」)**: Added the `tools-context` sub-tab under Settings → Antigravity with (1) DSH Cordis suite top bar (`run_code` hard-excluded), (2) progressive non-PTC DSH Preset tool disclosure (`@deepseek-ai/dsh-tool-registry-ptc` strictly filtered out), (3) third-party tool pool with provenance & adapter health, and (4) unified draggable vertical Context card list merging per-`$DSH_HOME` single-`.md` files (`$DSH_HOME/dsh-agy-acp/`) and plugin contexts by `order`, appended strictly via `_meta.antigravity.systemPrompt.append`.
- **Durable Per-`$DSH_HOME` Storage**: Persists `BridgeConfigV1` via `ctx.storageDomain` (`defineDomain` table `agy_acp_bridge`) under each `$DSH_HOME/storages`, guaranteeing zero cross-home context leakage.
- **Migration**: Existing profiles referencing `agy-acp-memory`, `agy-acp-cordis`, `agy-acp-present`, or `agy-acp-image-gen` should replace those 4 entries with `agy-acp-bridge` (`@xiaoxia/dsh-agy-acp/bridge`), as shipped in `cordis.patch.yml`.

## [Unreleased] — AGY trajectory, background waits, and compaction

- **Trajectory:** Record canonical DSH turns and real tool results. Map only verified AGY write, edit, and shell calls to native cards; reads use the generic card and subagent calls use a dedicated AGY card.
- **Usage:** Read exact model-call counters from AGY's local database and reconcile them with the ACP response. A missing or unrecognizable row is not reported as zero.
- **Waiting:** Yield a quiet subagent wait to one native background job. Resume the same ACP request with a localized AGY notice. Confirm cancellation before reusing the conversation.
- **Compaction:** DSH uses the current AGY conversation's own `/compact` summary. The same DSH entry runs automatically at 38% occupancy or after detecting AGY compacting mid-turn. If AGY's own summary cannot be verified, compaction fails without substituting another model.
- **Contracts:** Separate runtime, telemetry, and workbench types without changing their wire fields; share the telemetry endpoint constant.

## [Unreleased] — Independent AGY `/` skill source and automatic discovery

- **Client `/` skill source (`agy-skill`)**: Registered an optional `dsh-client-ui-input-trigger` `/` source in `agy-acp` sessions (`registerAgySkills` + `AgySkillStore` + `createAgySkillSource`), isolating local `'agy-acp'` localization (`skill.groupTitle` via candidate `section` + `showGroupTitle: false`) without touching `'slash.menu'`.
- **Automatic refresh & `ui-skill` gating**: Syncs skills automatically across pre-Turn-1 warm, Turn 1 lock transitions, engine toggles, optimistic overlays, `blank-engine-carry`, rollback, and cooldown-bounded background revalidation (no manual refresh button). Gates stock DSH `ui-skill` (`candidates`, `warm`, `lexicon`, `openReference`) across Cordis proxies and mount orders while restoring descriptors and triggering controller lexicon/menu recomputation cleanly on teardown.
- **Host isolation & disk discovery**: `sessionSkillCatalog.list` returns `{ skills: [] }` for AGY sessions while leaving DSH sessions untouched; `/api/agy-acp/commands` fails closed on missing/non-AGY sessions, aborts only on premature response close (`res.once('close')` with `!res.writableEnded`), and drives async mtime-fingerprinted disk discovery per `cwd` with `AgyProcessPool.refreshCommands` concurrency isolation, empty-list clearing, and `commandsRevision` tracking.

## [Unreleased] — Freeze recovery and new-session engine

- **Hero freeze:** Prevent the copy observer from restarting its own in-flight animation and starving the event loop. Coalesce host rewrites during expansion and flush them on completion even if the caret disappeared; cancel and unmount still restore native copy.
- **New Session:** Carry AGY onto an unassigned blank opened from AGY, including delayed projection/status, without overwriting explicit engine choices or posting a reverse DSH switch for an already-AGY route. The decision lives in a small helper; the existing store stays within its 500-line budget.
- **Regression:** Add 5 real React/DOM lifecycle cases with child-process hang deadlines and 13 source-level engine-state cases; preserve existing assertions. All 412 tests pass without skips, alongside typecheck, invariants and build. Isolated real AGY/New Session and guarded GPU resume/0-GPU cleanup pass; live deployment remains separate.

## [Unreleased] — Hero and theme engine

- **Theme ownership:** Settings → Antigravity has Main and Theme tabs. The theme engine owns skins, Gemini_ASCII, Hero text and static visuals; the account and engine controls remain in Main. The Theme tab and its visual effects are unavailable when the theme component is off.
- **Configuration:** Theme writes persist under `agy-acp-themes`. The old config URL still accepts theme-only writes and delegates them to that component. Existing theme values remain readable from the pre-split row until overridden.
- **Hero:** Fix the ASCII preview crash on first sizing and prevent long repaint frames from skipping the title or particle transition. Static mode also unmounts the host’s native decorative whale canvas in profiles that provide it.

## [Unreleased] — v3 architecture remediation

Remediates the audit findings in `审查报告/审查报告1205-1.md`; see `审查报告/修复报告1205-1.md` for the per-finding evidence. Live behaviour (real `agy acp`, running instances, browser) is not verified by this change.

- **Removed** the v2 proxy loop and its gates: `adapter/llm-adapter.ts`, `adapter/auxiliary-stream.ts`, `adapter/pre-step-filter.ts`, `acp/turn-bridge.ts`, `tools/proxy-registry.ts`, `tools/proxy-definitions.ts`, `gate/rpc-gate.ts`, `gate/step-gate.ts`. `FamilyDefaultTracker` moved to `gate/family-defaults.ts`; shared prompt builders stay.
- **Durable engine state**: the session engine family lives in a `storageDomain` row (`AcpSessionStore.saveEngine`/`stateOf`); the session event `agy-acp/engine` is only an ignorable UI hint written through the plugin-record API.
- **Admission and turn ownership** (`driver/admission.ts`, `driver/agent-activity.ts`, `driver/session-controller.ts`): native prompt admission, `{ accepted: true }` receipts for prompt and cancel, one turn owner per session, AGY sessions refused at native model selection.
- **Canonical V4 trajectory** (`driver/driver-recorder.ts`, `driver/stream-attempt.ts`): each ACP tool batch is advertised by an assistant message before `tool/call`, unreported calls settle as explicit failures, stream attempts follow the Agent lifecycle.
- **ACP session identity and sync** (`driver/driver-helpers.ts`): live working directory, reuse only for the same link instance identity with `session/load`, sync watermark committed after the prompt settles.
- **Boundaries**: plugin HTTP routes admit only the owner peer; workbench reads are confined to the configured brain root; bridged MCP tools run through `ctx.tools.execute`; a one-shot approval maps to exactly one `allow_once`.
- **Lifecycle**: awaited teardown for link, pool, MCP bridge and driver; one cancellable login attempt with redacted output.
- **Client**: one engine read model with a serialized mutation queue, sidebar snapshot replacement, stable telemetry subscriptions, one workbench snapshot owner.
- **Checks**: `scripts/check-invariants.mjs` enforces file budgets and the safety rules above; `pnpm test` builds first; runtime peer dependencies are declared.
- **Fail-closed prompts (CE-6)**: `buildAcpPromptForTurn` and `buildDriverPromptBlocks` return an empty block list instead of fabricating a `Continue.` user prompt, and `AcpAgentDriver` refuses to send an empty ACP prompt.
- **Login URL safety (CE-3/CE-4)**: `classifyLoginOutput` accepts only a URL that carries a non-empty authorization parameter and a safe `redirect_uri` (OOB, loopback, or an allowlisted origin); diagnostics also redact `ya29.`/`1//0` tokens, `Bearer` credentials, and JSON credential fields.
- **Bounded persisted payload**: `boundPersistedPayload` adds an aggregate 256 KiB character budget and a 2048-node budget and detects true cycles by stack-scoped backtracking, so a shared non-circular reference is preserved instead of being corrupted.
- **AGY effort clearing (CE-8)**: clearing `reasoningEffort` drops the cached `currentEffort` of the durable row, and `applied: live` is reported only when the live link identity matches.
- **Session-controller hand-off**: an uninstalled driver instance passes `prompt`, `cancel`, and `selectModel` through to the host, so re-installing the plugin no longer leaves a wrapper that fails every later prompt with `Engine state is not ready`.
- **Swarm workbench**: `AgyBrainReader` caches a snapshot until the swarm fingerprint changes (member transcripts and subagent directories included), depends only on the `SessionLookupLike`, `SwarmToolStateLike`, and `SwarmToolMetaLike` contracts, and may be supplied per turn through a getter; a truncated `plan.json` or `board.jsonl` reports `degraded` instead of failing (CE-7); `isWithinRoot` rejects an empty root and conversation entries carry the size of the resolving `lstat`.
- **Removed** the session-header Workbench launcher (`conversation.session.header.actions`); the right-sidebar Workbench tab is the only entry.
- **Legacy engine recovery**: `classifyEngineHistory` takes the last pre-turn `model/selection` as the engine of a session whose log carries no engine hint, so a pre-v3 session (default DSH selection followed by an Antigravity choice) no longer wakes as DSH and ends its first turn as a silent `blocked` with the input dropped. A readable engine hint or a started turn still forbids a family change. Regression: `tests/host/engine-authority.test.ts`; verified on `:3080` with a synthetic legacy session over `session/prompt` (old build `blocked`, fixed build answered by `gemini-4-neon`).

## [0.1.0] - 2026-12-05

### Added & Changed — Themes Blueprint v1.2, Thunder Rainbow & Visual Calibration

- **Blueprint v1.2 Contract Lock (`docs/themes-visual-blueprint.md`, `docs/themes-ecosystem-triage.md`)**: Locked Option 2 decisions (`D1–D7`: D2=甲 Hero anchor self-check without CSS `:has()` on ancestors, D3/D4 exclude shortcut & runtime contrast script, D5 7:1 / 4.5:1 / 3:1 thresholds, D6 preserve `--dsw-menu-surface-fill` & `--dsw-menu-backdrop-filter` prohibition) and merged accepted proposals (`E01–E30`).
- **Host Color-Scheme Authority & Split-Brain Fix (`controller.ts`, `engine-toggle/store.ts`)**: Syncs strictly from `getTheme().active.colorScheme` and `theme/change` to `html[data-agy-scheme]` without re-installing `overrideTokens` on echoes, eliminates `body[data-ds-dark-theme]` / `html[data-ds-theme-source]` across all `src/client/` stylesheets, adds `patchThemeConfig` so unrelated config edits never revert saved skins, and exposes `resetDefaults()`.
- **164-Row Optical & Prismatic Token Table (`presets.ts`)**: Expanded `rows` from 32 to 164 paired light/dark tokens covering sidebar nav, conversation bubbles/think gradients, composer tracks/chips, right-sidebar/workbench/tool-card states, Shiki syntax tokens, and plugin-scoped `--agy-neon-*` / `--agy-ring-prism` / `--agy-aura-prism` / `--agy-spark-*` / `--agy-control-border` tokens while fixing P0 contrast counterexamples.
- **6-State Composer Neon Flow FSM, Sub-Pixel Corner Parity & Glyph Sparks (`composer-state.ts`, `motion-policy.ts`, `composer-css.ts`, `slots/conversation-input/register.tsx`)**:
  - Added deterministic 6-state decision table with documented debounce thresholds (`60/120/220/100/80ms`), `WeakSet` timerless editing-intent capture, and `motion-policy.ts` (`staticVisualMode`, `prefers-reduced-motion`, `prefers-contrast: more`, `forced-colors: active`, `document.hidden`).
  - Wrapped `ctx.inject(['conversation'], ...)` safely via `createOptionalBlockService` (eliminating strict Cordis proxy `"cannot get property conversation without inject"` crashes), matched host `<div data-slot-item>` slot wrappers cleanly, aligned `.agy-acp-composer-ring` & `.agy-acp-composer-aura` to `inset: 0`, `var(--dsw-radius-panel)` and `corner-shape: var(--dsw-corner-shape, superellipse(1.5))` with zero corner gap, removed harsh mouse-click `outline` (`focused-idle` outlines only on `html[data-input-modality="keyboard"]`), restored Thunder Rainbow perimeter/aura glow, and added compositor-only rising glyph sparks (`.agy-acp-composer-sparks`).
- **Paradigm C Hero Glyph Mark & Accessibility (`GlyphMark.tsx`, `glyph-css.ts`, `ThemePicker.tsx`, `ThemeSettings.tsx`, `AgySettingsPage.tsx`)**:
  - Replaced blanket Hero `<canvas>` hiding with Paradigm C 480ms geometric lattice convergence strictly distinguishing Antigravity sparkle vs DSH whale and yielding cleanly to native `dsh-native`, `staticVisualMode`, and the 2s click/Enter/Space spin easter egg.
  - Upgraded `ThemePicker` with full menu ARIA (`role="menu"`, `menuitemradio`, roving `tabIndex`, `Tab`/outside-click focus return to trigger) and added Reset Defaults in Settings; aligned Phase 7 CSS weights (`<= 500`), `warn-label` contrast, and `html[data-agy-static="true"]` parity across `workbench`, `telemetry`, `acp-tool-cards`, `settings-panel`, `engine-toggle`, and `hero-cordis`.
- **Verification**: Independent code review (`代码审查报告/20261205-Themes-v1.2独立代码审查.md`: 1 P0, 7 P1, 3 P2 closed) + `pnpm run typecheck`, `pnpm run build`, `pnpm run verify`, `pnpm test` (`129/129` across 18 suites), `check-mount`, and `check:standard` all PASS; live Chrome visual check on `:3181` confirmed Hero title/Thunder Rainbow/corner alignment (`superellipse(1.5)` verified in headless Chrome), while automated `chrome_devtools` MCP full matrix awaits Chrome DevTools remote port.

### Added — Phase 7: `./image-gen`, `./telemetry`, `./swarm`, Slash Commands, Turbo & Sticky Model (`20bf6fe`)

- **Slash Commands, Skills Isolation & Turbo Mode (`src/host/commands/acp-command-bridge.ts`, `src/host/approval/permission-bridge.ts`)**: Captured live `available_commands_update` (built-in commands + AGY skills) while isolating `~/.dsh/skills` in Antigravity sessions; added `/learn` permission confirmation flow, `/goal` native passthrough, `/plan` mode sync, and per-session Turbo auto-approval (`accept-edits` + short-circuit on Full Access / `danger-full-access` + `never`).
- **Live Telemetry Dashboard (`./telemetry` / `agy-acp-telemetry`)**: Parsed `usage_update` & cumulative `PromptResponse.usage` without emitting native `StreamChunk` usage, stored durable `agyAcpTelemetry` projections, exposed `/api/agy-acp/telemetry`, and rendered Activity/Speed, Token/Cache, and Context Ring pills in `conversation.composer.dock` and `conversation.chat.turnTail`.
- **Subagents, Artifacts & Swarm Workbench (`./swarm` / `agy-acp-swarm`)**: Preserved PascalCase `invoke_subagent` (`TypeName`/`Role`/`Prompt`) & `swarm` tool cards with inline image thumbnails and `resource_link` chips, plus traversal-guarded `AgyBrainReader` and a right-sidebar Workbench (`sidebar.right.pane.tab`).
- **Truthful Trajectory, PTC Tool Registry & Image Gen Bridge (`./image-gen` / `agy-acp-image-gen`)**: Installed `NativeToolRegistry` via `setRoot()` before Turn 1 so `run_code` stays excluded while real DSH MCP tools remain discoverable; suppressed `<system-reminder>` leaks and shared verbatim `buildForwardedSystemPromptParts()`; bridged 6 `dsh-image-gen` tools with `ImageAttachmentRef` transcoding.
- **Sticky Per-Family Model & Effort Defaults (`src/host/config.ts`, `src/client/features/engine-toggle/store.ts`)**: Persisted `lastDshSelection` and `lastAgySelection` per `DSH_HOME`, fixed stale status cache in `switchEngine()`, and verified `117/117` tests at `20bf6fe`.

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
