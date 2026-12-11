/**
 * How one ACP turn ends: completed, cancelled, failed, or after a lost append.
 *
 * The native token derivation discloses a turn only when every step has a
 * valid settlement. ACP reports token
 * usage once, on the prompt response, so the turn's authoritative usage is attached
 * here — to the step whose message is still open, or to one final empty-content
 * message when the last step was already committed live. A turn whose peer reported
 * no usable counters carries no usage at all, which keeps the native derivation
 * truthful instead of reporting the live zero placeholders as a real zero total.
 *
 * Kept apart from `driver-recorder.ts` so that module stays the ACP round / step
 * lifecycle only and both stay inside the repository file budget.
 *
 * @module host/driver/driver-turn-tail
 */
import type { PromptResponse } from '@agentclientprotocol/sdk';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { TokenUsage } from '@deepseek-ai/dsh-llm';
import type { TurnEndCancelCause } from '@deepseek-ai/dsh-session';
import { parsePromptResponseUsage } from '../acp/turn-helpers.js';
import type { AcpTurnCompletion } from './recorder-types.js';
export declare class AcpEmptyResponseError extends Error {
    constructor(diagnostic?: string);
}
/** The explicit failure one unsettled tool call is recorded with. */
export interface AcpToolFailure {
    readonly code: string;
    readonly reason: string;
}
/** The recorder state and operations the finish paths drive. */
export interface AcpTurnTailOps {
    readonly ctx: Context;
    readonly agent: Agent;
    readonly dshSessionId: string;
    readonly turn: number;
    readonly modelId: string | undefined;
    readonly appendEvent: (type: string, data: unknown, surfaceOp?: 'append') => {
        seq: number;
    };
    readonly emitAgentError: (error: unknown) => void;
    /** The finish tail owns step closure from here on; no later event may open a step. */
    readonly beginFinish: () => void;
    /** Whether an earlier append already failed: no finish path may write above it. */
    readonly appendFailed: () => boolean;
    /** Drop calls that were declared but never advertised (an interrupted round keeps no trace of them). */
    readonly dropPendingCalls: () => void;
    /** Never returns: rethrows the first append failure after a valid close or an open-tail mark. */
    readonly abandonFailedTail: () => never;
    /** Whether this recorder may still finish (started and not already ended). */
    readonly canFinish: () => boolean;
    readonly isStepOpen: () => boolean;
    readonly hasOpenAttempt: () => boolean;
    readonly pendingCount: () => number;
    readonly bufferedCount: () => number;
    readonly interruptedPrefixLength: () => number;
    readonly modelSteps: () => number;
    /** 1 when a model round is still in flight (visible deltas, queued content, or waiting calls). */
    readonly openRound: () => number;
    readonly latestContext: () => {
        readonly used: number;
        readonly size: number;
    } | null;
    readonly turnStartedAt: () => number;
    readonly commitBatch: (usage: TokenUsage | undefined) => void;
    readonly commitAttemptMessage: (usage: TokenUsage | undefined, interrupted: boolean) => void;
    readonly settleLogOnlyAttempt: () => void;
    readonly openNextStep: () => void;
    readonly pushBuffered: () => void;
    readonly settleUnsettled: (failure: AcpToolFailure) => void;
    readonly closeStep: () => void;
    readonly markEnded: () => void;
    readonly resolveTurnUsage?: (parsed: ReturnType<typeof parsePromptResponseUsage>) => TokenUsage | undefined;
}
/** The two terminal entry points the recorder exposes. */
export interface AcpTurnTail {
    completeTurn(response: PromptResponse, completion?: AcpTurnCompletion): void;
    failTurn(error: unknown, completion?: {
        readonly aborted?: boolean;
        readonly cancelCause?: TurnEndCancelCause;
    }): void;
}
/** Build the finish paths around one recorder's live state. */
export declare function createAcpTurnTail(ops: AcpTurnTailOps): AcpTurnTail;
