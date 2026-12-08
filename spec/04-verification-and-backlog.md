# Spec 04: Verification Matrix, API/Config Reference & Runtime Gaps

## 1. HTTP API & Configuration Contract

### Registered WebServer Routes (`src/host/routes/api.ts`, `auth-routes.ts`, `themes-api.ts`, `provider-api.ts`)
| Method | Path | Responsibility |
|---|---|---|
| `GET` | `/api/agy-acp/status` | Active subpaths, ACP binary/version availability, `availableAgyModels`, Turn-1 projection readiness, persisted config snapshot. |
| `POST` | `/api/agy-acp/config` | Mutate volatile plugin preferences and persist via `configEditor`. |
| `POST` | `/api/agy-acp/session-engine` | Switch blank sessions (`dsh` <-> `agy-acp`), update intra-family AGY model/reasoningEffort (`!strictSingleModelLock`), record sticky defaults, and sync active `AcpAgentLink`. |
| `GET` / `POST` | `/api/agy-acp/session-options` | Read/update per-session Cordis toggle, ACP permission mode, and Turbo auto-approve override. |
| `GET` | `/api/agy-acp/commands` | Live ACP `available_commands_update` snapshot (`getLatestAcpCommands`; DSH's own commands are not merged here). |
| `GET` | `/api/agy-acp/telemetry` | Current & historical `agyAcpTelemetry` summary + turn breakdown. |
| `GET` | `/api/agy-acp/workbench{,/transcript,/artifact}` | Antigravity conversation discovery, subagent tree, Swarm board state, guarded transcript/artifact reads (`./swarm`). |
| `GET` / `POST` | `/api/agy-acp/auth/{status,login,callback,logout}` | Official `agy acp --login` OAuth code-paste flow, persisted `accountEmail`, and `Gemini` + `Claude and GPT models` quota bars. |
| `GET` / `POST` | `/api/agy-acp-themes/{status,config}` | Theme engine activation status, active skin, ASCII starfield, static mode, and Hero copy (`./themes`). |
| `GET` / `POST` | `/api/agy-acp-provider/{status,config}` | Bridged DSH `ctx.llm` catalog and allowlist persistence (`./provider`). |

---

## 2. Automated Checks & Runtime Gap Ledger

| Gate / Scope | Command | Outcome |
|---|---|---|
| Invariant Check (`<= 500L` src, `<= 80L` slots, context & perf rules) | `pnpm run verify` (`node scripts/check-invariants.mjs`) | Verified on current commit |
| Official Plugin Structure Gate | `pnpm run verify:plugin` (`verify_dsh_plugin.py .`) | Verified on current commit |
| TypeScript (`host` + `client`) | `pnpm run typecheck` | Verified on current commit |
| Host & Client Build | `pnpm run build` | Verified on current commit |
| Full Deterministic Test Suite | `pnpm test` (`node --experimental-strip-types --test tests/**/*.test.ts`) | Verified on current commit |
| Outer Workspace Mount & Standard Checks | `node src/checks/check-mount.mjs 05-子代理接入/dsh-agy-acp` & `npm run check:standard -- 05-子代理接入/dsh-agy-acp` | Verified on current commit |
| Live `agy acp` (`1.5.25`) Protocol & Pinned V4 Probe | Direct `AcpAgentLink` + `AcpTurnRecorder` + pinned V4 validators | `PASS` (capabilities, 8-model per-model `thought_level`, tool turn V4, `loadSession`, `cancel` 14ms V4, `closeSession`) |
| Live `:3181` Browser Verification | End-to-end interactive UI check (T1–T6 remediated, `336/336` unit/integration pass) | `NOT VERIFIED` (T1–T6 landed & built; awaiting interactive browser spot-check on `:3181`) |
