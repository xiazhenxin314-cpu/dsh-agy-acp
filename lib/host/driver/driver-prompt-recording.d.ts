import { type ContextFormed, type ContextSnapshotSection, type SystemMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import type { EpochHeader, RequestHeaderReason } from '@deepseek-ai/dsh-session';
import type { AssembledSection } from '@deepseek-ai/dsh-system-prompt';
import type { AcpSystemPromptAssembly } from '../adapter/trajectory-prompt.js';
import type { McpBridgeToolDescriptor } from '../mcp/mcp-bridge.js';
declare module '@deepseek-ai/dsh-llm' {
    interface MessageSourceMap {
        'runtime-context': {
            kind: 'runtime-context';
        } & ContextFormed;
        'time-context': {
            kind: 'time-context';
        } & ContextFormed;
        'agent-instructions': {
            kind: 'agent-instructions';
            form: 'instructions';
            baseline?: true;
            changes: ReadonlyArray<{
                readonly action: 'add' | 'update' | 'remove';
                readonly scope: string;
                readonly path: string;
            }>;
        };
    }
}
export interface AcpRequestHeaderPayload {
    readonly header: EpochHeader;
    readonly reason: RequestHeaderReason;
}
export interface AcpTurnPreamble {
    readonly systemMessage?: SystemMessage;
    readonly requestHeader?: AcpRequestHeaderPayload;
    readonly contextMessages: readonly UserMessage[];
}
/** Build a canonical V4 `system/message` only when forwarded sections are newly introduced or changed. */
export declare function buildAcpSystemMessage(session: unknown, sections: readonly AssembledSection[]): SystemMessage | undefined;
/** Build a native `runtime-context` `<system-reminder>` message when filtered contexts differ from retained state. */
export declare function buildRuntimeContextMessage(session: unknown, sections: readonly ContextSnapshotSection[]): UserMessage | undefined;
/** Build a native `time-context` `<system-reminder>` message matching `@deepseek-ai/dsh-time-context`. */
export declare function buildTimeContextMessage(session: unknown, turn: number, userMessage: UserMessage, now?: number): UserMessage | undefined;
/** Build a baseline `agent-instructions` `<system-reminder>` message on Turn 1 when forwarding is enabled. */
export declare function buildWorkspaceInstructionsMessage(session: unknown, cwd: string, forwardWorkspaceInstructions: boolean): UserMessage | undefined;
/** Build a canonical V4 `request/header` carrying the bridged `mcp_dsh_*` tool schemas when newly introduced or changed. */
export declare function buildAcpRequestHeader(session: unknown, modelId: string | undefined, reasoningEffort: string | undefined, forwardedTools: readonly McpBridgeToolDescriptor[]): AcpRequestHeaderPayload | undefined;
export declare function buildAcpTurnPreamble(params: {
    readonly session: unknown;
    readonly turn: number;
    readonly cwd: string;
    readonly userMessage: UserMessage;
    readonly promptAssembly: AcpSystemPromptAssembly;
    readonly forwardWorkspaceInstructions: boolean;
    readonly modelId?: string;
    readonly reasoningEffort?: string;
    readonly now?: number;
}): AcpTurnPreamble;
