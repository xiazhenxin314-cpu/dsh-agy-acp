# Spec 01: ACP Core, Turn-1 Hard Gate, Commands, Sticky Models & Auth

## 1. ACP Runtime & Stream Bridge (`src/host/acp/`, `src/host/adapter/`)

- **Process Lifecycle (`process-pool.ts`)**: Spawns and pools `agy acp` (configurable via `agyBin`, default `'agy'`, recommended `>= 1.5.16`) scoped per DSH workspace / session `cwd` and runtime `DSH_HOME` environment. Emits `llm/models-updated` when capabilities/models refresh.
- **Protocol Link (`agent-link.ts`)**: Wraps `@agentclientprotocol/sdk` `ndJsonStream` stdio JSON-RPC (`initialize`, `session/new`, `session/load`, `session/prompt`, `session/set_mode`, `session/cancel`, `session/request_permission`). Captures ACP `available_commands_update`, `usage_update`, `tool_call`, `tool_call_update`, agent text/thought deltas, and `PromptResponse.usage`.
- **Session Store (`session-store.ts`)**: Persists `dshSessionId <-> acpSessionId` plus `family`, locked model ID, and ACP session metadata via `ctx.storageDomain`.
- **Turn Bridge (`turn-bridge.ts`)**: Bridges a continuous single ACP `session/prompt` stream into DSH's discrete `llm/stream` steps without losing asynchronous permission pauses or multi-tool rounds.
- **Compaction & Fork Guard (`compaction-guard.ts`)**:
  - Checks `options.purpose` so auxiliary DSH tasks (title generation, compaction summaries, background helpers) never corrupt the primary interactive ACP session transcript.
  - Detects `replaceGeneration` / message-history drift and reconstructs or isolates ACP session bindings when DSH compacts or forks history.

---

## 2. Proxy Tool Bridge & Rich Trajectory Cards (`src/host/tools/`, `src/client/features/acp-tool-cards/`)

To reuse DSH's native **Trajectory** UI (`tool/call` + `tool/result` + `tool.call.toolview`) while executing all tools natively inside `agy acp`:

1. **`tool-mapper.ts` & `proxy-definitions.ts`**: Maps ACP tool kinds/events onto 7 zero-local-execution proxy tools:
   - `acp_read`, `acp_edit`, `acp_execute`, `acp_search`, `acp_fetch`, `acp_think`, `acp_other`.
   - Proxy tools do **not** execute locally; they suspend on the in-flight ACP `toolCallId` until ACP emits `completed` or `failed` via `tool_call_update`, then resolve with normalized structured output/diffs for DSH Trajectory persistence.
2. **`proxy-registry.ts`**: Hooks `agent/created` and `session/event('model/selection')`:
   - When the active family is `'agy-acp'`, captures the pre-restrict agent tools (feeding `McpToolCatalog`) and swaps active DSH tools to the 7 `acp_*` proxy definitions.
   - When the active family is `'dsh'`, restores native DSH tools cleanly.
3. **Client Tool Cards (`slots/conversation-chat/register.tsx`)**: Renders dedicated `tool.call.toolview` cards (`AcpReadCard`, `AcpEditCard`, `AcpExecuteCard`, `AcpOtherCard`) with file paths, unified line diffs, terminal command/exit status, and Antigravity status metadata.

---

## 3. Turn-1 Hard Family Gate & Model Selector Isolation

**Safety Invariant**: DeepSeek Harness models (`family: 'dsh'`) and Antigravity ACP models (`family: 'agy-acp'`) are incompatible tool/context worlds. Once a session completes Turn 1 (first user prompt sent), cross-family switching in that session is **irreversibly locked**.

### Three-Layer Host Enforcement (`src/host/gate/`)
1. **Layer 1 — Session Projection (`projection.ts`)**: Registers `agyAcpRuntime` (`ctx.sessionProjections.register`), folding session events and Turn-1 completion state (`lockedFamily`: `'dsh' | 'agy-acp' | null`, turn count, engine lock flags) pushed reactively to clients via `useProjection('agyAcpRuntime')`.
2. **Layer 2 — RPC Interception (`rpc-gate.ts`)**: Wraps `selectModel` RPC and filters updates:
   - Rejects cross-family model selection once `lockedFamily` is established (or intra-family switches if `strictSingleModelLock: true`).
   - Prevents `agy-acp` selections from polluting DSH's global `agentDefaultModel` setting.
3. **Layer 3 — Execution Backstops (`step-gate.ts`)**: Hooks `agent/pre-step` and `llm/stream` so even out-of-band or restored calls violating the Turn-1 family lock abort immediately before execution.

