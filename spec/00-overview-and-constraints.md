# `@xiaoxia/dsh-agy-acp` Architecture & Product Specification — 00: Overview & Constraints

> Canonical session specification reconstructed from the full engineering & visual-tuning transcript (`2026-12-05 01:32`–`17:04`, Phase 1–7 + Themes Blueprint v1.2 + live `:3181` calibration) and verified against the current repository state (`master @ d424094`, DSH baseline `0.2.3-alpha.3` @ `841f76d3c51966375ebed9b25512ebce4ac02079`).

---

## 1. Product Vision & Locked Option

- **Goal**: Integrate Google Antigravity (`agy acp`) into DeepSeek Harness (DSH) as a first-class, compliant dual-engine experience without patching DSH core or the `agy` binary.
- **Locked Architecture (Option 1 / `方案一`)**:
  - **L1 Protocol**: Official `@agentclientprotocol/sdk` (`^2.12.1`) over `ndJsonStream` stdio against local `agy acp` (recommended `>= 1.5.16`).
  - **L3/L4 Native Cordis Layering**: Strict `/dsh-plugin-standard` separation across `src/shared/` (zero Node/DOM), `src/host/` (Node Cordis runtime -> `lib/host/*.js`), and `src/client/` (React Web runtime -> `lib/client.js` via `tsdown` native `window.__ModuleLoader__.load`).
  - **Core Pillars**:
    1. Honest, native DSH **Trajectory** projection (`tool/call`, `tool/result`, `agent/assistant-stream`, and verbatim forwarded system prompt parity) driven directly via `AcpAgentDriver`.
    2. **Turn-1 Hard Family Gate**: Once Turn 1 executes under DSH or Antigravity, cross-engine switching in that session is permanently locked at UI, `POST /api/agy-acp/session-engine`, Projection, and `AcpAgentDriver` layers.
    3. **Multi-Preset Frontend Theme Engine** (4 presets including `dsh-native` and `gemini-optical`) with independent per-engine persistence (`dshTheme` / `agyTheme`), Thunder Rainbow Composer Neon Flow, `superellipse(1.5)` corner parity, and `0-GPU` static fallback.
    4. **Left-Sidebar Dual-Engine Toggle** (`sidebar.session.action`, Deep Blue -> Neon slider with DeepSeek Whale vs. Gemini 4-color Aurora SVG icons).
    5. **Optional Clean Subpath Ecosystem**: 7 individually switchable subpath plugins (all enabled in the shipped `cordis.patch.yml`) (`./themes`, `./memory`, `./cordis`, `./present`, `./image-gen`, `./telemetry`, `./swarm`) bridged via loopback Bearer HTTP+SSE MCP or session projections.

---

## 2. Evolution Timeline (Session Chronology)

| Phase | Commit / Milestone | Core Scope Delivered |
|---|---|---|
| **Phase 1–5** | `83434e9` | (historical: the adapter, proxies, RPC/pre-step gates and turn bridge were later removed by the v3 remediation) ACP process pool & stdio link, `TurnBridgeManager`, `AgyAcpLlmAdapter`, `CompactionGuard`, `acp_*` proxy tool cards, Turn-1 hard gate (`agyAcpRuntime` + RPC + pre-step/stream backstops), sidebar Deep Blue -> Neon slider, initial 4-theme switcher, `Handoff.md`. |
| **Phase 6** | `0a2247a`, `80c24db`, `d574260` | Subpaths (`./memory`, `./cordis`, `./present`), Loopback Bearer HTTP+SSE MCP bridge, first-pass Trajectory honesty & `<dsh_*>` prompt assembly, independent `dshTheme`/`agyTheme` persistence, Whale vs. Aurora SVG brand marks, Hero custom title/badge & star-spin easter egg & `0-GPU` switch, SSH-free OAuth code-paste login & full `Gemini` + `Claude and GPT models` quota bars + captured email display, sidebar engine filtering & `overflow-sync`, ToS audit, `README.md` + `CHANGELOG.md`. |
| **Phase 7** | `20bf6fe` | Subpaths (`./image-gen`, `./telemetry`, `./swarm`), ACP slash commands (`available_commands_update`), `@`+`Tab` preservation, `~/.dsh/skills` isolation, `/learn` ask-question confirmation, `/goal` & `/plan` wiring, per-session Turbo permission mode, `agyAcpTelemetry` projection & Dock/Turn pills, `AgyBrainReader` & right-sidebar Swarm Workbench, `NativeToolRegistry.setRoot()` removing `run_code` (since replaced by Agent-scoped discovery through `ctx.tools.execute`), `<system-reminder>` decontamination & shared `buildForwardedSystemPromptParts()`, per-`DSH_HOME` sticky default model + thinking effort. |
| **Themes v1.2** | `d424094` | Blueprint v1.2 (`Option 2`, `D1–D7`), 164 light/dark WCAG-verified tokens, `ThemePicker` ARIA quartet, 6-state Composer Neon Flow FSM & `WeakSet`, Paradigm C `GlyphMark`; followed by live `:3181` visual calibration fixing strict Cordis `ctx.inject(['conversation'])`, `[data-slot-item]` CSS selector, `superellipse(1.5)` corner parity, keyboard-only focus ring, Thunder Rainbow perimeter + aura + compositor-only glyph sparks. |

