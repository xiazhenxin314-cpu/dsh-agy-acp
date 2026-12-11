/**
 * Contracts and state shapes of the native DSH V4 ACP turn recorder.
 *
 * Kept apart from the recorder implementation so `driver-recorder.ts` stays the turn
 * lifecycle only and inside the repository file budget, while `driver-stream.ts` keeps
 * re-exporting one public surface unchanged.
 *
 * @module host/driver/driver-recorder-types
 */
import type { PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SystemMessage, UserMessage } from '@deepseek-ai/dsh-llm';
import type { EpochHeader, RequestHeaderReason, TurnEndCancelCause } from '@deepseek-ai/dsh-session';
import type { MergedAcpToolState } from '../acp/tool-mapper.js';
import type { AgyBrainReader } from '../workbench/brain-reader.js';
import type { AdvertisedToolCall } from './stream-attempt.js';
import type { StepUsageCursor } from './step-usage.js';
import type { YieldObservation } from './yield-policy.js';
/**
 * The driver-side Swarm reader dependency: the attached reader itself, or a getter
 * resolved per turn through `resolveBrainReader` (driver-helpers).
 */
export type BrainReaderDep = AgyBrainReader | (() => AgyBrainReader | undefined);
/** The slice of a DSH Session the recorder writes through. */
export interface SessionAppendLike {
    append(type: string, data: unknown, options?: {
        ignorable?: boolean;
        surfaceOp?: 'append';
    }): unknown;
}
/** Inputs for one ACP prompt's native DSH V4 recording. */
export interface AcpTurnRecorderOptions {
    readonly ctx: Context;
    readonly agent: Agent;
    readonly session: SessionAppendLike;
    readonly dshSessionId: string;
    /** DSH turn this prompt records into. */
    readonly turn: number;
    readonly firstStep?: number;
    readonly modelId?: string | undefined;
    /** Dense live-frame revision allocator shared by every attempt in this Agent lifecycle. */
    readonly nextRevision: () => number;
    /** Attempt counter for `${sessionId}:${n}` attempt ids; defaults to one process-wide counter. */
    readonly nextAttempt?: () => number;
    /** Swarm reader for this turn; the driver resolves any getter before constructing the recorder. */
    readonly brainReader?: AgyBrainReader | undefined;
    /** Resolves the ACP session id once the link opened it (brain-owned subagent tracking). */
    readonly getAcpSessionId?: (() => string | undefined) | undefined;
    /** Coalesce window (ms) before flushing non-terminal tool_call batches so tool/call timestamps reflect tool start. Default 25ms (0 disables). */
    readonly toolCallFlushMs?: number | undefined;
    readonly getStepUsage?: () => StepUsageCursor | undefined;
    readonly onFailure?: (error: unknown) => void;
}
/** Optional context for completeTurn: caller abort state and prompt dispatch time. */
export interface AcpTurnCompletion {
    readonly aborted?: boolean;
    readonly startedAt?: number;
    readonly cancelCause?: TurnEndCancelCause;
}
/** Optional system prompt, request header (bridged MCP tool schemas), and `<system-reminder>` context messages committed with step 1. */
export interface AcpTurnStartPreamble {
    readonly systemMessage?: SystemMessage;
    readonly requestHeader?: {
        readonly header: EpochHeader;
        readonly reason: RequestHeaderReason;
    };
    readonly contextMessages?: readonly UserMessage[];
}
/** The one cohesive recorder surface the ACP driver drives. */
export interface AcpTurnRecorder {
    /** Current DSH step number (diagnostics). */
    readonly step: number;
    /** Append turn/start, step/start, optional system/message, user/message, and context reminders. */
    startTurn(message: UserMessage, preamble?: AcpTurnStartPreamble): void;
    /** Route one ACP session update into native V4 session events. */
    handleUpdate(update: SessionUpdate): void;
    /** Close the turn after `prompt()` resolved, mapping its stop reason. */
    completeTurn(response: PromptResponse, completion?: AcpTurnCompletion): void;
    /** Close the turn after `prompt()` rejected; the caller still rethrows the original error. */
    failTurn(error: unknown, completion?: {
        readonly aborted?: boolean;
        readonly cancelCause?: TurnEndCancelCause;
    }): void;
    /** Facts about the current wait; the scheduler alone decides the idle deadline. */
    yieldObservation?(): YieldObservation;
    canSoftYield?(): boolean;
    /** Soft-close this turn (completed, unmetered) so the UI goes idle while ACP waits for background work. */
    softYieldTurn?(): boolean;
}
/** One declared ACP call and exactly how much of it reached the log. */
export interface AcpCall {
    readonly state: MergedAcpToolState;
    /** Set once the owning assistant message committed; a result must reuse it verbatim. */
    advertised?: AdvertisedToolCall;
    /** Step that advertised the call; a result must record the same coordinates. */
    advertisedStep?: number;
    /** Whether the matching `tool/call` event actually committed. */
    emitted?: boolean;
    settled: boolean;
}
/** Whether an ACP call reports a terminal status. */
export declare function isTerminalStatus(status: MergedAcpToolState['status']): boolean;
