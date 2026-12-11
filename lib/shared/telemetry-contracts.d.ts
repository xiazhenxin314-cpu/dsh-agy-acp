/**
 * Telemetry projection wire contracts shared by the `./telemetry` subpath
 * plugin, the `/api/agy-acp/telemetry` route, and the client telemetry dock.
 *
 * Moved verbatim out of `shared/contracts.ts`; the projection name/version
 * remain in `shared/constants.ts`.
 *
 * @module shared/telemetry-contracts
 */
export interface AgyTurnTelemetry {
    readonly turnId: string;
    readonly turnIndex: number;
    readonly modelId: string | null;
    readonly steps: number;
    readonly inputTokens: number;
    readonly cachedReadTokens: number;
    readonly cachedWriteTokens: number;
    readonly outputTokens: number;
    readonly thoughtTokens: number;
    readonly totalTokens: number;
    readonly llmMs: number;
    readonly ttftMs: number | null;
    readonly decodeMs: number;
    readonly decodeOutputTokens: number;
    readonly contextUsed: number | null;
    readonly contextSize: number | null;
    readonly completedAt: number | null;
}
export interface AgyTelemetryProjectionState {
    readonly inputTokens: number;
    readonly cachedReadTokens: number;
    readonly cachedWriteTokens: number;
    readonly outputTokens: number;
    readonly thoughtTokens: number;
    readonly totalTokens: number;
    readonly turns: number;
    readonly steps: number;
    readonly llmMs: number;
    readonly ttftMs: number;
    readonly ttftSteps: number;
    readonly decodeMs: number;
    readonly decodeOutputTokens: number;
    readonly contextUsed: number | null;
    readonly contextSize: number | null;
    readonly lastUpdatedAt: number | null;
    readonly turnUsageByTurn: Readonly<Record<string, AgyTurnTelemetry>>;
}
export type AgyTelemetryProjectionView = AgyTelemetryProjectionState;