---

## 3. Hard Negative Boundaries & Compliance Rules

These constraints are non-negotiable across all future edits, audits, and subagent runs:

1. **Zero-Touch Firewall (`dsh-sidebar-agy`)**: Reading, referencing, or copying code from `05-子代理接入/dsh-sidebar-agy` is strictly forbidden.
2. **Read-Only DSH Upstream & Binary Integrity**:
   - Never patch `~/deepseek-harness` core packages, host database schemas, or the local `agy` binary.
   - `~/deepseek-harness` is read-only reference only (`0.2.3-alpha.3` @ `841f76d3c51966375ebed9b25512ebce4ac02079`).
3. **Zero GPL-3.0 Source Copying**: `refer/obsidian-prism` (`GPL-3.0-only`) may serve as visual inspiration only; never copy its CSS/TS source files, and never ship `refer/` in `package.json#files` or Git.
4. **Google AI Pro / OAuth ToS Compliance**:
   - Single user holding multiple personal accounts (isolated across distinct `DSH_HOME` profiles) is permitted.
   - Multiple human users must **never** share one `DSH_HOME` or one Google AI Pro credential set on a shared host.
   - Never spoof client identity, reverse-engineer/bypass OAuth or TLS/proxy checks, inspect/dump raw OAuth tokens in logs/prompts/repos, or invoke unsupported hidden private APIs.
5. **No Global `--yolo` / Skip-Permissions CLI Flags**: Autonomous approval is strictly scoped per DSH session via `permission-bridge.ts` (`danger-full-access` + `never` or `turboAutoApprove`), never via global binary bypass flags.
6. **Live Instance & Test Hygiene**:
   - Production instances (`dsh-main :3080`, `dsh-sunzhiyan :3183`) and user active dev instance (`dsh-xiazhenxin :3181`) must not be restarted/killed or mutated without explicit authorization. Tests belong on `dsh-nihanbing :3182` or offline suites.
   - Never wipe shared live `lib/` directories (`rm -rf lib`) while a running instance references `link:` packages (`tsdown` uses `clean: false` for client output).
   - Never run automated checks/subagents on expensive `neon` models (prefer `gemini-4-hydrogen` or session reuse), and do not enable swarm `monitor` agents.
7. **Antigravity Copy & `/coding-guidelines` Size Budget**:
   - User-facing copy must prefer `Antigravity` over raw `AGY` (except unavoidable technical identifiers).
   - Root `README.md` remains Path-A compliant (`verify_dsh_plugin.py` enforces zero relative markdown links and no HTML layout blocks in `README.md`).
   - Source modules enforce `<= 500` lines and `src/client/slots/**` `<= 80` lines deterministically via `scripts/check-invariants.mjs` (`pnpm run verify`).

---

## 4. Package Entrypoints & Repository Contract

`package.json` (`@xiaoxia/dsh-agy-acp@0.1.0`, `engines.dsh: ^0.2.3-alpha.3`, `dsh.manifestVersion: 1`) declares 8 host entrypoints and 1 bundled web client entrypoint:

| Subpath | Plugin ID | Cordis Patch Service Name | Role |
|---|---|---|---|
| `.` | `@xiaoxia/dsh-agy-acp` | `agy-acp` | Core ACP pool/link, LLM adapter, proxy tools, Turn-1 gate, permission & command bridges, Auth/API routes, client shell. |
| `./themes` | `@xiaoxia/dsh-agy-acp/themes` | `agy-acp-themes` | Opt-in gate enabling the 4-preset Frontend Theme Engine (`lib/host/themes.js`). |
| `./memory` | `@xiaoxia/dsh-agy-acp/memory` | `agy-acp-memory` | Exposes active `DSH_HOME` SOUL/MEMORY context & `memory_*` MCP tools. |
| `./cordis` | `@xiaoxia/dsh-agy-acp/cordis` | `agy-acp-cordis` | Exposes Hero Cordis toggle & `cordis_inspect`, `plugin_manager`, `plugin_market` MCP tools (never `run_code`). |
| `./present` | `@xiaoxia/dsh-agy-acp/present` | `agy-acp-present` | Exposes DSH `present` deliverable card tool over MCP. |
| `./image-gen` | `@xiaoxia/dsh-agy-acp/image-gen` | `agy-acp-image-gen` | Exposes `dsh-image-gen` MCP tools (`generate_image`, `generate_images`, `edit_image`, `find_inspiration`, `canvas_state`, `view_canvas`) & default hint. |
| `./telemetry` | `@xiaoxia/dsh-agy-acp/telemetry` | `agy-acp-telemetry` | Enables `agyAcpTelemetry` projection & Dock / Turn usage badges. |
| `./swarm` | `@xiaoxia/dsh-agy-acp/swarm` | `agy-acp-swarm` | Enables `AgyBrainReader` APIs & right-sidebar Swarm / Subagent Workbench tab. |

Client bundle metadata (`package.json#dsh.client`) injects all 12 official DSH client/UI services (`platform: "web"`, `immediately: false`) and registers assets + `locale/*/*.json` for all 8 plugins in `package.json#files`.
