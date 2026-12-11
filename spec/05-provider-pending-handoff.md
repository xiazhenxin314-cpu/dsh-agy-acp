# 05 — Provider Context Handoff & Return Ticket (Pending Explorations)

> Status: **Pending (Exploration Only — Out of P0 Scope)**
> Related modules: `./provider`, `src/host/adapter/compaction-guard.ts`, `src/host/driver/acp-agent-driver.ts`

## Core Project Positioning

`@xiaoxia/dsh-agy-acp` exists to maximize the synergistic capabilities formed by interleaving **Antigravity ACP (`agy acp`)** and **DeepSeek Harness (DSH)** under one premise: **using Antigravity's native Gemini models as the primary unique capability**.

- When a task needs multi-provider collaboration, `./subagents` delegates directly to DSH's native `ctx.subagents` runtime (`ReactLoopAgent`), rather than rebuilding a multi-provider harness inside `agy acp`.
- Switching between two bridged DSH providers *inside* `agy acp` is treated as a **non-goal (pseudo-requirement)**: DSH itself already records the full session, so returning to DSH natively is strictly simpler and higher-fidelity than hopping across bridged ACP processes.

---

## Pending Exploration 1: Bridged / DSH → AGY Structured Context Compression Handoff

### Current Limitation
In `src/host/adapter/compaction-guard.ts`, when a fresh ACP session is opened on an existing DSH conversation, `<session_context_sync>` currently concatenates only `user` and `assistant` `type === 'text'` blocks:
- Tool calls, tool results, file diffs, and error states are dropped.
- There is no token budget or structured handoff schema, so long DSH histories either truncate silently or degrade AGY's first-turn grounding.

### Proposed Direction (Future)
Reuse DSH's own `compact` prompt / checkpoint mechanism to synthesize a **bounded, structured handoff summary** before injecting it into a fresh `agy acp` session.

### Explicit Compression Boundaries to Define Before Implementation
1. **Input Scope**: Only committed turns prior to the ACP handoff watermark (`syncedMessageCount`); never include unaccepted inbox items or transient UI state.
2. **Must-Preserve Fields**:
   - Active goal & locked user constraints;
   - Key file paths modified/read and current workspace state;
   - Pending decisions, unresolved errors, and exact verification results;
   - Explicit list of dropped detail categories (so AGY knows what to re-read from disk rather than hallucinating).
3. **Hard Token Budget**: Cap the injected `<session_context_sync>` payload to a deterministic character/token ceiling (e.g., 8k–16k tokens) with fail-closed fallback if DSH compaction fails or times out.
4. **Non-Invasive Boundary**: Never mutate or rewrite DSH's durable session log for the sake of ACP formatting; the compressed handoff is an ACP-side projection only.

---

## Pending Exploration 2: AGY → Native DSH Session ("One-Way Return Ticket")

### Problem Statement
Because `AcpAgentDriver` persists AGY turns as native DSH `SessionEvent`s, a user who starts in AGY ACP (Gemini) and later wants to continue the same conversation in native DSH (`ReactLoopAgent` with any DSH provider) already has the session on disk — forming a natural **one-way return ticket** (`AGY ACP → Native DSH`) that avoids bridged-provider ↔ bridged-provider switching inside `agy acp`.

### Open Compatibility Questions to Audit Before Implementation
1. **Engine Lock & Gate Relaxation**: Current Turn-1 hard gate locks `family === 'agy'` once `turnStarted === true`. Returning to DSH requires an explicit, user-confirmed one-way transition (e.g., "Continue in DSH") that records a durable engine-transition marker without corrupting prior AGY turn telemetry.
2. **Session Event Replay Fidelity**: Verify that every `SessionEvent` written by `createAcpTurnRecorder` (`user/message`, `assistant/message`, tool-call/result projections, `agy-acp/engine` plugin records, `agyAcpTelemetry` projections) replays cleanly through DSH's `ReactLoopAgent` prompt builder without orphan tool-use IDs or schema validation errors.
3. **Subagent Tree Continuity**: Confirm whether DSH `ctx.subagents` children spawned during the AGY phase remain addressable and visible under the same root session after handing control back to native DSH `ReactLoopAgent`.
4. **No Accidental Reverse Loop**: Explicitly keep the ticket **one-way** unless Exploration 1's bounded compression handoff is proven reliable.
