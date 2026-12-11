import type { ToolCall, ToolCallContent, ToolCallUpdate, ToolKind } from '@agentclientprotocol/sdk';
import type { AcpProxyToolName } from '../../shared/constants.js';
import type { AcpToolPresentationMeta } from '../../shared/contracts.js';
export interface AcpExtractedImage {
    readonly data?: string;
    readonly mimeType: string;
    readonly savedPath?: string;
    readonly uri?: string;
    readonly name?: string;
}
export interface AcpExtractedResource {
    readonly uri: string;
    readonly name?: string;
    readonly title?: string;
    readonly mimeType?: string;
    readonly path?: string;
    readonly text?: string;
}
export interface ExtendedAcpToolMeta extends AcpToolPresentationMeta {
    readonly toolName?: string;
    readonly images?: readonly AcpExtractedImage[];
    readonly resources?: readonly AcpExtractedResource[];
}
export declare function mapAcpKindToProxyTool(kind: ToolKind | string | undefined | null): AcpProxyToolName;
export interface MergedAcpToolState {
    readonly acpToolCallId: string;
    kind: ToolKind | string;
    title: string;
    name?: string;
    status: 'pending' | 'in_progress' | 'completed' | 'failed';
    content: ToolCallContent[];
    locations: {
        path: string;
        line?: number;
    }[];
    rawInput?: unknown;
    rawOutput?: unknown;
}
/** Seeds a tool state from the first ACP `tool_call`; `null` payloads count as absent. */
export declare function createToolState(tc: ToolCall): MergedAcpToolState;
/**
 * Merges one ACP tool-call update into its accumulated state.
 *
 * Null policy: an explicit `null` (and `undefined`) means "this update does not
 * supply the field" for every field, including `rawInput`/`rawOutput`. Null never
 * erases a prior value — later argument builders and approval views need the
 * command/cwd an earlier update supplied.
 *
 * Terminal status is sticky: once `completed` or `failed`, a later update cannot
 * regress the call to a running state.
 */
export declare function applyToolUpdate(state: MergedAcpToolState, upd: ToolCallUpdate): void;
/** Characters of one string retained in a persisted meta payload (64 KiB). */
export declare const PERSISTED_STRING_LIMIT: number;
/** Total retained characters across one bounded persisted payload (256 KiB). */
export declare const PERSISTED_TOTAL_CHAR_BUDGET: number;
/** Total traversed container/leaf nodes across one bounded persisted payload. */
export declare const PERSISTED_MAX_NODES = 2048;
/**
 * Bounds one opaque `rawInput`/`rawOutput` payload for persistence.
 *
 * Enforces per-string cap ({@link PERSISTED_STRING_LIMIT}), aggregate character
 * cap ({@link PERSISTED_TOTAL_CHAR_BUDGET}), node cap ({@link PERSISTED_MAX_NODES}),
 * and true cycle detection (stack-scoped backtracking so non-circular DAGs are
 * preserved rather than corrupted).
 */
export declare function boundPersistedPayload(value: unknown): unknown;
export declare function buildPresentationMeta(state: MergedAcpToolState): ExtendedAcpToolMeta;
