/**
 * Host-owned engine transition boundary: the durable row is authoritative and the
 * session log only carries a view/fork hint. Every transition runs inside one
 * store lane, so a running turn, a competing change, and the durable write cannot
 * interleave, and a live ACP peer is only rewritten before anything is committed.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { AgyProcessPool } from '../acp/process-pool.js';
import { type AcpSessionStore } from '../acp/session-store.js';
import { type EngineChange, type EngineState } from './engine-state.js';
import type { FamilyDefaultTracker } from './family-defaults.js';
/**
 * Whether the running engine already carries the choice (`'live'`) or only the
 * durable desired row was stored for the next turn (`'deferred'`). A live ACP
 * outcome requires an acknowledgement from the same link identity.
 */
export type EngineApplyOutcome = 'live' | 'deferred';
export interface EngineChangeResult {
    readonly status: 200 | 400 | 404 | 409 | 503;
    readonly error?: string;
    readonly applied?: EngineApplyOutcome;
}
/** Host dependencies a transition needs beyond the durable store and session controller. */
export interface EngineControlPorts {
    readonly pool: AgyProcessPool;
    readonly defaults: FamilyDefaultTracker;
    /** True while a turn the engine switch must not race is running for this session. */
    readonly isActive: (agent: Agent) => boolean;
}
export declare function sessionExists(ctx: Context, id: string): Promise<boolean>;
export declare function announceEngineState(ctx: Context, agent: Agent, state: EngineState): void;
export declare function stateWithTurn(ctx: Context, store: AcpSessionStore, agent: Agent): EngineState;
/**
 * Change one session's engine. The store lane is the explicit lock: a competing
 * change is refused rather than queued, and the running-turn check inside the
 * lane keeps a native or ACP turn from racing the durable write.
 */
export declare function changeEngine(ctx: Context, store: AcpSessionStore, id: string, input: EngineChange, strict: boolean, ports: EngineControlPorts): Promise<EngineChangeResult>;
