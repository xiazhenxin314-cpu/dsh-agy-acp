# Antigravity ACP for DeepSeek Harness

Integrates the local Antigravity CLI (`agy acp`) as a native DeepSeek Harness (DSH) model provider with truthful trajectory and tool-card projection, a strict Turn-1 DeepSeek Harness / Antigravity model-family hard gate, per-session slash-command & Turbo permission bridging, live telemetry & context occupancy, an Antigravity Subagents & Swarm Workbench, sticky per-family default model + thinking-effort persistence, and an optical/prismatic multi-theme UI engine.

## Core Concept

Under the premise of leveraging Antigravity's native Gemini models via unmodified `agy acp`, this plugin focuses on maximizing the synergistic capabilities formed by interleaving **Antigravity ACP** and **DeepSeek Harness (DSH)**—letting AGY drive Gemini where it excels while delegating multi-provider subagents, tools, and session durability natively to DSH.

## Components (9 Entrypoints in One Bundle)

| Subpath | Plugin Name | Role |
| :--- | :--- | :--- |
| `@xiaoxia/dsh-agy-acp` | `agy-acp` | Core ACP v1 stdio runtime (`AgyAcpLlmAdapter`), Turn-1 hard gate, slash-command & Turbo permission bridge, truthful Trajectory filter, Loopback HTTP+SSE MCP bridge, sticky per-family model tracker, Auth/Quota manager, and Client UI |
| `@xiaoxia/dsh-agy-acp/themes` | `agy-acp-themes` | Enables independent per-engine skins (`DSH Native`, `Gemini Optical`, `Prism Titanium`, `Editorial Warm`), Thunder Rainbow 6-state composer neon flow, glyph sparks, and Paradigm C Hero mark |
| `@xiaoxia/dsh-agy-acp/provider` | `agy-acp-provider` | Bridges allowlisted DSH `ctx.llm` models into `agy acp` via an isolated `GOOGLE_GEMINI_BASE_URL` loopback server and adds the Settings `Models` tab + AGY/DSH picker tabs |
| `@xiaoxia/dsh-agy-acp/memory` | `agy-acp-memory` | Captures per-`DSH_HOME` `deployment:soul` & `deployment:memory` sections and exposes `memory_*` MCP tools together |
| `@xiaoxia/dsh-agy-acp/cordis` | `agy-acp-cordis` | Exposes Cordis Dev Toolbox MCP tools (`cordis_inspect`, `plugin_manager`, `plugin_market`; strictly excludes `run_code`), togglable per session in Hero |
| `@xiaoxia/dsh-agy-acp/present` | `agy-acp-present` | Exposes DSH `present` deliverable tool over MCP and emits `deliverables/presented` so Chat renders native file cards |
| `@xiaoxia/dsh-agy-acp/image-gen` | `agy-acp-image-gen` | Bridges 6 `dsh-image-gen` tools over Loopback MCP across both PTC and native profiles and transcodes `ImageAttachmentRef` inputs to MCP `ImageContent` |
| `@xiaoxia/dsh-agy-acp/telemetry` | `agy-acp-telemetry` | Parses real ACP `usage_update` & cumulative `PromptResponse.usage` without emitting conflicting native `StreamChunk` usage, rendering Activity/Speed, Token/Cache, and Context Occupancy Ring pills in composer dock & turn tail |
| `@xiaoxia/dsh-agy-acp/swarm` | `agy-acp-swarm` | Registers read-only `AgyBrainReader` over local Antigravity brain directories and provides the unified right-sidebar Antigravity Subagents & Swarm Workbench |

## Key Features

- **Slash Commands, Skills Isolation & Per-Session Turbo Mode**: Captures live `available_commands_update` (built-in commands plus workspace AGY skills) while blocking `~/.dsh/skills` leakage on Antigravity turns. Passes `/goal` natively, confirms `/learn` via `session/request_permission`, syncs `/plan`, and enables per-session **Turbo auto-approval** (`accept-edits` + short-circuit before `ctx.approval.request()`, granting only single-shot `allow_once`) when DSH permission is set to Full Access (`danger-full-access` / `never`).
- **Telemetry & Context Window Accuracy (`./telemetry`)**: Tracks Gemini 4 (`1,048,576`) and Claude 5.5 (`1,000,000`) context windows via durable `agyAcpTelemetry` projections and `/api/agy-acp/telemetry` without triggering DSH `ContextMeter` dual-ring clashes or false compaction.
- **Subagents, Artifacts & Swarm Workbench (`./swarm`)**: Preserves PascalCase `invoke_subagent` (`TypeName`, `Role`, `Prompt`) and `swarm` badges in tool cards, extracts `image` and `resource_link` artifacts cleanly, and renders live agent trees, board feeds, and transcripts in the right sidebar without polluting DSH `Session` storage.
- **Truthful Trajectory, PTC Fix & Image Gen Bridge (`./image-gen`)**: Bridges the DSH image-gen tools over the loopback MCP bridge; every bridged call runs through the DSH tool pipeline (`ctx.tools.execute`) and `run_code` stays excluded, strips unbridged `<system-reminder>` context, shares verbatim `buildForwardedSystemPromptParts()` across runtime and Trajectory, and bridges image generation via Loopback MCP.
- **Sticky Per-Family Model + Thinking Effort**: Persists `lastDshSelection` and `lastAgySelection` (provider, model, reasoningEffort) per `DSH_HOME`, automatically restoring each engine's last choice when switching engines or opening new sessions.
- **Dual-Engine Skins & Thunder Rainbow Composer (`./themes`)**: Uses `ThemeRuntime` authoritative `colorScheme` and `164` paired light/dark tokens (`>= 7:1` body ink, `>= 4.5:1` secondary/syntax/state labels, no `--dsw-menu-surface-fill` or `--dsw-menu-backdrop-filter` overrides). Projects a 6-state Composer FSM (`idle-empty`, `focused-idle`, `typing-active`, `submitting`, `model-working`, `error-or-locked`) inside `conversation.input.overlay` with `superellipse(1.5)` corner parity, Thunder Rainbow perimeter & aura glow, compositor-only rising glyph sparks, Paradigm C Hero glyph convergence (`GlyphMark`), WCAG keyboard accessibility in `ThemePicker`, and complete **Static visual mode (0-GPU)** / reduced-motion / high-contrast degradation.
- **Sidebar Engine Badges, Filtering & Antigravity Settings**: Marks conversation rows by engine, optionally filters sidebar sessions, and provides live sign-in status, OAuth code-paste login (no SSH needed), two-step logout, full `agy usage --json` quota buckets, and runtime/theme reset controls.

