/** Usage parsing and content-block helpers shared by the ACP driver recorder. */
import type { ContentBlock, PromptResponse, ToolCallUpdate } from '@agentclientprotocol/sdk';
import { type MergedAcpToolState } from './tool-mapper.js';
/**
 * The exact prompt accounting one ACP `PromptResponse` reported.
 *
 * `inputTokens`/`outputTokens`/`totalTokens` are authoritative and present together.
 * A cache or reasoning bucket is present only when the peer reported a valid count:
 * an absent bucket is unknown, never a claimed zero.
 */
export interface AcpParsedTurnUsage {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly totalTokens: number;
    readonly cachedReadTokens?: number;
    readonly cachedWriteTokens?: number;
    readonly thoughtTokens?: number;
}
/**
 * Fold one ACP prompt response into exact turn accounting, or `undefined`.
 *
 * ACP reports the authoritative per-turn counters on the prompt response, so a
 * missing or contradictory payload must stay unknown instead of becoming zeros:
 * input and output are required, a reported total must cover the reported prompt
 * and output, and an absent total is derived only when both cache buckets are
 * authoritative. A malformed optional bucket is left unknown; a reasoning count
 * that exceeds its own output cannot be an output subset and is left unknown too.
 * @param response - resolved ACP prompt response, whose usage is an AGY extension.
 * @returns exact usage with only the buckets the peer actually reported.
 */
export declare function parsePromptResponseUsage(response: PromptResponse): AcpParsedTurnUsage | undefined;
export declare function parseUsageUpdate(update: unknown): {
    used: number;
    size: number;
} | undefined;
export declare function isSubagentOrSwarmTool(state: MergedAcpToolState): boolean;
export declare function extractContentText(content: ContentBlock): string;
export declare function createFallbackToolState(upd: ToolCallUpdate): MergedAcpToolState;
