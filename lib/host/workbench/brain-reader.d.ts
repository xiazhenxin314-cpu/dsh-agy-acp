import type { AgySubagentItem, AgyTranscriptEntry, AgyWorkbenchSnapshot, SessionLookupLike, SwarmToolMetaLike, SwarmToolStateLike } from '../../shared/workbench-contracts.js';
import { isValidConvId } from './brain-parsers.js';
export { isValidConvId };
export declare class AgyBrainReader {
    private readonly sessionStore?;
    private readonly roots;
    private readonly liveSubagents;
    private readonly cache;
    invalidateCache(dshSessionId?: string): void;
    private computeSwarmFingerprint;
    private onSubagentUpdate?;
    setSubagentUpdateListener(fn: ((input: {
        readonly parentSessionId: string;
        readonly item: AgySubagentItem;
        readonly promptText?: string;
    }) => void) | undefined): void;
    constructor(sessionStore?: SessionLookupLike | undefined, brainRoots?: readonly string[]);
    /**
     * Route authorization seam: a DSH session owns the conversation mapped by its
     * injected AcpSessionStore record, conversations produced by that session's own
     * live tool updates, or members of its coordinator's canonical swarm roster.
     * Disk observation alone never grants ownership.
     */
    ownsConversation(sessionId: string, convId: string): Promise<boolean>;
    private childConversationIds;
    private rosterConversationIds;
    clearSession(dshSessionId: string): void;
    recordToolUpdate(input: {
        readonly dshSessionId: string;
        readonly acpSessionId: string;
        readonly state: SwarmToolStateLike;
        readonly meta: SwarmToolMetaLike;
    }): void;
    private buildArtifactRefs;
    private resolveBrainArtifactFromAbsPath;
    /**
     * Canonical, link-free conversation context. Every parser (members, plan, board,
     * transcript, artifacts) for one conversation open shares the value returned here.
     */
    private conversationContext;
    private sessionRootConversationId;
    private scanConversationArtifacts;
    getWorkbenchSnapshot(dshSessionId: string): Promise<AgyWorkbenchSnapshot>;
    getTranscript(convId: string, maxEntries?: number): Promise<AgyTranscriptEntry[]>;
    readArtifactFile(convId: string, relFile: string): Promise<{
        readonly buffer: Buffer;
        readonly mimeType: string;
        readonly filename: string;
    } | 'forbidden' | null>;
}
