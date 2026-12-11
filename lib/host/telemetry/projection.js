import { appendPluginRecord, pluginRecordOf } from '../session-record-compat.js';
import { z as zod } from 'zod';
import { AGY_TELEMETRY_PROJECTION_NAME, AGY_TELEMETRY_STATE_VERSION, } from '../../shared/constants.js';
import { getOptionalService } from '../service-lookup.js';
export const AGY_TELEMETRY_TURN_RECORD_TYPE = 'plugin:agy-acp/telemetry-turn';
const turnTelemetrySchema = zod.object({
    turnId: zod.string(),
    turnIndex: zod.number().int().nonnegative(),
    modelId: zod.string().nullable(),
    steps: zod.number().int().nonnegative(),
    inputTokens: zod.number().nonnegative(),
    cachedReadTokens: zod.number().nonnegative(),
    cachedWriteTokens: zod.number().nonnegative(),
    outputTokens: zod.number().nonnegative(),
    thoughtTokens: zod.number().nonnegative(),
    totalTokens: zod.number().nonnegative(),
    llmMs: zod.number().nonnegative(),
    ttftMs: zod.number().nonnegative().nullable(),
    decodeMs: zod.number().nonnegative(),
    decodeOutputTokens: zod.number().nonnegative(),
    contextUsed: zod.number().nonnegative().nullable(),
    contextSize: zod.number().positive().nullable(),
    completedAt: zod.number().nullable(),
});
const telemetryStateSchema = zod.object({
    inputTokens: zod.number().nonnegative(),
    cachedReadTokens: zod.number().nonnegative(),
    cachedWriteTokens: zod.number().nonnegative(),
    outputTokens: zod.number().nonnegative(),
    thoughtTokens: zod.number().nonnegative(),
    totalTokens: zod.number().nonnegative(),
    turns: zod.number().int().nonnegative(),
    steps: zod.number().int().nonnegative(),
    llmMs: zod.number().nonnegative(),
    ttftMs: zod.number().nonnegative(),
    ttftSteps: zod.number().int().nonnegative(),
    decodeMs: zod.number().nonnegative(),
    decodeOutputTokens: zod.number().nonnegative(),
    contextUsed: zod.number().nonnegative().nullable(),
    contextSize: zod.number().positive().nullable(),
    lastUpdatedAt: zod.number().nullable(),
    turnUsageByTurn: zod.record(zod.string(), turnTelemetrySchema),
});
export function emptyTelemetryState() {
    return {
        inputTokens: 0,
        cachedReadTokens: 0,
        cachedWriteTokens: 0,
        outputTokens: 0,
        thoughtTokens: 0,
        totalTokens: 0,
        turns: 0,
        steps: 0,
        llmMs: 0,
        ttftMs: 0,
        ttftSteps: 0,
        decodeMs: 0,
        decodeOutputTokens: 0,
        contextUsed: null,
        contextSize: null,
        lastUpdatedAt: null,
        turnUsageByTurn: {},
    };
}
export function foldTurnTelemetry(state, turn) {
    const nextByTurn = {
        ...state.turnUsageByTurn,
        [turn.turnId]: turn,
    };
    const ordered = Object.values(nextByTurn).sort((a, b) => a.turnIndex - b.turnIndex);
    let inputTokens = 0;
    let cachedReadTokens = 0;
    let cachedWriteTokens = 0;
    let outputTokens = 0;
    let thoughtTokens = 0;
    let totalTokens = 0;
    let steps = 0;
    let llmMs = 0;
    let ttftMs = 0;
    let ttftSteps = 0;
    let decodeMs = 0;
    let decodeOutputTokens = 0;
    let contextUsed = null;
    let contextSize = null;
    let lastUpdatedAt = null;
    for (const t of ordered) {
        inputTokens += t.inputTokens;
        cachedReadTokens += t.cachedReadTokens;
        cachedWriteTokens += t.cachedWriteTokens;
        outputTokens += t.outputTokens;
        thoughtTokens += t.thoughtTokens;
        totalTokens += t.totalTokens;
        steps += t.steps;
        llmMs += t.llmMs;
        if (t.ttftMs !== null) {
            ttftMs += t.ttftMs;
            ttftSteps += 1;
        }
        decodeMs += t.decodeMs;
        if (t.decodeMs > 0) {
            decodeOutputTokens += t.decodeOutputTokens;
        }
        if (t.contextUsed !== null)
            contextUsed = t.contextUsed;
        if (t.contextSize !== null)
            contextSize = t.contextSize;
        if (t.completedAt !== null && (lastUpdatedAt === null || t.completedAt > lastUpdatedAt)) {
            lastUpdatedAt = t.completedAt;
        }
    }
    return {
        inputTokens,
        cachedReadTokens,
        cachedWriteTokens,
        outputTokens,
        thoughtTokens,
        totalTokens,
        turns: ordered.length,
        steps,
        llmMs,
        ttftMs,
        ttftSteps,
        decodeMs,
        decodeOutputTokens,
        contextUsed,
        contextSize,
        lastUpdatedAt,
        turnUsageByTurn: nextByTurn,
    };
}
/**
 * Pure durable projection for Antigravity ACP telemetry (`agyAcpTelemetry`).
 * Folds persisted `plugin:agy-acp/telemetry-turn` records so reloading a session
 * restores exact token accounting, cache hit rate, speed, and last context occupancy.
 */
