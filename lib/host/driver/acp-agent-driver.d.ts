/**
 * Standalone ACP Agent Driver for `@xiaoxia/dsh-agy-acp`.
 *
 * Completely decouples Antigravity ACP from DSH's `ctx.llm` provider registry and
 * `ReactLoopAgent`: DSH sessions pass through `SessionController.prompt` / `cancel`
 * untouched, while AGY sessions run directly against `agy acp` and persist native
 * DSH `SessionEvent`s.
 *
 * @module host/driver/acp-agent-driver
 */
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
import type { SessionPromptRequest, SessionPromptValue, SessionUpdateQueueRequest, SessionUpdateQueueValue } from '@deepseek-ai/dsh-api-session-controller';
import { type RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol';
import type { AcpAgentLink } from '../acp/agent-link.js';
import type { FamilyDefaultTracker } from '../gate/family-defaults.js';
import { type ConversationDeps } from './driver-conversations.js';
import type { BrainReaderDep } from '../journal/recorder-types.js';
import { type AcpSteeringMode, type AcpSteeringProbe } from './prompt-queue.js';
export interface AcpAgentDriverDeps extends ConversationDeps {
    /** The live Swarm reader, or a getter resolved once per turn inside executeTurn. */
    readonly brainReader?: BrainReaderDep | undefined;
    readonly defaultsTracker?: FamilyDefaultTracker;
    readonly assertCanRun?: (agent: Agent) => void | Promise<void>;
    readonly quietMs?: {
        readonly withText?: number;
        readonly withoutText?: number;
    };
    readonly compaction?: DriverCompactionHooks;
    readonly steeringProbe?: AcpSteeringProbe;
}
/** Sidecar for native DSH compaction; a prompt never executes a summary through the turn recorder. */
export interface DriverCompactionHooks {
    noteTurnStarted(agent: Agent, binding: {
        readonly link: AcpAgentLink;
        readonly acpSessionId: string;
    }): void;
    observeOccupancy(sessionId: string, usage: {
        used: number;
        size: number;
    }): void;
    noteTurnSettled(agent: Agent, options?: {
        readonly deferStart?: boolean;
    }): void | Promise<void>;
    forget?(sessionId: string): void;
}
export declare class AcpAgentDriver {
    private readonly deps;
    private readonly activeTurns;
    private readonly conversations;
    private readonly streamRevisions;
    /** Live attempt counter, monotone within one attached Agent lifecycle and reset with the revisions. */
    private readonly streamAttempts;
    private readonly activity;
    private readonly parkedPrompts;
    private readonly promptQueue;
    private disposed;
    constructor(deps: AcpAgentDriverDeps);
    private nextStreamRevision;
    private nextStreamAttempt;
    isAgySession(agent: Agent | undefined): boolean;
    isActive(agent: Agent): boolean;
    compactionBinding(agent: Agent): import("./driver-conversations.js").ActiveBinding | undefined;
    retireCompactionBinding(agent: Agent, acpSessionId: string): Promise<void>;
    canSteer(agent: Agent): AcpSteeringMode;
    private isBusyForImmediateTurn;
    updateQueue(agent: Agent, request: SessionUpdateQueueRequest): SessionUpdateQueueValue;
    private afterActivity;
    private drainNextQueued;
    private checkCompaction;
    watchAgent(agent: Agent): void;
    releaseSession(agent: Agent): void;
    cancelSession(id: string): boolean;
    private busy;
    admitPrompt(agent: Agent, request: SessionPromptRequest, signal: AbortSignal, invocation?: RemoteInvocation): Promise<SessionPromptValue>;
    admitMessage(agent: Agent, message: UserMessage, signal: AbortSignal): Promise<SessionPromptValue>;
    private admit;
    private launchTurn;
    /** Execute one admitted turn over ACP, never through the DSH model loop. */
    private executeTurn;
    dispose(): Promise<void>;
}
