/** Owns the ACP connection, session binding, sync watermark and MCP tenant for each DSH session. */
import type { PromptResponse } from '@agentclientprotocol/sdk';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { AcpAgentLink } from '../acp/agent-link.js';
import { type LiveAcpSessionEntry } from './driver-helpers.js';
import type { Context } from '@deepseek-ai/cordis';
import type { AgyProcessPool } from '../acp/process-pool.js';
import type { AcpSessionStore } from '../acp/session-store.js';
import type { AgyAcpPluginConfig } from '../config.js';
import type { McpBridge } from '../mcp/mcp-bridge.js';
export interface ConversationDeps {
    readonly ctx: Context;
    readonly pool: AgyProcessPool;
    readonly sessionStore: AcpSessionStore;
    readonly mcpBridge: McpBridge;
    readonly config: AgyAcpPluginConfig;
}
export interface ActiveBinding extends LiveAcpSessionEntry {
    readonly link: AcpAgentLink;
    readonly native: boolean;
}
export declare class DriverConversations {
    private readonly deps;
    private readonly live;
    private readonly tenants;
    private readonly untrusted;
    private readonly unsubscribeBridge;
    private readonly unsubscribeSubagents;
    constructor(deps: ConversationDeps);
    current(agent: Agent): ActiveBinding | undefined;
    invalidate(sessionId: string): void;
    isRetiring(sessionId: string): boolean;
    /** A local request cancellation proves nothing about the ACP peer. Retire its mapping before reuse. */
    retire(sessionId: string, acpSessionId: string): Promise<void>;
    clearRetired(sessionId: string): Promise<void>;
    release(sessionId: string): void;
    dispose(): void;
    open(agent: Agent, cwd: string, selection: {
        modelId?: string;
        reasoningEffort?: string;
    }, systemPromptAppend: string | undefined, signal: AbortSignal): Promise<{
        link: AcpAgentLink;
        acpSessionId: string;
        native: boolean;
        isFresh: boolean;
        syncedCount: number;
        settle: (response: PromptResponse, aborted: boolean, nextSyncedCount: number) => Promise<void>;
    }>;
    private ensureLink;
    private prepareMcp;
}
