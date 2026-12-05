# Spec 04: Verification Matrix, API/Config Reference & Known Backlog

## 1. HTTP API & Configuration Contract

### Registered WebServer Routes (`src/host/routes/api.ts`)
| Method | Path | Responsibility |
|---|---|---|
| `GET` | `/api/agy-acp/status` | Active subpaths, ACP binary/version availability, Turn-1 projection readiness, persisted UI config snapshot. |
| `POST` | `/api/agy-acp/config` | Mutate volatile plugin preferences (`dshTheme`, `agyTheme`, `soulMemoryEnabled`, `cordisDefaultEnabled`, `presentEnabled`, `forwardWorkspaceInstructions`, `acpPermissionMode`, `turboAutoApprove`, `hideHeroPresetInAgy`, `filterSidebarByEngine`, `staticVisualMode`, `heroTitle`, `heroBadge`, etc.) and persist via `configEditor`. |
| `GET` | `/api/agy-acp/session-options` | Read per-session Cordis toggle & permission preset / Turbo override state. |
| `POST` | `/api/agy-acp/session-options` | Update per-session Cordis toggle, ACP permission mode, and Turbo auto-approve override + sync live ACP link if active. |
| `GET` | `/api/agy-acp/commands` | Merged native DSH slash commands + live ACP session `available_commands_update` list (isolated from `~/.dsh/skills` in AGY mode). |
| `GET` | `/api/agy-acp/telemetry` | Current & historical `agyAcpTelemetry` summary + turn breakdown for the requested session. |
| `GET` | `/api/agy-acp/workbench` | Antigravity conversation discovery, subagent tree, and Swarm board state (`./swarm`). |
| `GET` | `/api/agy-acp/workbench/transcript` | Subagent/main transcript lines from `~/.gemini/antigravity/brain/` (`AgyBrainReader` path-guarded). |
| `GET` | `/api/agy-acp/workbench/artifact` | Safe brain artifact read & media preview (`realpath` containment enforced). |
| `GET` | `/api/agy-acp/auth/status` | Signed-in status, persisted email (`accountEmail`), Gemini & `Claude and GPT models` quota bars. |
| `POST` | `/api/agy-acp/auth/login` | Start official `agy acp --login` flow and surface Google OAuth authorization link. |
| `POST` | `/api/agy-acp/auth/callback` | Submit pasted authorization code or full callback URL to waiting `agy acp --login` stdin and persist email. |
| `POST` | `/api/agy-acp/auth/logout` | Terminate auth session cleanly after two-step UI confirmation. |

### Configuration Schema (`src/host/config.ts`)
- Core: `agyBin` (`'agy'`), `strictSingleModelLock` (`false`).
- Theme presets: `dshTheme` (`'dsh-native'`), `agyTheme` (`'gemini-optical'`), plus legacy deprecated compatibility fields (`activeTheme`, `agyAutoLink`, `agyAutoTheme`, `manualOverride`).
- Submodules & Forwarding: `soulMemoryEnabled` (`true`), `cordisDefaultEnabled` (`false`), `presentEnabled` (`true`), `forwardWorkspaceInstructions` (`false`).
- Permissions & Defaults: `acpPermissionMode` (`'default'`), `turboAutoApprove` (`false`), `lastDshSelection` (`''`), `lastAgySelection` (`''`).
- Hero, Sidebar & Auth UI: `hideHeroPresetInAgy` (`true`), `filterSidebarByEngine` (`true`), `staticVisualMode` (`false`), `heroTitle` (`''`), `heroBadge` (`''`), `accountRemark` (`''`), `accountEmail` (`''`).

---

## 2. Verification Matrix (Honest Observed Status)

> Every entry distinguishes offline automated verification from live runtime browser/instance validation. No item without observed post-edit evidence is marked `PASS`.

