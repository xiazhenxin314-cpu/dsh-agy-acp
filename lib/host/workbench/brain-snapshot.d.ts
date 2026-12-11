/**
 * One workbench snapshot's swarm reads: members.json, plan.json, and board.jsonl
 * through checked conversation contexts. The plan and the board draw on the board
 * pool, the members on the member pool whose clock is armed when their pass
 * begins, and a member whose transcript was never read reports an unknown state
 * instead of a state guessed from its wake mode.
 *
 * @module host/workbench/brain-snapshot
 */
import type { AgySwarmBoardMessage, AgySwarmMemberSnapshot, AgySwarmPlanSnapshot } from '../../shared/workbench-contracts.js';
import type { BrainConversationContext } from './brain-path.js';
import { type TranscriptReadBudget } from './brain-parsers.js';
/** What one snapshot's swarm reads produced, plus whether the budget cut it short. */
export interface SwarmSnapshotReads {
    readonly swarmTitle: string | null;
    readonly plan: AgySwarmPlanSnapshot | null;
    readonly members: readonly AgySwarmMemberSnapshot[];
    readonly board: readonly AgySwarmBoardMessage[];
    readonly omittedMembers: number;
    readonly degraded: boolean;
}
/** Read every swarm file of one snapshot through the shared budget. */
export declare function readSwarmSnapshot(coordinator: BrainConversationContext | null, budget: TranscriptReadBudget, contextFor: (convId: string) => Promise<BrainConversationContext | null>): Promise<SwarmSnapshotReads>;
