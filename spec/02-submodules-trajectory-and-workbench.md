# Spec 02: Subpath Modules, Trajectory Truthfulness, Telemetry & Swarm Workbench

## 1. Modular Subpath Architecture & Loopback MCP Bridge

All optional capabilities live in independent subpath plugins within `@xiaoxia/dsh-agy-acp` (never polluting the core adapter when disabled) and share DSH host tools with Antigravity via `McpBridge` (`src/host/mcp/mcp-bridge.ts`):

- **Transport**: Localhost-only (`127.0.0.1`) ephemeral HTTP+SSE MCP server authenticated with a fresh per-session/per-turn cryptographic Bearer token passed only in ACP `session/new` / `session/load` `mcpServers` config.
- **PTC `run_code` Removal & Scoped MCP Bridge (`src/host/tools/mcp-catalog.ts`)**:
  - `McpToolCatalog.describeForAgent` resolves the Agent-scoped definitions from the live DSH tools service in that Agent's own scope; there is no captured snapshot and no registry root swap.
  - `callTool` executes the same scoped definition through `ctx.tools.execute` (DSH policy, approval and guards apply; the plugin records no `tool/call` of its own). It explicitly blocks `EXCLUDED_MCP_TOOL_NAMES = ['run_code']` so Antigravity uses its native ACP execution sandbox instead of DSH's PTC `run_code`, while keeping whitelisted MCP tools discoverable.

### Subpath Module Inventory (`src/host/submodules/registry.ts`)

| Subpath Plugin | Tool / Service Names | Trigger & Scoping Rules |
|---|---|---|
| `./memory` | `memory_recall`, `memory_write_root`, `memory_write_logfile`, `memory_correct`, `memory_creator` + `DSH Soul` / `DSH Memory` prompt sections | Toggled jointly via `soulMemoryEnabled` (and `@xiaoxia/dsh-agy-acp/memory` enabled). Scoped strictly to the active runtime `DSH_HOME` profile (different `DSH_HOME` instances never cross-contaminate SOUL/MEMORY). |
| `./cordis` | `cordis_inspect`, `plugin_manager`, `plugin_market` (explicitly excludes `run_code`) | Per-session toggle (`HeroCordisToggle` on Hero header, seeded from `cordisDefaultEnabled`). Hidden when DSH mode is active. |
| `./present` | `present` | Controlled by `presentEnabled` + subpath activation; forwards final file paths so DSH Chat renders native deliverable cards. |
| `./image-gen` | `generate_image`, `generate_images`, `edit_image`, `find_inspiration`, `canvas_state`, `view_canvas` | Exposes `dsh-image-gen` tools (routing image generation through DSH's configured image plugin / GPT quota rather than spawning Antigravity's heavyweight `image-generator` subagent) + `<dsh_image_gen>` preference hint only when active. |
| `./telemetry` | `agyAcpTelemetry` projection, `TelemetryDockPills` | Reconstructs live & persisted context-window + token telemetry for DSH's composer Dock; per-turn message-footer usage delegates directly to DSH's native `TurnUsagePanel`. |
| `./swarm` | `AgyBrainReader` + Workbench right-sidebar tab | Surfaces Antigravity brain artifacts, subagent transcripts, and Swarm board state inside DSH's right sidebar. |

---

## 2. Trajectory Truthfulness & Prompt Symmetry (`src/host/adapter/`)

**Core Requirement**: DSH's **Trajectory** (`轨迹`) view must reflect what Antigravity ACP **actually receives**, never misleadingly showing unforwarded DSH harness instructions (`"You are an AI Agent powered by DeepSeek harness."`, DSH core tool guides, or disabled `dsh-image-gen` reminders).

