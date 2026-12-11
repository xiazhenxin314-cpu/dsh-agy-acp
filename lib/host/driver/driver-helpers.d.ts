/** Compaction context, ACP session open/reuse, model/mode sync, and sync-watermark helpers. */
import type { ContentBlock as AcpContentBlock, McpServer } from '@agentclientprotocol/sdk';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ContentBlock as DshContentBlock, UserMessage } from '@deepseek-ai/dsh-llm';
import type { AcpAgentLink } from '../acp/agent-link.js';
import type { AcpSessionRecord, AcpSessionStore } from '../acp/session-store.js';
import type { AgyAcpPluginConfig } from '../config.js';
import type { EngineState } from '../gate/engine-state.js';
import type { FamilyDefaultTracker } from '../gate/family-defaults.js';
import type { McpBridge } from '../mcp/mcp-bridge.js';
import type { AgyBrainReader } from '../workbench/brain-reader.js';
export interface PreparedUserPrompt {
    readonly userMessageContent: DshContentBlock[];
    readonly latestAcpBlocks: AcpContentBlock[];
    readonly contextMessages?: readonly UserMessage[];
}
/**
 * The directory an ACP turn must be opened in.
 *
 * Live value first: `workingDirectory.get(session)` is the committed directory
 * after every Host move, while the Session header only records the directory the
 * Session was created with. The header `cwd` is therefore the single fallback —
 * a Session with no recorded directory cannot be opened over ACP, which requires
 * an absolute `cwd`, so that case throws instead of guessing.
 * @param ctx - host or agent context; the service is optional in minimal profiles.
 * @param agent - agent whose Session is about to run an ACP turn.
 * @returns the directory to pass to `session/new` and `session/load`.
 */
export declare function resolveLiveCwd(ctx: Context, agent: Agent): string;
export declare function buildDriverPromptBlocks(agent: Agent, prepared: PreparedUserPrompt, isFreshAcpSession: boolean, prevSyncedCount: number, forwardWorkspaceInstructions: boolean): {
    blocks: AcpContentBlock[];
    nextSyncedCount: number;
};
export declare function resolveTargetModelAndEffort(runtime: EngineState, defaultsTracker?: FamilyDefaultTracker): {
    modelId?: string;
    reasoningEffort?: string;
};
export interface AppliedAcpSessionOptions {
    readonly modelId?: string;
    readonly reasoningEffort?: string;
}
export declare function syncAcpSessionOptions(ctx: Context, link: AcpAgentLink, acpSessionId: string, dshSessionId: string, agent: Agent, config: AgyAcpPluginConfig, target: {
    readonly modelId?: string;
    readonly reasoningEffort?: string;
}, signal?: AbortSignal, applied?: AppliedAcpSessionOptions): Promise<AppliedAcpSessionOptions>;
/** In-memory live ACP session already opened on the current link. */
export interface LiveAcpSessionEntry {
    readonly acpSessionId: string;
    readonly linkIdentity: string;
    readonly cwd: string;
    readonly replaceGen: number;
    readonly modelId?: string;
    readonly reasoningEffort?: string;
}
/** One ACP session selected for a turn. */
export interface AcpSessionOpenResult {
    readonly acpSessionId: string;
    /** True when a new ACP session was created, so the caller must seed full context. */
    readonly isFreshAcpSession: boolean;
    /** True when the session was already live on this link (no session/load or MCP re-registration). */
    readonly reusedLive?: boolean;
}
export declare function openOrReuseAcpSession(opts: {
    link: AcpAgentLink;
    sessionId: string;
    cwd: string;
    currentReplaceGen: number;
    saved: ReturnType<AcpSessionStore['get']>;
    liveSession?: LiveAcpSessionEntry;
    /** Native ACP uses a persistent HOME shared across its own process restarts. */
    allowNativeDiskLoad?: boolean;
    systemPromptAppend: string | undefined;
    prepareMcp: () => Promise<{
        mcpServers?: McpServer[];
        tenantKey?: string;
    }>;
    commitTenant: (tenantKey: string | undefined) => void;
    mcpBridge: McpBridge;
    signal: AbortSignal;
    /** Host context, only used to warn about a failed reload. */
    ctx?: Context;
}): Promise<AcpSessionOpenResult>;
/** The durable facts a turn already decided when it committed its sync watermark. */
export interface AcpSyncWatermarkCommit {
    readonly acpSessionId: string;
    readonly cwd: string;
    readonly lastSurfaceReplaceGeneration: number;
    readonly linkIdentity?: string;
    readonly modelId?: string;
    readonly reasoningEffort?: string;
}
/**
 * The watermark a turn that did not settle may leave behind.
 *
 * A fresh ACP session received none of this turn's context, so its next turn
 * must resend everything (0); a reused session still holds exactly what its
 * last settled turn committed, so its watermark is unchanged.
 * @param saved - the record read before the turn opened its session.
 * @param isFreshAcpSession - whether this turn created the ACP session.
 * @returns the count to persist.
 */
export declare function unsettledWatermark(saved: AcpSessionRecord | undefined, isFreshAcpSession: boolean): number;
/**
 * Commit the number of messages this ACP session has actually received.
 *
 * Prompt building only *reports* `nextSyncedCount`; persisting it before the
 * prompt settles would tell the next turn those messages are already in AGY
 * history when they never arrived, so the caller must call this after
 * settlement (accepted prompt, no retry pending).
 * The write runs inside the session's store lane, so a concurrent mapping-cache
 * update cannot drop this watermark between its own read and write.
 * @param sessionStore - store holding the DSH -> ACP mapping.
 * @param sessionId - DSH session id (mapping key).
 * @param previous - record read before the turn; its model/effort/link facts are kept when the commit omits them.
 * @param nextSyncedCount - messages the ACP session now holds (from prompt building).
 * @param commit - the ACP session identity and selection this turn used.
 * @returns the record written, so a caller can keep its in-memory copy in step.
 * @throws RangeError when the watermark is not a non-negative integer.
 */
export declare function commitSyncWatermark(sessionStore: Pick<AcpSessionStore, 'set' | 'serialize'>, sessionId: string, previous: AcpSessionRecord | undefined, nextSyncedCount: number, commit: AcpSyncWatermarkCommit): Promise<AcpSessionRecord>;
/**
 * Resolve one `brainReader` dependency to the reader valid right now: a getter is
 * invoked (once per turn by the driver), an attached reader passes through as-is,
 * and absent stays absent.
 */
export declare function resolveBrainReader(dep: AgyBrainReader | (() => AgyBrainReader | undefined) | undefined): AgyBrainReader | undefined;
