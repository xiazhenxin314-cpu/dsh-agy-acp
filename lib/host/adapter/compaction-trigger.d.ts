/**
 * Turn-end context-pressure trigger for AGY's own compaction (decision point 19).
 *
 * DSH's automatic compaction only runs at native step boundaries
 * (`compaction-basic/src/index.ts:191-227`), and an AGY session has no native loop, so
 * the plugin compares the occupancy AGY pushes on the wire (`usage_update {used,size}`,
 * W-3) with {@link AGY_COMPACTION_OCCUPANCY_RATIO} after every turn that ACTUALLY
 * settled, and calls the very same `ctx.compaction.compactNow` entry DSH's `/compact`
 * command uses. AGY is then made to compact before its own autonomous point (observed
 * around 45-51万 tokens), so the DSH checkpoint always exists first (W-19).
 *
 * Mid-turn catch-up: when AGY compacted by itself during the turn, the newest
 * compaction-step index advanced past the turn-start baseline and one compaction is
 * requested at settlement regardless of occupancy.
 *
 * @module host/adapter/compaction-trigger
 */
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { MidTurnCompactionCandidate } from './acp-compaction.js';
/** Share of AGY's context window that triggers DSH compaction at turn end. */
export declare const AGY_COMPACTION_OCCUPANCY_RATIO = 0.38;
/** AGY's reported context occupancy for one session. */
export interface AgyOccupancy {
    readonly used: number;
    readonly size: number;
}
export interface AgyCompactionTriggerLogger {
    warn(message: string): void;
    debug?(message: string): void;
}
/**
 * The driver's live binding for one AGY turn. Mirrors the locked
 * `compactionBinding(agent)` shape without importing the driver module.
 */
export interface AgyCompactionBinding {
    readonly acpSessionId: string;
    /** Live link; a bridged (isolated-HOME) link carries its own data root. */
    readonly link: {
        readonly conversationDataRoot?: string;
    };
}
export interface AgyCompactionTriggerDeps {
    /** True only for sessions whose durable engine is AGY. */
    readonly isAgySession: (dshSessionId: string) => boolean;
    /**
     * Newest AGY compaction-step index; `undefined` when unreadable or absent.
     * The binding, when present, names the exact conversation and data root, so a
     * bridged session is read from its own isolated HOME.
     */
    readonly readCompactionStepIndex: (agent: Agent, binding: AgyCompactionBinding | undefined) => number | undefined;
    /** The single manual compaction entry DSH's own `/compact` command uses. */
    readonly compactNow: (agent: Agent, signal: AbortSignal) => Promise<unknown>;
    /** Register or clear a one-shot mid-turn adoption candidate around `compactNow`. */
    readonly setMidTurnCandidate?: (dshSessionId: string, candidate: MidTurnCompactionCandidate | undefined) => void;
    readonly logger?: AgyCompactionTriggerLogger;
}
export interface AgyCompactionTrigger {
    /** Forward one AGY `usage_update` occupancy measurement. */
    observeOccupancy(dshSessionId: string, occupancy: AgyOccupancy): void;
    /** Snapshot the compaction-step baseline before an ACP prompt is dispatched. */
    noteTurnStarted(agent: Agent, binding?: AgyCompactionBinding): void;
    /** Decide and (fire-and-forget) compact after the turn actually settled. */
    noteTurnSettled(agent: Agent, options?: {
        readonly deferStart?: boolean;
    }): void;
    /** Drop one session's state (the driver's cleanup hook). */
    forget(dshSessionId: string): void;
    dispose(): void;
}
/** One turn-end decision; exported so the policy is testable without timers. */
export interface AgyCompactionDecisionInput {
    readonly occupancy: AgyOccupancy | undefined;
    /** Compaction-step index observed at turn start; `undefined` = none/unreadable. */
    readonly baselineStepIndex: number | undefined;
    /** Compaction-step index observed after settlement. */
    readonly currentStepIndex: number | undefined;
    /** False when no turn-start baseline was observed for this settlement. */
    readonly turnStarted: boolean;
}
/** Why one settlement does (or does not) request compaction. */
export type AgyCompactionDecision = {
    readonly compact: true;
    readonly reason: 'pressure' | 'mid-turn';
} | {
    readonly compact: false;
    readonly reason: 'none';
};
/** True when this settlement must compact: pressure at/above the ratio, or a mid-turn AGY compaction. */
export declare function shouldTriggerAgyCompaction(input: AgyCompactionDecisionInput): AgyCompactionDecision;
/**
 * Create the per-session turn-end trigger. Every compaction goes through one
 * `compactNow` entry, so DSH's idle maintenance lock and the durable
 * `compaction/start` marker stay the only ways in, and a concurrent `/compact`
 * or a freshly admitted prompt makes this call fail as `busy` instead of racing.
 */
export declare function createAgyCompactionTrigger(deps: AgyCompactionTriggerDeps): AgyCompactionTrigger;
