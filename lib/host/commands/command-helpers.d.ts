/** Session mode authority, skill mapping, and owning-link/mode-ACK helpers for AcpCommandBridge. */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
import type { Session } from '@deepseek-ai/dsh-session';
import { DSH_COMMAND_GROUP_NAMES, type AcpSessionMode } from '../../shared/constants.js';
import type { AgyAvailableCommand } from '../../shared/contracts.js';
import { type AcpAgentLink } from '../acp/agent-link.js';
import type { AgyProcessPool } from '../acp/process-pool.js';
import type { AcpSessionStore } from '../acp/session-store.js';
import type { AgyAcpPluginConfig } from '../config.js';
import { type EngineState } from '../gate/engine-state.js';
export { DSH_COMMAND_GROUP_NAMES };
/** Session events that publish an engine family hint; the durable store stays authoritative. */
export declare const ENGINE_HINT_TYPES: ReadonlySet<string>;
export declare function setSessionDesiredAcpMode(dshSessionId: string, mode: AcpSessionMode): void;
export declare function clearSessionDesiredAcpMode(dshSessionId: string): void;
export declare function getSessionDesiredAcpMode(dshSessionId: string | undefined, agent: Agent | undefined, config?: Partial<AgyAcpPluginConfig>): AcpSessionMode;
export declare function clearSessionCommandState(dshSessionId: string): void;
export interface CommandInvocationLike {
    readonly commandId: unknown;
    readonly agent: Agent;
    readonly rawInput: string;
    readonly attachments: readonly unknown[];
    readonly signal: AbortSignal;
}
export interface CommandDefinitionLike {
    readonly definitionId?: unknown;
    readonly name: string;
    readonly description: string;
    readonly input?: {
        readonly hint: string;
        readonly attachments?: boolean;
    };
    readonly recordInput?: boolean;
    readonly handler: (invocation: CommandInvocationLike) => {
        kind: 'success' | 'error';
        text?: string;
    } | Promise<{
        kind: 'success' | 'error';
        text?: string;
    }>;
}
export interface CommandRuntimeLike {
    register(definition: CommandDefinitionLike): () => void;
}
export interface SkillListEntry {
    readonly path?: string;
    readonly name: string;
    readonly description: string;
    readonly whenToUse?: string;
    readonly modelInvocable: boolean;
}
export interface SessionSkillCatalogLike {
    list(request: {
        readonly sessionId: string;
    }, signal: AbortSignal): Promise<{
        readonly skills: readonly SkillListEntry[];
    }>;
}
export declare function appendPlanModeEvent(agent: Agent, active: boolean): void;
/**
 * Engine family of a live session. AcpSessionStore.stateOf is the single
 * authoritative source: model selection, the UI projection, and process-global
 * caches are never consulted, so a stale preference cannot re-admit AGY commands.
 */
export declare function readSessionEngine(sessionStore: AcpSessionStore, session: Session): EngineState | undefined;
/** Durable (cold, not-yet-live) engine row; undefined when the store cannot answer. */
export declare function readDurableEngine(sessionStore: AcpSessionStore, dshSessionId: string): EngineState | undefined;
export declare function isAgentOnAgy(agent: Agent, sessionStore: AcpSessionStore): boolean;
/** Commands/skills for one session: the owning link's live list, else the pre-link preview. */
export declare function resolveSessionCommands(pool: AgyProcessPool, sessionStore: AcpSessionStore, dshSessionId: string): readonly AgyAvailableCommand[];
export declare function filterAgySkillCommands(commands: readonly AgyAvailableCommand[]): AgyAvailableCommand[];
/**
 * Mapping plus the owning pool link only: the process-global last-active link and
 * implicit link creation are deliberately unused, so a command can never mutate
 * another session's engine. A link whose identity is not the one the durable record
 * names does not own this ACP session, so it is treated exactly like no live link.
 */
export declare function resolveActiveLinkAndSession(pool: AgyProcessPool, sessionStore: AcpSessionStore, dshSessionId: string): Promise<{
    link: AcpAgentLink | undefined;
    acpSessionId: string | undefined;
}>;
export declare function mapAgyCommandsToSkillEntries(commands: readonly AgyAvailableCommand[]): SkillListEntry[];
export type ModeApplyStatus = 'confirmed' | 'deferred' | 'rejected' | 'family-changed';
export interface ModeApplyOutcome {
    readonly status: ModeApplyStatus;
    readonly acpSessionId?: string;
    readonly error?: string;
}
export interface ModeApplyInput {
    readonly pool: AgyProcessPool;
    readonly sessionStore: AcpSessionStore;
    readonly agent: Agent;
    readonly mode: AcpSessionMode;
    /** Explicit Turbo request; Turbo only survives an acknowledged accept-edits mode. */
    readonly turbo?: boolean;
    readonly signal?: AbortSignal;
    readonly log?: (message: string) => void;
}
/**
 * Applies one mode to the session's own ACP link and reports what really happened.
 * Turbo is granted only after an acknowledged accept-edits mode, and is cleared
 * immediately on a downgrade, a rejected mode, or an engine-family change.
 */
export declare function applyAcpSessionMode(input: ModeApplyInput): Promise<ModeApplyOutcome>;
export interface AcpCommandBridgeDeps {
    readonly ctx: Context;
    readonly config: AgyAcpPluginConfig;
    readonly pool: AgyProcessPool;
    readonly sessionStore: AcpSessionStore;
    readonly observedAgySessions: ReadonlySet<string>;
    /**
     * Admits a composed user message on behalf of a slash command. The bridge must
     * never call agent.followup/agent.steer on AGY, so delivery is owned by the host.
     */
    readonly admitAcpMessage: (agent: Agent, message: UserMessage, signal: AbortSignal) => Promise<{
        readonly accepted: true;
    }>;
}
/**
 * The bridge mounts per-agent `/plan`, `/goal`, `/permission` shadows, applies
 * `permission/preset` / `sandbox/mode` / `approval/policy` through the acknowledged
 * mode path, and delegates the skill-catalog isolation to `skill-catalog.ts`.
 */
