/**
 * Native event helpers for the ACP turn recorder: agent-scoped notification
 * publication, durable `tool/result` payloads, and the turn's telemetry projection.
 *
 * @module host/journal/output
 */
import type { Context } from '@deepseek-ai/cordis';
import { type Agent, type AgentSubjectEvent } from '@deepseek-ai/dsh-agent';
import { createToolResultMessage, type ToolCallId, type TokenUsage } from '@deepseek-ai/dsh-llm';
import type { JsonValue } from '@deepseek-ai/dsh-util-values';
import { type ExtendedAcpToolMeta, type MergedAcpToolState } from '../acp/tool-mapper.js';
import type { AcpParsedTurnUsage } from '../acp/turn-helpers.js';
/** Publish one agent-scoped notification without ever failing the ACP turn. */
export declare function emitAgentSafe<K extends AgentSubjectEvent>(ctx: Context, agent: Agent, eventName: K, payload: Record<string, unknown>): void;
/**
 * Convert one parsed ACP prompt usage into the durable DSH token accounting.
 * Only buckets the peer actually reported are carried: an absent cache or reasoning
 * counter stays unknown rather than becoming a claimed zero.
 * @param parsed - usage parsed from the prompt response.
 * @returns the usage recorded on the turn's accounting assistant message.
 */
export declare function turnUsageFromParsed(parsed: AcpParsedTurnUsage): TokenUsage;
/** The per-turn ACP accounting the recorder projects into DSH telemetry. */
export interface AcpTurnTelemetryReport {
    readonly ctx: Context;
    readonly agent: Agent;
    readonly dshSessionId: string;
    readonly turn: number;
    readonly modelId: string | undefined;
    readonly steps: number;
    readonly usage: AcpParsedTurnUsage;
    /** Wall-clock time this turn's prompt took. */
    readonly elapsedMs: number;
    /** Latest ACP context occupancy, when the agent reported one. */
    readonly context: {
        readonly used: number;
        readonly size: number;
    } | null;
}
/** Persist one turn's ACP token accounting without ever failing the turn. */
export declare function recordAcpTurnTelemetry(report: AcpTurnTelemetryReport): void;
/** The `tool/result` fields the recorder appends for one settled ACP tool call. */
export interface AcpToolResultPayload {
    readonly message: ReturnType<typeof createToolResultMessage>;
    readonly meta: JsonValue;
    readonly error?: {
        readonly name: 'AcpToolError';
        readonly code: string;
        readonly reason: string;
    };
}
/**
 * Build the durable `tool/result` payload for one settled ACP tool call.
 *
 * Only recorded ACP facts enrich the body; an explicit failure carries its code and
 * reason. For `run_command` calls that reported a wire `exit_code`, appends the
 * DSH `parseExitStatus` trailer (`\n[exit code: N]`) so the native `TerminalBlock`
 * renders its `ExitCodeBadge` faithfully.
 * @param state - merged ACP tool state at settlement.
 * @param callId - id advertised by the assistant message and its `tool/call`.
 * @param failure - forced failure for a call that ended without reporting a result.
 * @param fallbackCode - code used when the state itself reported `failed`.
 * @returns the event fields plus the presentation meta the caller may reuse.
 */
export declare function buildAcpToolResultPayload(state: MergedAcpToolState, callId: ToolCallId, failure: {
    readonly code: string;
    readonly reason: string;
} | undefined, fallbackCode: string): {
    readonly payload: AcpToolResultPayload;
    readonly presentation: ExtendedAcpToolMeta;
};
