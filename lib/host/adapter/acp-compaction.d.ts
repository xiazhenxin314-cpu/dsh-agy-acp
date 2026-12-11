/**
 * DSH `/compact` for AGY sessions, served by the AGY conversation's OWN compaction.
 *
 * DSH's `BasicCompactionEngine` asks `ctx.llm.stream({ provider, model, purpose: 'compaction' })`
 * for a summary (`compaction-basic/src/summarizer.ts`). `dsh-agy-acp` registers no
 * `LlmAdapter`, so this interceptor answers that one request: it sends the exact
 * `/compact` prompt to the CURRENT ACP session (never a temporary session, never a
 * transcript injection, never a tool-capable summarizer session), waits for AGY to
 * settle, then reads the summary AGY wrote into its own local conversation database
 * (`steps.step_type = 23`, `<summary>` - wire facts W-18/W-20/W-21).
 *
 * Fail closed: an unreadable baseline, a missing/empty summary, no new compaction step,
 * a busy agent, or a foreign summary route all raise instead of inventing a checkpoint,
 * so DSH records `compaction/end {error}` and keeps its history unchanged. No other
 * model is ever used for an AGY session.
 *
 * Cancellation is fenced like the parked-prompt path: the ACP request is never aborted
 * locally, so a new prompt can never race a `/compact` AGY is still running. The peer's
 * own response confirms settlement; without it the binding is retired first.
 *
 * @module host/adapter/acp-compaction
 */
import type { ContentBlock as AcpContentBlock, PromptResponse } from '@agentclientprotocol/sdk';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SessionCallbacks } from '../acp/agent-link-helpers.js';
import type { AgyCompactionBaseline } from '../acp/conversation-db.js';
/** The exact prompt AGY's own compaction entry point expects; nothing else is sent. */
export declare const AGY_COMPACT_PROMPT = "/compact";
/** Bound for one `/compact` turn; W-18 measured ~10s on a moderate context. */
export declare const AGY_COMPACT_TIMEOUT_MS = 180000;
/**
 * One acquired AGY conversation. `release` only drops what this compaction acquired
 * (a `session/load`); it never closes the conversation or spawns a new session.
 */
export interface AcpCompactionConversation {
    readonly acpSessionId: string;
    /** One `/compact` request. The caller owns cancellation (see {@link retire}). */
    prompt(prompt: readonly AcpContentBlock[]): Promise<PromptResponse>;
    /** ACP `session/cancel` notification; the peer still owes a prompt response. */
    cancel(): Promise<void>;
    registerSession(callbacks: SessionCallbacks): () => void;
    /** Strict latest-compaction baseline (empty history is distinct from unreadable). */
    readCompactionBaseline(): AgyCompactionBaseline;
    /** Whether any model step (`step_type = 15`) exists strictly after `index`; `undefined` if unreadable. */
    hasModelStepAfter?(index: number): boolean | undefined;
    /** Fence and drop this session's binding after an UNCONFIRMED cancellation. */
    retire(): Promise<void>;
    /** Drop anything acquired for this compaction; never closes the conversation. */
    release(): void;
}
export interface AcpCompactionLogger {
    warn(message: string): void;
    debug?(message: string): void;
}
/** One-shot authorization for adopting an autonomous mid-turn AGY compaction step. */
export interface MidTurnCompactionCandidate {
    readonly acpSessionId: string;
    readonly baselineStepIndex: number;
    readonly stepIndex: number;
}
export interface AcpCompactionDeps {
    readonly ctx: Context;
    /** True only for sessions whose durable engine is AGY; a DSH session never matches. */
    readonly isAgySession: (dshSessionId: string) => boolean;
    readonly getAgent: (dshSessionId: string) => Agent | undefined;
    /**
     * Acquire the AGY conversation that owns this session. Must prefer the live
     * binding (including a bridged isolated-HOME link) and may `session/load` the
     * saved ACP session on a native link; it must never create a new session and
     * raises a descriptive error when no legal conversation exists.
     */
    readonly resolveConversation: (agent: Agent, signal: AbortSignal) => Promise<AcpCompactionConversation>;
    readonly promptTimeoutMs?: number;
    /** Bound on the peer's settlement after an ACP `session/cancel` (default 5000ms). */
    readonly cancelAckTimeoutMs?: number;
    /** Consume one-shot mid-turn adoption candidate; absent for manual `/compact` and pressure triggers. */
    readonly consumeMidTurnCandidate?: (dshSessionId: string) => MidTurnCompactionCandidate | undefined;
    readonly logger?: AcpCompactionLogger;
}
/** One expected, classified compaction failure; DSH records it as a failed summary. */
export declare class AgyCompactionError extends Error {
    readonly name = "AgyCompactionError";
}
/**
 * Intercept DSH's compaction summary request for AGY sessions only.
 *
 * The gate is DSH's own closed purpose plus the session's durable engine: a request
 * whose route names another provider is refused rather than forwarded, because the
 * checkpoint records that route as the summary's provenance and the summary must come
 * from AGY's conversation itself.
 */
export declare function installAcpCompactionInterceptor(deps: AcpCompactionDeps): () => void;
