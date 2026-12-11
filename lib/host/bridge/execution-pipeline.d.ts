import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import type { McpBridgeCallResult, McpBridgeContent } from '../mcp/mcp-bridge.js';
export declare function renderBlocksToMcpContent(ctx: Context, blocks: readonly ContentBlock[], signal?: AbortSignal): Promise<McpBridgeContent[]>;
export declare function executeBridgedToolCall(input: {
    readonly ctx: Context;
    readonly agent: Agent;
    readonly name: string;
    readonly args: unknown;
    readonly signal: AbortSignal;
    readonly isAllowed: boolean;
}): Promise<McpBridgeCallResult>;
