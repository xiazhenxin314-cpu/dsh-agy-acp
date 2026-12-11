/**
 * Non-interrupting prompt queue and native steering probe for AGY ACP sessions.
 *
 * Aligns with DSH's native `agent.inbox` (`nextTurn` -> `placement: 'queued'` in
 * `QueueDock`; `nextStep` user messages -> `placement: 'steering'`, held outside
 * `QueueDock` with no row-level dock visibility) so `SessionState.queue`,
 * `observeState`, `updateQueue` (`edit` / `remove` / `steer`), and `requestId`
 * idempotency all work without ever interrupting a running or parked ACP prompt.
 *
 * @module host/driver/prompt-queue
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SessionPromptRequest, SessionUpdateQueueRequest, SessionUpdateQueueValue } from '@deepseek-ai/dsh-api-session-controller';
import { type MessageId, type UserMessage } from '@deepseek-ai/dsh-llm';
/** Native steering capability probe result for an ACP session. */
export type AcpSteeringMode = 'injected' | 'promptRequired';
/**
 * Capability boundary for mid-turn steering.
 *
 * Returns `'promptRequired'` until `agy acp` declares a native `_session/steering`
 * extension, so callers always queue non-interruptively instead of issuing `session/cancel`.
 */
export interface AcpSteeringProbe {
    canSteer(agent: Agent): AcpSteeringMode;
}
export declare const defaultAcpSteeringProbe: AcpSteeringProbe;
export declare class AcpPromptQueue {
    private readonly ctx;
    private readonly fallbackInboxes;
    private readonly suppressedDrain;
    private readonly inFlightRequestIds;
    private readonly claimingIds;
    private readonly probe;
    constructor(ctx: Context, probe?: AcpSteeringProbe);
    canSteer(agent: Agent): AcpSteeringMode;
    private inboxOf;
    trackInFlightRequest(sessionId: string, requestId: string | undefined): () => void;
    hasRequestId(agent: Agent, requestId: string): boolean;
    hasPending(agent: Agent): boolean;
    /** Record a validated prompt in `agent.inbox` without interrupting active/parked work. */
    enqueue(agent: Agent, message: UserMessage, mode?: SessionPromptRequest['mode']): void;
    /**
     * Dequeue the next prompt to run once the session settles naturally:
     * user `'steering'` entries (`nextStep`, FIFO) take precedence over `'queued'` (`nextTurn`, FIFO).
     */
    peekNext(agent: Agent): UserMessage | undefined;
    markClaiming(sessionId: string, id: MessageId): void;
    clearClaiming(sessionId: string, id: MessageId): void;
    removeById(agent: Agent, id: MessageId): void;
    retireMessage(agent: Agent, message: UserMessage): void;
    dequeueNext(agent: Agent): UserMessage | undefined;
    /** Suppress automatic drain after an explicit Stop (`cancelSession` / `agy-wait` stop). */
    suppressDrain(sessionId: string): void;
    allowDrain(sessionId: string): void;
    shouldDrain(agent: Agent): boolean;
    /** Apply native DSH `updateQueue` (`edit` / `remove` / `steer`) without calling `agent.steer()`. */
    updateQueue(agent: Agent, request: SessionUpdateQueueRequest, acceptingSteer: boolean): SessionUpdateQueueValue;
    releaseSession(sessionId: string): void;
    dispose(): void;
}
