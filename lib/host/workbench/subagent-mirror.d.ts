/**
 * Projects Antigravity `invoke_subagent` / Swarm runs into lightweight,
 * read-only DSH child Sessions (`origin: 'subagent'`, `mode: 'one-shot'`)
 * without ever spawning a `ReactLoopAgent` or touching `ctx.llm`.
 *
 * Both DSH's native right sidebar and `DSH-better-sidebar` consume these
 * standard durable records (`subagent/catalog` v1 on parent, `subagent/descriptor`
 * v3 + `turn/start`..`step/start`..`assistant/message`..`step/end`..`turn/end`
 * on child) with zero custom sidebar coupling.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { AgySubagentItem, AgyTranscriptEntry } from '../../shared/workbench-contracts.js';
import { AGY_MIRROR_PREFIX, deriveMirrorChildId, isAgyMirrorChildId } from './subagent-mirror-helpers.js';
export { AGY_MIRROR_PREFIX, deriveMirrorChildId, isAgyMirrorChildId };
export interface MirrorSubagentInput {
    readonly parentSessionId: string;
    readonly item: AgySubagentItem;
    readonly promptText?: string | undefined;
    readonly transcript?: readonly AgyTranscriptEntry[] | undefined;
    readonly loadTranscript?: (() => Promise<readonly AgyTranscriptEntry[] | undefined>) | undefined;
}
export declare class SubagentMirrorManager {
    private readonly ctx;
    private readonly mirrors;
    private readonly keyToChildId;
    private readonly parentChildren;
    private readonly releasedParents;
    private readonly cataloged;
    private readonly inflight;
    private disposed;
    constructor(ctx: Context);
    isMirrorChild(sessionId: string): boolean;
    /**
     * Synchronize one AGY subagent / Swarm member into a read-only DSH child
     * Session. Serialized per childId so `loadTranscript()` and event appends
     * never race out of order.
     */
    syncSubagent(input: MirrorSubagentInput): Promise<void>;
    releaseParent(parentSessionId: string): Promise<void>;
    dispose(): Promise<void>;
    private isTornDown;
    private getParentAgent;
    private resolveChildId;
    private ensureMirror;
    private applySync;
    private appendAssistantStep;
    private appendTranscriptEntry;
    private finalizeMirror;
}
