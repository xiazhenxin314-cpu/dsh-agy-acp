import type { AgySubagentItem } from '../../shared/workbench-contracts.js';
import type { BrainConversationContext } from './brain-path.js';
/** Roster cache key: the members.json stat string of the previous fingerprint. */
export interface RosterMemo {
    key: string;
    ids: readonly string[];
}
export declare function createRosterMemo(): RosterMemo;
export declare function computeSwarmFingerprint(input: {
    readonly dir: string | null;
    readonly acpSessionId: string | null;
    readonly versionTag: string;
    readonly rosterMemo: RosterMemo;
    readonly liveSubagents: readonly AgySubagentItem[];
    readonly openConversation: (convId: string) => Promise<BrainConversationContext | null>;
    readonly readRosterIds: (coordinator: BrainConversationContext) => Promise<readonly string[]>;
}): Promise<string>;
