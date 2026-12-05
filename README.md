# Antigravity ACP for DeepSeek Harness

Integrates the local Antigravity CLI (`agy acp`) as a native DeepSeek Harness (DSH) model provider with truthful trajectory & tool-card projection, a strict Turn-1 DeepSeek Harness / Antigravity model-family hard gate, independent per-engine themes, modular loopback MCP sub-plugins, and a dedicated Antigravity Settings page.

## Components (5 Subpaths in One Bundle)

| Subpath | Plugin Name | Role |
| :--- | :--- | :--- |
| `@xiaoxia/dsh-agy-acp` | `agy-acp` | Core ACP v1 stdio runtime (`AgyAcpLlmAdapter`), Turn-1 hard gate, truthful Trajectory filter, Loopback HTTP+SSE MCP bridge, Auth/Quota manager, and Client UI |
| `@xiaoxia/dsh-agy-acp/themes` | `agy-acp-themes` | Enables independent per-engine skins (`DSH Native`, `Gemini Optical`, `Prism Titanium`, `Editorial Warm`) |
| `@xiaoxia/dsh-agy-acp/memory` | `agy-acp-memory` | Captures per-`DSH_HOME` `deployment:soul` & `deployment:memory` sections and exposes `memory_*` MCP tools together |
| `@xiaoxia/dsh-agy-acp/cordis` | `agy-acp-cordis` | Exposes Cordis Dev Toolbox MCP tools (`cordis_inspect`, `plugin_manager`, `plugin_market`; strictly excludes `run_code`), togglable per session in Hero |
| `@xiaoxia/dsh-agy-acp/present` | `agy-acp-present` | Exposes DSH `present` deliverable tool over MCP and emits `deliverables/presented` so Chat renders native file cards |

## Key Features

- **Truthful DSH Trajectory & Native Tool Cards**: Streams Antigravity reasoning (`thinkingDetail`), assistant text, and 7 zero-execution display proxy tools (`acp_read`, `acp_edit`, `acp_execute`, `acp_search`, `acp_fetch`, `acp_think`, `acp_other`) directly into DSH Chat and Trajectory. Strips unforwarded DSH core identity prompts and restricts native DSH tools before Turn 1 so Trajectory reflects only what Antigravity actually receives.
- **Turn-1 Hard Gate & Model Selector Isolation**: Toggle freely between DeepSeek Harness (blue whale) and Antigravity (four-color Gemini sparkle) on blank sessions. Once Turn 1 starts, the session's engine family is locked across Projection, `selectModel` RPC guard, and `agent/pre-step` / `llm/stream` backstops. The composer model picker isolates Antigravity models (and hides DSH-only options such as Agent Teams) in Antigravity mode, while hiding Antigravity models and preserving Agent Teams in DeepSeek Harness mode.
- **Dual-Engine Skins & Hero Visual Craft**: DeepSeek Harness (`dshTheme`) and Antigravity (`agyTheme`) each persist their own theme independently. In Antigravity mode, the blank Hero renders an optical aurora stage, clickable 4-color Gemini sparkle (2-second spin), chromatic display title, opaque high-contrast input card inside a rotating prismatic neon border, optional **Static visual mode (0-GPU)**, per-`DSH_HOME` custom Hero headline & badge with cross-fade transition, Hero `Cordis` toggle, and optional Hero Agent Preset auto-hide.
- **Sidebar Engine Badges & Filtering**: Marks every conversation row with its engine icon (blue whale vs Gemini sparkle), shows engine metadata on hover, and optionally filters sidebar sessions by the active top-left toggle (hiding stale overflow buttons automatically).
- **Antigravity Settings Page**: Displays live sign-in status, persisted email captured from official `agy acp --login` output, Google AI plan tier, full `agy usage --json` quota groups (`Gemini Models` and `Claude and GPT models`), one-click browser Google sign-in with authorization-code paste (no SSH required), two-step ACP `logout`, module switches, and appearance/runtime controls.

## Repository Layout

- `src/shared/` — Pure TypeScript constants, contracts, and family helpers (zero Node or DOM dependencies).
- `src/host/` — Cordis Host runtime (`acp/`, `adapter/`, `approval/`, `gate/`, `mcp/`, `routes/`, `submodules/`, `tools/`, and subpath entries `themes.ts`, `memory.ts`, `cordis.ts`, `present.ts`).
- `src/client/` — Browser React runtime bundled with `tsdown` (`clean: false`) into `lib/client.js`, separated into thin `slots/` adapters and reusable `features/` modules (zero runtime `@deepseek-ai/dsh-client-ui-*` imports).
- `tests/` — Host and Client unit/VM test suites (`95` tests across `14` suites).

## Configuration

| Key | Default | Description |
| :--- | :--- | :--- |
| `agyBin` | `'agy'` | Path or command name of the local Antigravity CLI binary |
| `strictSingleModelLock` | `false` | When `true`, also locks intra-family model switches after Turn 1 |
| `dshTheme` / `agyTheme` | `'dsh-native'` / `'gemini-optical'` | Independently persisted skins for DeepSeek Harness and Antigravity |
| `soulMemoryEnabled` | `true` | Injects active `DSH_HOME` SOUL/MEMORY context and exposes `memory_*` MCP tools together |
| `cordisDefaultEnabled` | `false` | Default Hero `Cordis` toggle state for new Antigravity sessions |
| `presentEnabled` | `true` | Exposes native `present` deliverable tool over loopback MCP |
| `staticVisualMode` | `false` | Disables animated neon rotation and blur halos for zero GPU overhead |
| `heroTitle` / `heroBadge` | `''` / `''` | Per-`DSH_HOME` custom Hero headline and badge text in Antigravity mode |
| `filterSidebarByEngine` | `true` | Filters sidebar session list to match the active top-left engine toggle |
| `hideHeroPresetInAgy` | `true` | Hides the Hero Agent Preset selector while Antigravity is active |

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
