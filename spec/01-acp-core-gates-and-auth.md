# Spec 01: ACP Core, Turn-1 Hard Gate, Commands, Sticky Models & Auth

## 1. Standalone ACP Agent Driver & Stream Bridge (`src/host/driver/`, `src/host/acp/`)

- **Independent Driver (`AcpAgentDriver`, `driver-helpers.ts`, `driver-stream.ts`)**: `src/host/index.ts` intentionally omits `'llm'` and intercepts `SessionController.prompt` / `cancel` (`installAcpAgentDriver`). DSH sessions pass through untouched; AGY sessions run directly against `agy acp` and emit native DSH `SessionEvent`s (`turn/start`, `user/message`, `step/start`, `tool/call`, `tool/result`, `assistant/message`, `step/end`, `turn/end`) plus live `agent/status` and `agent/assistant-stream` frames (`AssistantStreamAttempt`) without entering `ReactLoopAgent`.
- **Process & Protocol (`process-pool.ts`, `agent-link.ts`)**: Pools `agy acp` (`>= 1.5.16`) over `@agentclientprotocol/sdk` `ndJsonStream`, syncs `model` / `reasoningEffort` / `acpPermissionMode`, forwards real image/file attachments, and handles `replaceGeneration` compaction/fork sync (`compaction-guard.ts`).

---

## 2. Native Tool Parity & Clickable File Mentions (`native-tool-bridge.ts`, `chat-file-mentions/`)

To reuse DSH's native `dsh-client-ui-tool` renderers cleanly instead of maintaining parallel UI cards:

1. **`native-tool-bridge.ts`**: Unwraps `mcp_dsh_*` / `dsh::*` names and maps ACP `read`/`edit`/`write`/`bash`/`grep`/`glob`/`web_search`/`web_fetch`/`todo_write`/`acp_other` calls to native DSH tool names, args, and `presentationMeta` (`path`, `cwd`, `diffs`, `exitCode`). Identity derives from the ACP tool name only; `move`/`delete` and calls without native-shaped result fields stay on DSH's generic card.
2. **`chat-file-mentions/register.ts`**: Wraps DSH `chatFileMentions` to resolve `file://` URIs, absolute paths, workspace-relative paths, and `:line`/`#Lline` suffixes into clickable file links. Uses `ctx.get?.('sessions')` (never uninjected `ctx.sessions`) and fail-open `try/catch` around `forClosing`/`resolve` so file-mention resolution can never crash or abdicate `AssistantNodeView`.

---

## 3. Turn-1 Hard Family Gate & Standalone AGY Model Picker

**Safety Invariant**: DeepSeek Harness (`family: 'dsh'`) and Antigravity ACP (`family: 'agy-acp'`) cannot mix inside a session once Turn 1 begins.

- **Server-Side Gate (`projection.ts`, `routes/api.ts`, `acp-agent-driver.ts`)**: The engine family is durable state in a `storageDomain` row (`AcpSessionStore.saveEngine`/`stateOf`), written before the first Antigravity turn is admitted; `agyAcpRuntime` is only a UI projection (`stateVersion: 5`) of it. `POST /api/agy-acp/session-engine` returns `409` on cross-family changes after Turn 1 (or any change when `strictSingleModelLock: true`), while allowing intra-family AGY model/effort changes when `!strictSingleModelLock` and recording `defaultsTracker` sticky selections. `AcpAgentDriver` verifies `!runtime?.locked || runtime.family === 'agy-acp'` before driving any turn.
- **Client Flow & Picker (`engine-toggle/store.ts`, `model-selector/AgyModelPicker.tsx`)**: Engine toggle routes `'agy-acp'` switches and model selections through `POST /api/agy-acp/session-engine` (never calling DSH `selectModel` on unregistered `'agy-acp'`); `'dsh'` switches send the target `provider`/`model`/`reasoningEffort` in the same POST, so the host performs one atomic transition (no separate DSH `selectModel`). When Antigravity is active, `AgyModelPicker` mounts in `conversation.input.right` (backed by per-model `thought_level` discovery in `status.availableAgyModels`, without copying one model's efforts onto others and without fake `1M` badges) while CSS hides the stock DSH `conversation.input.model` sibling. Its popover mirrors DSH's native `ModelSelect` two-level drill-down (`root` -> `model` / `effort`, omitting DSH's overlapping `智能体团队协作` row), keeps the four-color Aurora star prefix on the trigger, and safely bridges `conversation.input.model.label` so `@xiaoxia/dsh-client-ui-model-badges` decorates AGY models per `DSH_HOME` when installed.

---

## 4. Sticky Default Model & Thinking Effort (`src/host/gate/family-defaults.ts`, `src/client/features/engine-toggle/store.ts`)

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
| **Command Discovery Route** | `GET /api/agy-acp/commands` serves the live ACP session command snapshot (`getLatestAcpCommands`); DSH's own commands are not merged here. |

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
