import type { Context } from '@deepseek-ai/cordis';
import type { Session } from '@deepseek-ai/dsh-session';
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection';
import { AGY_TELEMETRY_PROJECTION_NAME } from '../../shared/constants.js';
import type { AgyTelemetryProjectionState, AgyTelemetryProjectionView, AgyTurnTelemetry } from '../../shared/telemetry-contracts.js';
export declare const AGY_TELEMETRY_TURN_RECORD_TYPE: "plugin:agy-acp/telemetry-turn";
declare module '@deepseek-ai/dsh-session/types' {
    interface PluginRecordMap {
        [AGY_TELEMETRY_TURN_RECORD_TYPE]: AgyTurnTelemetry;
    }
}
declare module '@deepseek-ai/dsh-session-projection/types' {
    interface SessionProjectionMap {
        [AGY_TELEMETRY_PROJECTION_NAME]: AgyTelemetryProjectionView;
    }
}
export declare function emptyTelemetryState(): AgyTelemetryProjectionState;
export declare function foldTurnTelemetry(state: AgyTelemetryProjectionState, turn: AgyTurnTelemetry): AgyTelemetryProjectionState;
/**
 * Pure durable projection for Antigravity ACP telemetry (`agyAcpTelemetry`).
 * Folds persisted `plugin:agy-acp/telemetry-turn` records so reloading a session
 * restores exact token accounting, cache hit rate, speed, and last context occupancy.
 */
export declare function createAgyTelemetryProjectionDefinition(): Required<ProjectionDefinition<typeof AGY_TELEMETRY_PROJECTION_NAME, AgyTelemetryProjectionState>>;
export declare function recordAgyContextUsage(dshSessionId: string, input: {
    readonly used: number;
    readonly size: number;
    readonly modelId?: string | null;
}): void;
export interface RecordTurnTelemetryInput {
    readonly session?: Session;
    readonly dshSessionId: string;
    readonly turnId: string;
    readonly turnIndex: number;
    readonly modelId: string | null;
    readonly steps: number;
    readonly usage: {
        readonly inputTokens: number;
        readonly outputTokens: number;
        readonly cachedReadTokens?: number;
        readonly cachedWriteTokens?: number;
        readonly thoughtTokens?: number;
        readonly totalTokens?: number;
    };
    readonly llmMs: number;
    readonly ttftMs: number | null;
    readonly decodeMs: number;
    readonly contextUsed: number | null;
    readonly contextSize: number | null;
}
export declare function recordAgyTurnTelemetry(input: RecordTurnTelemetryInput): AgyTurnTelemetry;
export declare function getLiveAgyTelemetry(sessionId: string, ctx?: Context, projectionHandle?: ProjectionHandle<AgyTelemetryProjectionState>): AgyTelemetryProjectionView;
export declare function readSessionAgyTelemetry(sessionId: string, ctx?: Context, projectionHandle?: ProjectionHandle<AgyTelemetryProjectionState>): Promise<AgyTelemetryProjectionView>;
export declare function clearLiveAgyTelemetry(sessionId: string): void;
