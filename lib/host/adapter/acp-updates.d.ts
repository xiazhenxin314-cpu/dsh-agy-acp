/** Normalize ACP updates to the facts the DSH journal consumes. */
import type { SessionUpdate, ToolCall, ToolCallUpdate } from '@agentclientprotocol/sdk';
export interface NormalizedDshTodoItem {
    readonly content: string;
    readonly status: 'pending' | 'in_progress' | 'completed';
}
/**
 * Normalize ACP `plan` / `plan_update` entries or `todo_write` arrays into DSH's
 * closed 3-value `TodoPanel` schema (`pending | in_progress | completed`),
 * deduplicating by trimmed `content`.
 */
export declare function normalizeTodoList(raw: unknown): NormalizedDshTodoItem[];
export type AcpJournalUpdate = {
    kind: 'text' | 'reasoning';
    text: string;
} | {
    kind: 'declared';
    call: ToolCall;
} | {
    kind: 'changed';
    call: ToolCallUpdate;
} | {
    kind: 'occupancy';
    used: number;
    size: number;
} | {
    kind: 'plan';
    todos: NormalizedDshTodoItem[];
};
export declare function normalizeAcpUpdate(update: SessionUpdate): AcpJournalUpdate | undefined;
/** Existing ACP todo tool commands may carry an explicit replacement list. */
export declare function todoFromTool(name: string, args: unknown): {
    todos: NormalizedDshTodoItem[];
} | undefined;
