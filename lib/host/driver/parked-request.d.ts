/**
 * Per-request pieces of the parked ACP prompt: shared types, cancellation error,
 * and the single-prompt runner that decides when to soft-yield.
 *
 * The manager (`parked-prompt.ts`) owns the parked lifecycle across prompts; this
 * module owns one request's measured quiet windows and ACP-first cancel protocol.
 *
 * @module host/driver/parked-request
 */
import type { PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { TurnEndCancelCause } from '@deepseek-ai/dsh-session';
import type { AcpAgentLink } from '../acp/agent-link.js';
import { AcpCancelUnconfirmedError } from '../acp/cancel-error.js';
import type { AcpTurnRecorder } from '../journal/recorder-types.js';
import type { ParkedPromptManager } from './parked-prompt.js';
import type { AgyWaitJob } from './wait-job.js';
/** Legacy single-window default (the with-text window); kept for importers. */
export declare const DEFAULT_SOFT_YIELD_MS = 4000;
/** How often a policy may re-check progress that changed without a new frame. */
export declare const DEFAULT_PROGRESS_POLL_MS = 250;
/** Frames that prove AGY resumed real work (text, thought, or a tool call). */
export declare function isSubstantiveResumeUpdate(update: SessionUpdate): boolean;
export type ParkedDrainOutcome = {
    readonly outcome: 'none';
} | {
    readonly outcome: 'drained';
} | {
    readonly outcome: 'invalidated';
    readonly reason: 'timeout' | 'link-closed' | 'error';
    readonly error: AcpCancelUnconfirmedError;
};
export type ParkedRunResumedTurn = (agent: Agent, run: (signal: AbortSignal, getCancelCause: () => TurnEndCancelCause | undefined) => Promise<void>) => Promise<void>;
export type ParkedPhase = 'parked' | 'resuming' | 'draining' | 'settling' | 'settled';
/** One parked prompt and everything needed to resume or void it. */
export interface ParkedAcpPrompt {
    readonly sessionId: string;
    readonly agent: Agent;
    readonly acpSessionId: string;
    readonly link: AcpAgentLink;
    /** Local SDK-request cancellation; aborted only after the binding is voided. */
    readonly promptController: AbortController;
    readonly promptPromise: Promise<PromptResponse>;
    readonly unregister: () => void;
    readonly onFinalSettlement: (response: PromptResponse, aborted: boolean, phase?: 'parked') => Promise<void>;
    readonly onParkedFailure?: (error: unknown) => void;
    readonly createResumeRecorder: (turnNumber: number) => AcpTurnRecorder;
    readonly runResumedTurn: ParkedRunResumedTurn;
    /** Synchronously invoked on invalidation so the caller can fence, then awaited. */
    readonly onInvalidated?: (error: AcpCancelUnconfirmedError) => Promise<void> | undefined;
    /** Fired after the entry is dropped and unregistered (admission may proceed). */
    readonly onReleased?: (() => void) | undefined;
    readonly role?: string | undefined;
    readonly parkedAt: number;
    waitJob?: AgyWaitJob | undefined;
    readonly bufferedUpdates: SessionUpdate[];
    phase: ParkedPhase;
    activeRecorder?: AcpTurnRecorder;
    recordingFailure?: unknown;
    cancelDispatched: boolean;
    drainPromise?: Promise<ParkedDrainOutcome>;
    resumeDone?: Promise<void>;
    invalidation?: Promise<void>;
    /** Resolves only once the natural-settlement watermark finished. */
    finalization?: Promise<void>;
    /** Resolves when a dispatched cancel passes its acknowledgement deadline. */
    cancelDeadline?: Promise<void>;
    resolveCancelDeadline?: (() => void) | undefined;
    ackTimer?: ReturnType<typeof setTimeout> | undefined;
}
export interface RunPromptWithSoftYieldParams {
    readonly manager: ParkedPromptManager;
    readonly sessionId: string;
    readonly agent: Agent;
    readonly link: AcpAgentLink;
    readonly acpSessionId: string;
    readonly acpPrompt: Parameters<AcpAgentLink['prompt']>[1];
    readonly turnSignal: AbortSignal;
    readonly onUpdateFailure: (err: unknown) => void;
    readonly recorder: AcpTurnRecorder;
    /** Test-only overrides for the two measured quiet windows. */
    readonly quietMs?: {
        readonly withText?: number;
        readonly withoutText?: number;
    } | undefined;
    /** Legacy single-window override (with-text window). */
    readonly softYieldMs?: number | undefined;
    /** Progress poll for state that changed without a frame (journal flush); 0 disables. */
    readonly progressPollMs?: number | undefined;
    /** Bound on the peer's settlement after `session/cancel` (default 5000ms). */
    readonly cancelAckTimeoutMs?: number | undefined;
    readonly onPermission: (req: Parameters<Parameters<AcpAgentLink['registerSession']>[1]['onPermission']>[0], sig: AbortSignal) => ReturnType<Parameters<AcpAgentLink['registerSession']>[1]['onPermission']>;
    readonly onFinalSettlement: ParkedAcpPrompt['onFinalSettlement'];
    readonly onParkedFailure?: ParkedAcpPrompt['onParkedFailure'];
    readonly createResumeRecorder: (turnNumber: number) => AcpTurnRecorder;
    readonly runResumedTurn: ParkedRunResumedTurn;
    /** Invoked synchronously when this prompt must be voided, then awaited. */
    readonly onInvalidated?: (error: AcpCancelUnconfirmedError) => Promise<void> | undefined;
    /** Fired after the parked entry is dropped and unregistered. */
    readonly onReleased?: (() => void) | undefined;
    /** Read-only frame tap (e.g. last occupancy for end-of-turn compaction). */
    readonly onUpdate?: (update: SessionUpdate) => void;
}
export type SoftYieldPromptResult = {
    readonly outcome: 'parked';
} | {
    readonly outcome: 'settled';
    readonly response: PromptResponse;
    readonly sawOutput: boolean;
    readonly updateFailure: unknown;
} | {
    readonly outcome: 'cancel-unconfirmed';
    readonly error: AcpCancelUnconfirmedError;
};
/**
 * Run one ACP prompt, soft-yield it once the measured quiet window elapses, and
 * report a cancellation the peer never confirmed as `cancel-unconfirmed`.
 */
export declare function runPromptWithSoftYield(params: RunPromptWithSoftYieldParams): Promise<SoftYieldPromptResult>;