1. **AGY System Prompt Precedence & Stable Prefix (`trajectory-prompt.ts` + `prompt-parts.ts`)**: AGY ACP built-in system prompt stays strictly first via `_meta.antigravity.systemPrompt.append`. `trajectory-prompt.ts` mirrors verbatim forwarded sections (`dsh:soul` -> `dsh:memory` -> `dsh:mcp-tools` -> `dsh:image-gen`, or `[]` when empty) and filters `contexts` by name (dropping only unbridged host-internal entries like `sandbox:policy`/`approval:policy`/`app:web-surface`/`dsh-image-gen:*`).
2. **Non-Destructive Standalone Assembly & Block-Level Decontamination (`trajectory-prompt.ts` `assembleAcpSystemPrompt` + `compaction-guard.ts`)**: Never calls `suppressRuntimeContext()` and never strips `time-context`, `agent-instructions` (`AGENTS.md`, default `true`), or user post-user-prompt reminders — preserving them in both DSH Trajectory and ACP prompts while stripping only DSH-exclusive `skill-catalog`/`skill-invocation` and polluting host-internal paragraphs.
3. **Single Verbatim Source (`prompt-parts.ts` -> `buildForwardedSystemPromptParts`)**:
   - Used by `assembleAcpSystemPrompt` for `_meta.antigravity.systemPrompt.append` on standalone ACP turns and by the DSH Trajectory filter (`系统提示词`), so both render the same text.
   - Emits `<dsh_soul>`, `<dsh_memory>`, `<dsh_mcp_tools>`, `<dsh_image_gen>` (stripped cleanly of nested duplicate outer tags) **only** when their underlying content/subpath is genuinely non-empty and enabled in the current session.

---

## 3. Telemetry & Context Window Projection (`./telemetry`, `src/host/telemetry/projection.ts`, `src/client/features/telemetry/`)

`./telemetry` provides live context-window & speed overlays in DSH's composer dock while keeping turn-end message usage aligned with DSH's native `TurnUsagePanel`:

- **Native Turn-Usage Parity (`driver-recorder.ts`)**: Standalone `AcpTurnRecorder` emits one canonical `assistant/message` per step (closing each tool batch step before the next step) with reconciled `usage` and `source: { kind: 'model', provider: 'agy-acp', model }` satisfying pinned `deriveTurnTokenUsage`, so DSH's native `TurnUsagePanel` renders per-turn usage (`用量 xxx tok` + breakdown popover) with identical judgment logic and styling across DSH and AGY without a duplicate plugin pill.
- **Context Window Resolution (`shared/constants.ts`)**:
  - `GEMINI_CONTEXT_WINDOW = 1_048_576` (for `*gemini*` models).
  - `CLAUDE_CONTEXT_WINDOW = 1_000_000` (for `*claude*` models) and `DEFAULT_CONTEXT_WINDOW = 1_000_000`.
- **Persistence & Folding**: Appends typed `plugin:agy-acp/telemetry-turn` session records (`foldTurnTelemetry`) tracking per-turn and cumulative `inputTokens`, `cachedReadTokens`, `cachedWriteTokens`, `outputTokens`, `thoughtTokens`, `totalTokens`, `llmMs`, `ttftMs`, `decodeMs`, `contextUsed`, and `contextSize`.
- **Non-Dual-Ring Client UI (`conversation-dock` slot)**:
  - `TelemetryDockPills`: Renders horizontal flat meter bar + percentage + context ratio, turn/step counts, cache-hit rate, decode speed (`tok/s`), and per-category breakdown without introducing a competing circular ring widget or duplicate `turnTail` pill.

---

## 4. Antigravity Brain Reader, Subagents & Swarm Workbench (`./swarm`, `src/host/workbench/brain-reader.ts`, `src/client/features/workbench/`)

- **Bare ACP Subagent Verification Context**: Bare `agy acp` stdio probing confirmed Antigravity supports native PascalCase `invoke_subagent` (including `image-generator` returning `image` / `resource_link` outputs) natively inside ACP sessions.
- **Security-Hardened `AgyBrainReader`**:
  - Maps current workspace & Antigravity conversation IDs to `~/.gemini/antigravity/brain/<conversation-id>/`.
  - Validates path containment (`realpath` symlink checks and traversal guards) on every read across `GET /api/agy-acp/workbench`, `GET /api/agy-acp/workbench/transcript`, and `GET /api/agy-acp/workbench/artifact`.
  - Extracts subagent `invoke_subagent` calls, step statuses, Swarm board tasks, and image/media `resource_link` artifacts safely.
- **Right-Sidebar Workbench (`slots/sidebar-right/register.tsx`)**:
  - Contributes a dedicated Antigravity Workbench tab (`WorkbenchPanel.tsx`) in DSH's right sidebar when AGY ACP is active (without modifying DSH core task manager).
  - Three sub-views: **AgentTreeView** (hierarchical subagent tree & running state), **TranscriptDrawer** (live step/tool transcript & inline artifact previews), and **SwarmBoardView** (swarm workers, status pills, board messages).