export function createAgyTelemetryProjectionDefinition() {
    return {
        key: AGY_TELEMETRY_PROJECTION_NAME,
        stateVersion: AGY_TELEMETRY_STATE_VERSION,
        stateSchema: telemetryStateSchema,
        init: () => emptyTelemetryState(),
        apply: (state, event) => {
            const record = pluginRecordOf(event);
            if (!record || record.type !== AGY_TELEMETRY_TURN_RECORD_TYPE) {
                return state;
            }
            const parsed = turnTelemetrySchema.safeParse(record.data);
            if (!parsed.success) {
                return state;
            }
            return foldTurnTelemetry(state, parsed.data);
        },
        wire: {
            viewSchema: telemetryStateSchema,
            view: (state) => state,
        },
    };
}
const liveTelemetry = new Map();
function getOrCreateLiveEntry(dshSessionId) {
    let entry = liveTelemetry.get(dshSessionId);
    if (!entry) {
        entry = {
            durableState: emptyTelemetryState(),
            liveContextUsed: null,
            liveContextSize: null,
            liveContextAt: null,
        };
        liveTelemetry.set(dshSessionId, entry);
    }
    return entry;
}
export function recordAgyContextUsage(dshSessionId, input) {
    if (!dshSessionId)
        return;
    if (!Number.isFinite(input.used) || input.used < 0)
        return;
    if (!Number.isFinite(input.size) || input.size <= 0)
        return;
    const entry = getOrCreateLiveEntry(dshSessionId);
    entry.liveContextUsed = Math.floor(input.used);
    entry.liveContextSize = Math.floor(input.size);
    entry.liveContextAt = Date.now();
}
export function recordAgyTurnTelemetry(input) {
    const inputTokens = Math.max(0, input.usage.inputTokens);
    const cachedReadTokens = Math.max(0, input.usage.cachedReadTokens ?? 0);
    const cachedWriteTokens = Math.max(0, input.usage.cachedWriteTokens ?? 0);
    const outputTokens = Math.max(0, input.usage.outputTokens);
    const thoughtTokens = Math.max(0, input.usage.thoughtTokens ?? 0);
    const billedSum = inputTokens + cachedReadTokens + cachedWriteTokens + outputTokens;
    const totalTokens = typeof input.usage.totalTokens === 'number' && Number.isFinite(input.usage.totalTokens)
        ? Math.max(0, input.usage.totalTokens)
        : billedSum;
    const decodeMs = Math.max(0, Math.round(input.decodeMs));
    const completedAt = Date.now();
    const turn = {
        turnId: input.turnId,
        turnIndex: input.turnIndex,
        modelId: input.modelId,
        steps: Math.max(1, input.steps),
        inputTokens,
        cachedReadTokens,
        cachedWriteTokens,
        outputTokens,
        thoughtTokens,
        totalTokens,
        llmMs: Math.max(0, Math.round(input.llmMs)),
        ttftMs: input.ttftMs !== null && Number.isFinite(input.ttftMs) ? Math.max(0, Math.round(input.ttftMs)) : null,
        decodeMs,
        decodeOutputTokens: decodeMs > 0 ? outputTokens : 0,
        contextUsed: input.contextUsed !== null && Number.isFinite(input.contextUsed) ? Math.floor(input.contextUsed) : null,
        contextSize: input.contextSize !== null && Number.isFinite(input.contextSize) && input.contextSize > 0
            ? Math.floor(input.contextSize)
            : null,
        completedAt,
    };
    if (input.dshSessionId) {
        const entry = getOrCreateLiveEntry(input.dshSessionId);
        entry.durableState = foldTurnTelemetry(entry.durableState, turn);
        if (turn.contextUsed !== null)
            entry.liveContextUsed = turn.contextUsed;
        if (turn.contextSize !== null)
            entry.liveContextSize = turn.contextSize;
        entry.liveContextAt = completedAt;
    }
    if (input.session) {
        try {
            appendPluginRecord(input.session, AGY_TELEMETRY_TURN_RECORD_TYPE, turn);
        }
        catch {
            // Ignore if session is detached or test double does not implement plugin records.
        }
    }
    return turn;
}
export function getLiveAgyTelemetry(sessionId, ctx, projectionHandle) {
    let base = emptyTelemetryState();
    if (ctx && projectionHandle) {
        const agents = getOptionalService(ctx, 'agents');
        const agent = agents?.get?.(sessionId);
        if (agent) {
            try {
                base = projectionHandle.stateOf(agent.session);
            }
            catch {
                // fallback to in-memory entry
            }
        }
    }
    const live = liveTelemetry.get(sessionId);
    if (!live)
        return base;
    // Prefer whichever durable state has more turns (projectionHandle survives restarts; live catches detached sessions).
    const durable = live.durableState.turns > base.turns ? live.durableState : base;
    const hasLiveContext = live.liveContextUsed !== null && (durable.lastUpdatedAt === null || (live.liveContextAt !== null && live.liveContextAt >= durable.lastUpdatedAt));
    if (!hasLiveContext)
        return durable;
    return {
        ...durable,
        contextUsed: live.liveContextUsed,
        contextSize: live.liveContextSize ?? durable.contextSize,
        lastUpdatedAt: live.liveContextAt ?? durable.lastUpdatedAt,
    };
}
export async function readSessionAgyTelemetry(sessionId, ctx, projectionHandle) {
    const live = getLiveAgyTelemetry(sessionId, ctx, projectionHandle);
    if (live.turns > 0 || live.contextUsed !== null || !ctx) {
        return live;
    }
    const sessionQuery = getOptionalService(ctx, 'sessionQuery');
    if (!sessionQuery || typeof sessionQuery.observeSession !== 'function') {
        return live;
    }
    try {
        const obs = await sessionQuery.observeSession(sessionId);
        try {
            const projected = obs.projections?.values?.[AGY_TELEMETRY_PROJECTION_NAME];
            const parsed = telemetryStateSchema.safeParse(projected);
            if (parsed.success)
                return parsed.data;
        }
        finally {
            obs[Symbol.dispose]?.();
        }
    }
    catch {
        // ignore if session not found
    }
    return live;
}
export function clearLiveAgyTelemetry(sessionId) {
    liveTelemetry.delete(sessionId);
}
//# sourceMappingURL=projection.js.map