| Gate / Scope | Command / Method | Current Status | Notes |
|---|---|---|---|
| TypeScript (`host` + `client`) | `pnpm run typecheck` | `PASS` | Zero TypeScript errors across `tsconfig.json` and `tsconfig.client.json`. |
| Host & Client Build | `pnpm run build` | `PASS` (at `d424094`, no `src/` edits since) | `tsc` + `tsdown` (`clean: false` for live `link:` safety); `verify_dsh_plugin.py` validated `lib/` outputs cleanly after `spec/` creation. |
| Official Plugin Structure Gate | `pnpm run verify` (`verify_dsh_plugin.py .`) | `PASS` (`0 errors, 0 warning(s)`) | Checks `package.json`, icons, locales, Path-A `README.md`, and compiled outputs (`engines.dsh = ^0.2.3-alpha.3`). |
| Deterministic Test Suite | `pnpm test` (`node --experimental-strip-types --test tests/**/*.test.ts`) | `PASS` (`129/129` across `18` suites, `0` failed, `0` skipped) | Covers `tests/host/*` (12 files) & `tests/client/*` (5 files) including strict Cordis `Proxy`, Composer FSM, Turn-1 gates, MCP submodules, Trajectory truthfulness, Telemetry, Workbench, Turbo permissions. |
| Headless Chromium Visual Check | Chromium `--headless --screenshot` against HTML fixture | `PASS` (at `d424094`) | Verified `superellipse(1.5)` ring/aura corner alignment on synthetic DOM fixture (`scratch/test-rainbow.png`). |
| Outer Mount & Standard Checks | `node src/checks/check-mount.mjs 05-子代理接入/dsh-agy-acp` & `npm run check:standard -- 05-子代理接入/dsh-agy-acp` | `PASS` (`FAIL=0 WARN=0`, `0 error(s), 0 warning(s)`) | Confirms clean `cordis.patch.yml`, clean profile isolation, `index.md` registration, and pre-pack contract. |
| Live `:3181` Interactive Verification | Real browser interaction on `dsh-xiazhenxin :3181` | `NOT VERIFIED` | Live `:3181` build was rebuilt cleanly (`d424094`); interactive visual confirmation on user's browser pending user check (rule forbids unauthorized restart/mutation of `:3181`). |
| Live `:3182` Chrome DevTools MCP | Interactive Chrome DevTools inspection on `dsh-nihanbing :3182` | `NOT VERIFIED` (`BLOCKED`) | Chrome DevTools MCP blocked earlier by missing `DevToolsActivePort` on remote host; HTTP SSR/bundle delivery still relies on unit tests + host checks. |
| Live Multi-Worker `swarm(add)` inside DSH | End-to-end live ACP swarm session inside DSH | `NOT VERIFIED` | Covered via unit tests (`phase7-workbench.test.ts`), not executed as a live end-to-end ACP multi-worker swarm inside `:3182`. |

---

## 3. Code Review History & `/coding-guidelines` Modularization Backlog

- **Completed Audit Reports**:
  - Phase 6 Independent Code Review (`80c24db` / `d574260`): Closed sidebar badge/overflow, quota group, email persistence, and ToS documentation items.
  - Themes v1.2 Independent Code Review ([`20261205-Themes-v1.2独立代码审查.md`](../代码审查报告/20261205-Themes-v1.2独立代码审查.md)): Closed 1 P0 (light/dark token contrast gaps), 7 P1 (`WeakSet` typing, `ThemeRuntime` resolution, `theme:transitioning`, ARIA quartet, `resetDefaults`, FSM debounces, strict proxy checks), and 3 P2 findings prior to commit `d424094`.
- **Modularization Backlog (Measured Before Spec Creation: 21,211 total `src/` lines)**:
  Under `/coding-guidelines` (`<= 300` target lines/file, `< 500` hard cap unless decomposed), 12 source files currently exceed 500 lines and are scoped for the next audit + refactor pass (without breaking public exports or 17 test suites):
  1. `src/host/workbench/brain-reader.ts` (833L)
  2. `src/client/features/workbench/styles.ts` (806L)
  3. `src/host/commands/acp-command-bridge.ts` (679L)
  4. `src/host/acp/auth-manager.ts` (651L)
  5. `src/host/acp/turn-bridge.ts` (645L)
  6. `src/client/slots/conversation-input/register.tsx` (621L)
  7. `src/host/routes/api.ts` (610L)
  8. `src/host/acp/agent-link.ts` (596L)
  9. `src/host/adapter/llm-adapter.ts` (554L)
  10. `src/client/features/engine-toggle/store.ts` (554L)
  11. `src/client/features/telemetry/TelemetryDockPills.tsx` (542L)
  12. `src/client/features/theme-engine/composer-css.ts` (519L)
