/**
 * Incremental ACP turn prompt builder & compaction/fork context serializer.
 *
 * Preserves `time-context`, `agent-instructions` (enabled by default), and all
 * user-defined post-user-prompt `<system-reminder>` blocks. For `runtime-context`
 * messages, strips ONLY individual paragraphs matching unbridged DSH host-internal
 * markers instead of dropping the entire message.
 *
 * It is also the rebuild path that runs after a DSH compaction: the checkpoint
 * user message (source `compact-checkpoint`) is deliberately forwarded as
 * established context, while the plugin's own resume notice
 * (`AGY_NOTICE_SOURCE`) is never forwarded, because AGY never produced it.
 *
 * @module host/adapter/compaction-guard
 */
import type { ContentBlock as AcpContentBlock } from '@agentclientprotocol/sdk';
import type { RequestMessage } from '@deepseek-ai/dsh-llm';
export interface BuildAcpPromptOptions {
    readonly forwardWorkspaceInstructions?: boolean;
}
/**
 * Strip only unbridged DSH host-internal paragraphs inside a `runtime-context`
 * text block, keeping co-located time or user post-user-prompt reminders intact.
 */
export declare function sanitizeRuntimeContextText(text: string, exemptMarkers?: readonly string[]): string | null;
/**
 * Derive the incremental ACP prompt blocks for a session turn without duplicating
 * history already held by the stateful ACP session.
 *
 * When a fresh ACP session is created (or rebuilt after DSH compaction), any
 * non-system messages prior to the latest turn are seeded once as concise context.
 */
export declare function buildAcpPromptForTurn(messages: readonly RequestMessage[], syncedMessageCount: number, isFreshAcpSession: boolean, options?: BuildAcpPromptOptions): {
    blocks: AcpContentBlock[];
    nextSyncedCount: number;
};