### Client Model Menu Separation (`src/client/features/model-selector/styles.ts`)
- Mirrors active engine state onto HTML attributes consumed by CSS `[data-model-menu]` rules:
  - When **Antigravity** is active, non-AGY providers and the DSH-only **"智能体团队"** (Agent Team) option are hidden from the model picker.
  - When **DSH** is active, `agy-acp` models are hidden from the model picker.
  - Controlled cohesively by the top-left Dual-Engine Toggle.

---

## 4. Sticky Default Model & Thinking Effort (`src/host/gate/rpc-gate.ts`, `src/client/features/engine-toggle/store.ts`)

- **Requirement**: Without manual settings forms, selecting a model + reasoning effort in one conversation automatically becomes the default for the next new conversation **within the same `DSH_HOME` and engine family** (cost optimization: avoids resetting to expensive defaults like `neon` when the user chose `hydrogen`).
- **Mechanism**:
  - `FamilyDefaultTracker` stores `lastDshSelection` (`config.lastDshSelection`) and `lastAgySelection` (`config.lastAgySelection`) as volatile JSON (`{ provider, model, reasoningEffort? }`) persisted via `ctx.configEditor.edit()`.
  - `store.ts` caches selections safely without overwriting saved reasoning effort with empty fallbacks, and validates candidate model + effort against currently advertised `listModels()` capabilities (falling back gracefully if an account loses access to a model ID).

---

## 5. Slash Commands, `@` Completion & Skills Isolation (`src/host/commands/acp-command-bridge.ts`)

| Requirement | Implemented Behavior |
|---|---|
| **`@` File/Folder + `Tab` Completion** | Native DSH composer `@` path indexing and `Tab` completion remain untouched and fully functional in both engines. |
| **Skill Catalog Isolation (`sessionSkillCatalog.list`)** | Under `'agy-acp'`, DSH's `~/.dsh/skills` entries are filtered out of slash suggestions so Antigravity exposes its own `~/.gemini/config/skills` + live ACP `available_commands_update` commands (including `/learn`, `/swarm`). |
| **`/learn` Proposal Confirmation** | Reuses DSH `ask_question` confirmation UX when `/learn` generates learning proposals (maximizing maintainability without degrading user approval). |
| **`/goal` Pass-Through** | Passes `/goal` intent cleanly to the active ACP session without misleading DSH-only side effects. |
| **`/plan` Sync** | Synchronizes DSH `plan/mode` with ACP `session/set_mode('plan')` and back. |
| **Command Discovery Route** | `GET /api/agy-acp/commands` serves merged native DSH general commands + ACP session commands for the composer autocomplete menu. |

---

## 6. Per-Session Permission & Turbo Mode (`src/host/approval/permission-bridge.ts`)

- **Supported ACP Modes**: `'default' | 'accept-edits' | 'plan'` (`acpPermissionMode` default `'default'`), plus preset mapping `AGY_TURBO_PERMISSION_PRESETS`:
  - `default` -> `{ acpMode: 'default', autoApprove: false }`
  - `accept-edits` -> `{ acpMode: 'accept-edits', autoApprove: false }`
  - `turbo` -> `{ acpMode: 'accept-edits', autoApprove: true }`
  - `plan` -> `{ acpMode: 'plan', autoApprove: false }`
- **Turbo Semantics**:
  - No global `agy` binary `--yolo` / skip-permission flags are ever passed.
  - Per-session Turbo activates when `sessionTurboOverrides.get(sessionId) === true`, when DSH session events (`sandbox/mode = 'danger-full-access'` + `approval/policy = 'never'`, or `permissionPresets.current(session) === 'danger-full-access'`), or when `config.turboAutoApprove` is true without explicit session opt-out.
  - When active, `session/request_permission` **short-circuits** with `allow_always` / `allow_once` **before** calling `ctx.approval.request()`. Otherwise it delegates interactively to DSH native `ctx.approval.request()`.

---

## 7. Authentication & Quota Panel (`src/host/acp/auth-manager.ts`, `src/client/features/settings-panel/`)

- **SSH-Free OAuth Flow**:
  - Spawns official `agy acp --login`, parses the printed Google OAuth authorization URL cleanly without leaking tokens, displays it in Settings for local click-open, and accepts pasted authorization code or full callback URL via stdin (`POST /api/agy-acp/auth/callback`) so remote VPS users do not need an interactive SSH terminal.
- **Clean Collapsible Signed-In State**:
  - Captures signed-in account email from `Logged in as <email>` output and persists it in volatile `accountEmail`.
  - Automatically collapses the login input card once authenticated, displays the signed-in email + account info (dropped the extraneous remark input row per user UI feedback), and uses two-step confirmation for sign-out (`POST /api/agy-acp/auth/logout`).
- **Complete Quota Groups**:
  - Displays quota bars for **both** `Gemini` models and `Claude and GPT models` (restored after verifying ACP actually serves Claude Opus/Sonnet alongside Gemini models cleanly under the official `agy acp` process).
