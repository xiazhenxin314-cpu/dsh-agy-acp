/**
 * Workbench wire contracts and structural views shared by the host brain
 * reader, the `/api/agy-acp/workbench*` routes, and the client workbench.
 *
 * Moved verbatim out of `shared/contracts.ts`.
 *
 * @module shared/workbench-contracts
 */
export interface AgyArtifactRef {
    readonly id: string;
    readonly name: string;
    readonly mimeType: string;
    readonly path?: string;
    readonly uri?: string;
}
export interface AgySubagentItem {
    readonly id: string;
    readonly kind: 'subagent' | 'swarm-worker';
    readonly agentName: string;
    readonly title: string;
    readonly status: 'pending' | 'in_progress' | 'completed' | 'failed';
    readonly conversationId?: string | null;
    readonly startedAt?: number | null;
    readonly completedAt?: number | null;
    readonly stepCount?: number;
    readonly lastActivity?: string | null;
    readonly error?: string | null;
    readonly artifacts?: readonly AgyArtifactRef[];
}
export interface AgySwarmMemberSnapshot {
    readonly name: string;
    readonly conversationId: string | null;
    readonly model: string | null;
    readonly role: string | null;
    readonly state: 'working' | 'waiting' | 'stopped' | 'killed' | 'unknown';
    readonly wakeMode?: string | null;
    readonly waitSince?: number | null;
    readonly lastReadSeq?: number | null;
    readonly stepCount?: number;
    readonly lastActivity?: string | null;
    readonly error?: string | null;
    readonly updatedAt?: number | null;
}
export interface AgySwarmBoardMessage {
    readonly seq: number;
    readonly agent: string;
    readonly text: string;
    readonly time: string | number;
    readonly mentions?: readonly string[];
}
export interface AgySwarmPlanTask {
    readonly id: string;
    readonly title: string;
    readonly status: string;
    readonly owner?: string | null;
    readonly dependsOn?: readonly string[];
}
export interface AgySwarmPlanSnapshot {
    readonly goal: string | null;
    readonly tasks: readonly AgySwarmPlanTask[];
    readonly threads?: readonly {
        readonly id: string;
        readonly title: string;
        readonly participants?: readonly string[];
    }[];
    readonly updatedAt?: number | null;
}
export interface AgyTranscriptEntry {
    readonly index: number;
    readonly type: 'user' | 'planner' | 'tool_call' | 'tool_result' | 'thought' | 'error' | 'system';
    readonly timestamp?: string | number | null;
    readonly text?: string | null;
    readonly thinking?: string | null;
    readonly toolName?: string | null;
    readonly toolCallId?: string | null;
    readonly status?: string | null;
    readonly args?: unknown;
    readonly result?: unknown;
    readonly artifacts?: readonly AgyArtifactRef[];
}
export interface AgyWorkbenchSnapshot {
    readonly sessionId: string;
    readonly acpSessionId: string | null;
    readonly coordinatorConversationId: string | null;
    readonly mode: 'idle' | 'subagents' | 'swarm' | 'mixed';
    readonly swarmTitle: string | null;
    readonly plan: AgySwarmPlanSnapshot | null;
    readonly members: readonly AgySwarmMemberSnapshot[];
    readonly board: readonly AgySwarmBoardMessage[];
    readonly subagents: readonly AgySubagentItem[];
    /** Roster members beyond the per-snapshot cap; absent when none were dropped. */
    readonly omittedMembers?: number;
    /** True when the member transcript pass stopped at its byte/time budget. */
    readonly degraded?: boolean;
    readonly updatedAt: number;
}
/** Structural view of the ACP session store the brain reader resolves conversations from. */
export interface SessionLookupLike {
    get(dshSessionId: string): {
        readonly acpSessionId?: string;
    } | undefined;
}
/** Structural view of one ACP tool state the workbench records. */
export interface SwarmToolStateLike {
    readonly acpToolCallId: string;
    readonly kind: string;
    readonly title: string;
    readonly name?: string;
    readonly status: 'pending' | 'in_progress' | 'completed' | 'failed';
    readonly rawInput?: unknown;
    readonly rawOutput?: unknown;
}
/** Structural view of the presentation meta a recorded tool call carries. */
export interface SwarmToolMetaLike {
    readonly toolName?: string;
    readonly outputText?: string;
    readonly images?: readonly {
        readonly savedPath?: string;
        readonly uri?: string;
        readonly name?: string;
        readonly mimeType: string;
    }[];
    readonly resources?: readonly {
        readonly uri: string;
        readonly name?: string;
        readonly title?: string;
        readonly mimeType?: string;
    }[];
}