## Repository Layout

- `src/shared/` — Pure TypeScript constants, contracts, and family helpers (zero Node or DOM dependencies).
- `src/host/` — Cordis Host runtime (`acp/`, `adapter/`, `approval/`, `commands/`, `gate/`, `mcp/`, `provider/`, `routes/`, `submodules/`, `telemetry/`, `tools/`, `workbench/`, and subpath entries `themes.ts`, `provider.ts`, `memory.ts`, `cordis.ts`, `present.ts`, `image-gen.ts`, `telemetry.ts`, `swarm.ts`).
- `src/client/` — Browser React runtime bundled with `tsdown` (`clean: false`) into `lib/client.js`, separated into `slots/` adapters and `features/` domain modules (`brand-marks`, `chat-file-mentions`, `dsh-provider`, `engine-toggle`, `hero-cordis`, `hero-custom`, `model-selector`, `settings-panel`, `sidebar-sessions`, `telemetry`, `theme-engine`, `workbench`), with zero runtime `@deepseek-ai/dsh-client-ui-*` imports.
- `tests/` — Host and Client unit/VM/`happy-dom` test suites (`pnpm test` builds first, then runs them).

## Configuration

| Key | Default | Description |
| :--- | :--- | :--- |
| `agyBin` | `'agy'` | Path or command name of the local Antigravity CLI binary |
| `strictSingleModelLock` | `false` | When `true`, also locks intra-family model switches after Turn 1 |
| `dshTheme` / `agyTheme` | `'dsh-native'` / `'gemini-optical'` | Independently persisted skins for DeepSeek Harness and Antigravity |
| `soulMemoryEnabled` | `true` | Injects active `DSH_HOME` SOUL/MEMORY context and exposes `memory_*` MCP tools together |
| `cordisDefaultEnabled` | `false` | Default Hero `Cordis` toggle state for new Antigravity sessions |
| `presentEnabled` | `true` | Exposes native `present` deliverable tool over loopback MCP |
| `forwardWorkspaceInstructions` | `false` | Forwards DSH `AGENTS.md` / `CLAUDE.md` sections into Antigravity turns |
| `acpPermissionMode` | `'default'` | Default per-session ACP permission mode synced with Composer permissions |
| `turboAutoApprove` | `false` | Enables per-session Turbo auto-approval without global skip-permissions |
| `staticVisualMode` | `false` | Disables animated rainbow rotation, blur halos, and sparks for 0-GPU static encodings |
| `heroTitle` / `heroBadge` | `''` / `''` | Per-`DSH_HOME` custom Hero headline and badge text in Antigravity mode |
| `filterSidebarByEngine` | `true` | Filters sidebar session list to match the active top-left engine toggle |
| `hideHeroPresetInAgy` | `true` | Hides the Hero Agent Preset selector while Antigravity is active |

### Default Submodule & Engine Behaviors (Managed via Plugin Config)

To keep the **Main** settings tab focused on Account/Quota and daily session controls, the following default behaviors are managed directly via plugin configuration rather than rendered in the Main Settings UI:

- **Submodules (`./bridge`, `./telemetry`, `./swarm`)**: Enabled/disabled in DSH Plugin Manager. `./bridge` consolidates Cordis tools, non-PTC preset tools, third-party tool adapters, and per-`$DSH_HOME` context under the **拼多多 / Tools & Context** tab.
- **`forwardWorkspaceInstructions` (default `false`)**: Off by default because Antigravity natively reads workspace `AGENTS.md`.
- **`hideHeroPresetInAgy` (default `true`)**: Hides the Hero Agent Preset selector in Antigravity mode while keeping DeepSeek Harness mode unchanged.
- **`strictSingleModelLock` (default `false`)**: Family-level Turn-1 lock by default; set to `true` in plugin config to also lock intra-family switches.
- **`turboAutoApprove` / Per-Session Permission Sync**: Synced automatically from the Composer permission selector (selecting Full Access enables Antigravity Turbo auto-approval and accept-edits mode).

## Development & Verification

```bash
pnpm run typecheck
pnpm run build
pnpm run verify
pnpm test
```

## Requirements & Compliance Boundaries

- Requires an unmodified local `agy` binary (`>= 1.5.16` recommended; verified on `1.5.24`) signed in on the host machine.
- Dynamically exposes all models advertised by your account's live `agy acp` `configOptions` (e.g., Gemini 4, Orchestrator, and Claude 5.5 on Google AI Pro).
- Follows Google Antigravity Additional Terms of Service (Section 6): invokes unmodified `agy acp` over official ACP v1 `stdio` with honest `clientInfo` (`@xiaoxia/dsh-agy-acp`), never reads or extracts raw local OAuth token files, never proxies Antigravity as a raw LLM backend for an external tool loop, and applies zero patches to DSH core packages.
