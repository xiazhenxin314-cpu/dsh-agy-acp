# Spec 04: Verification Matrix, API/Config Reference & Runtime Gaps

## 1. HTTP API & Configuration Contract

### Registered WebServer Routes (`src/host/routes/api.ts`, `auth-routes.ts`)
| Method | Path | Responsibility |
|---|---|---|
| `GET` | `/api/agy-acp/status` | Active subpaths, ACP binary/version availability, `availableAgyModels`, Turn-1 projection readiness, persisted config snapshot. |
| `POST` | `/api/agy-acp/config` | Mutate volatile plugin preferences and persist via `configEditor`. |
| `POST` | `/api/agy-acp/session-engine` | Switch blank sessions (`dsh` <-> `agy-acp`), update intra-family AGY model/reasoningEffort (`!strictSingleModelLock`), record sticky defaults, and sync active `AcpAgentLink`. |
| `GET` / `POST` | `/api/agy-acp/session-options` | Read/update per-session Cordis toggle, ACP permission mode, and Turbo auto-approve override. |
| `GET` | `/api/agy-acp/commands` | Merged native DSH slash commands + live ACP `available_commands_update` list (isolated from `~/.dsh/skills`). |
| `GET` | `/api/agy-acp/telemetry` | Current & historical `agyAcpTelemetry` summary + turn breakdown. |
| `GET` | `/api/agy-acp/workbench{,/transcript,/artifact}` | Antigravity conversation discovery, subagent tree, Swarm board state, guarded transcript/artifact reads (`./swarm`). |
| `GET` / `POST` | `/api/agy-acp/auth/{status,login,callback,logout}` | Official `agy acp --login` OAuth code-paste flow, persisted `accountEmail`, and `Gemini` + `Claude and GPT models` quota bars. |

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
| Live `:3181` / `:3182` Browser Verification | End-to-end interactive UI + live `agy acp` session check | `NOT VERIFIED` |
