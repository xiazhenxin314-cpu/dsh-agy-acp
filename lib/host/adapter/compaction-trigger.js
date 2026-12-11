/**
 * Turn-end context-pressure trigger for AGY's own compaction (decision point 19).
 *
 * DSH's automatic compaction only runs at native step boundaries
 * (`compaction-basic/src/index.ts:191-227`), and an AGY session has no native loop, so
 * the plugin compares the occupancy AGY pushes on the wire (`usage_update {used,size}`,
 * W-3) with {@link AGY_COMPACTION_OCCUPANCY_RATIO} after every turn that ACTUALLY
 * settled, and calls the very same `ctx.compaction.compactNow` entry DSH's `/compact`
 * command uses. AGY is then made to compact before its own autonomous point (observed
 * around 45-51万 tokens), so the DSH checkpoint always exists first (W-19).
 *
 * Mid-turn catch-up: when AGY compacted by itself during the turn, the newest
 * compaction-step index advanced past the turn-start baseline and one compaction is
 * requested at settlement regardless of occupancy.
 *
 * @module host/adapter/compaction-trigger
 */
/** Share of AGY's context window that triggers DSH compaction at turn end. */
export const AGY_COMPACTION_OCCUPANCY_RATIO = 0.38;
/** True when this settlement must compact: pressure at/above the ratio, or a mid-turn AGY compaction. */
export function shouldTriggerAgyCompaction(input) {
    // Check mid-turn autonomous compaction BEFORE pressure so an above-threshold
    // occupancy reading does not mask a verified step_type = 23 catch-up.
    const autoCompacted = input.turnStarted
        && input.baselineStepIndex !== undefined
        && input.currentStepIndex !== undefined
        && input.currentStepIndex > input.baselineStepIndex;
    if (autoCompacted)
        return { compact: true, reason: 'mid-turn' };
    const { occupancy } = input;
    const pressure = occupancy !== undefined
        && Number.isFinite(occupancy.used)
        && Number.isFinite(occupancy.size)
        && occupancy.size > 0
        && occupancy.used / occupancy.size >= AGY_COMPACTION_OCCUPANCY_RATIO;
    return pressure ? { compact: true, reason: 'pressure' } : { compact: false, reason: 'none' };
}
/**
 * Create the per-session turn-end trigger. Every compaction goes through one
 * `compactNow` entry, so DSH's idle maintenance lock and the durable
 * `compaction/start` marker stay the only ways in, and a concurrent `/compact`
 * or a freshly admitted prompt makes this call fail as `busy` instead of racing.
 */
export function createAgyCompactionTrigger(deps) {
    const states = new Map();
    const running = new Set();
    let disposed = false;
    const stateFor = (dshSessionId) => {
        const existing = states.get(dshSessionId);
        if (existing !== undefined)
            return existing;
        const created = { turnStarted: false, running: false };
        states.set(dshSessionId, created);
        return created;
    };
    const isAgy = (dshSessionId) => {
        try {
            return deps.isAgySession(dshSessionId);
        }
        catch {
            return false;
        }
    };
    const stepIndexOf = (agent, binding) => {
        try {
            return deps.readCompactionStepIndex(agent, binding);
        }
        catch {
            return undefined;
        }
    };
    const start = (agent, state, pending) => {
        const controller = new AbortController();
        running.add(controller);
        state.running = true;
        if (pending.candidate !== undefined)
            deps.setMidTurnCandidate?.(agent.id, pending.candidate);
        void deps.compactNow(agent, controller.signal).then(() => { deps.logger?.debug?.(`dsh-agy-acp: automatic compaction ran for ${agent.id} (${pending.reason})`); }, (error) => {
            if (controller.signal.aborted)
                return;
            const code = error?.code;
            const message = error instanceof Error ? error.message : String(error);
            if (code === 'busy') {
                // Preserve deferred mid-turn catch-up across a busy lock; pressure waits for fresh occupancy.
                if (!disposed && pending.reason === 'mid-turn')
                    state.pending ??= pending;
                deps.logger?.debug?.(`dsh-agy-acp: automatic compaction yielded to an active one for ${agent.id}`);
                return;
            }
            deps.logger?.warn?.(`dsh-agy-acp: automatic compaction failed for ${agent.id}: ${message}`);
        }).finally(() => {
            deps.setMidTurnCandidate?.(agent.id, undefined);
            state.running = false;
            running.delete(controller);
        });
    };
    return {
        observeOccupancy(dshSessionId, occupancy) {
            if (disposed || !isAgy(dshSessionId))
                return;
            const state = states.get(dshSessionId);
            if (!state?.turnStarted)
                return;
            const { used, size } = occupancy;
            if (!Number.isFinite(used) || !Number.isFinite(size) || used < 0 || size <= 0)
                return;
            state.occupancy = { used, size };
        },
        noteTurnStarted(agent, binding) {
            if (disposed || !isAgy(agent.id))
                return;
            const state = stateFor(agent.id);
            state.occupancy = undefined;
            if (state.pending?.reason === 'pressure')
                state.pending = undefined;
            state.binding = binding;
            state.baselineStepIndex = stepIndexOf(agent, binding);
            state.turnStarted = true;
        },
        noteTurnSettled(agent, options) {
            if (disposed || !isAgy(agent.id))
                return;
            const state = states.get(agent.id);
            if (state === undefined)
                return;
            const currentStepIndex = stepIndexOf(agent, state.binding);
            if (state.turnStarted) {
                const decision = shouldTriggerAgyCompaction({
                    occupancy: state.occupancy,
                    baselineStepIndex: state.baselineStepIndex,
                    currentStepIndex,
                    turnStarted: true,
                });
                const baselineStepIndex = state.baselineStepIndex;
                const acpSessionId = state.binding?.acpSessionId;
                state.occupancy = undefined;
                state.baselineStepIndex = undefined;
                state.turnStarted = false;
                if (decision.compact) {
                    const candidate = decision.reason === 'mid-turn'
                        && acpSessionId !== undefined
                        && baselineStepIndex !== undefined
                        && currentStepIndex !== undefined
                        ? { acpSessionId, baselineStepIndex, stepIndex: currentStepIndex }
                        : undefined;
                    state.pending = { reason: decision.reason, ...(candidate ? { candidate } : {}) };
                }
            }
            const pending = state.pending;
            if (pending === undefined)
                return;
            if (pending.reason === 'mid-turn' && pending.candidate !== undefined
                && currentStepIndex !== undefined && currentStepIndex > pending.candidate.stepIndex) {
                state.pending = undefined;
                return;
            }
            if (options?.deferStart)
                return;
            if (state.running) {
                deps.logger?.debug?.(`dsh-agy-acp: automatic compaction already running for ${agent.id}`);
                return;
            }
            if (agent.status !== 'idle') {
                deps.logger?.debug?.(`dsh-agy-acp: automatic compaction deferred; ${agent.id} is running again`);
                return;
            }
            state.pending = undefined;
            start(agent, state, pending);
        },
        forget(dshSessionId) {
            deps.setMidTurnCandidate?.(dshSessionId, undefined);
            states.delete(dshSessionId);
        },
        dispose() {
            disposed = true;
            for (const controller of running)
                controller.abort(new Error('dsh-agy-acp: compaction trigger disposed'));
            running.clear();
            states.clear();
        },
    };
}
//# sourceMappingURL=compaction-trigger.js.map