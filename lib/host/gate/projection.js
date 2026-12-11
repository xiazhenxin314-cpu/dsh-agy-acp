import { z as zod } from 'zod';
import { AGY_PROJECTION_KEY } from '../../shared/constants.js';
import { familyOfProvider } from '../../shared/family.js';
import { getActiveBridgeRuntime } from '../bridge-host.js';
import { readEngineHint } from './engine-state.js';
const familySchema = zod.union([zod.literal('dsh'), zod.literal('agy-acp')]).nullable();
const stateSchema = zod.object({
    sessionId: zod.string().optional(),
    locked: zod.boolean(),
    turnStarted: zod.boolean(),
    family: familySchema,
    lockedProvider: zod.string().nullable(),
    lockedModel: zod.string().nullable(),
    lockedReasoningEffort: zod.string().nullable(),
    pendingProvider: zod.string().nullable(),
    pendingModel: zod.string().nullable(),
    pendingReasoningEffort: zod.string().nullable(),
});
const viewSchema = zod.object({
    locked: zod.boolean(),
    family: familySchema,
    lockedProvider: zod.string().nullable(),
    lockedModel: zod.string().nullable(),
    reasoningEffort: zod.string().nullable().optional(),
    strictSingleModelLock: zod.boolean(),
    cordisEnabled: zod.boolean(),
});
function normalizeEffort(raw) {
    return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}
/**
 * UI-only fold over DSH SessionEvents (typed engine hints plus
 * `model/selection`, `turn/start`, `request/header`, `user/message`).
 * Once Turn 1 begins, `locked` becomes `true` and `family` permanently binds
 * to `'dsh'` or `'agy-acp'` for the lifetime of the session.
 */
export function createAgyRuntimeProjectionDefinition(getStrictSingleModelLock, getCordisDefault = () => false, onAgySessionObserved) {
    return {
        key: AGY_PROJECTION_KEY,
        // Replay checkpoints made before executed request headers outranked a
        // pending engine intent; bumping the version forces every old checkpoint to
        // replay and self-heal instead of resuming the stale family.
        stateVersion: 7,
        stateSchema,
        init: (header) => ({
            ...(header?.id !== undefined ? { sessionId: String(header.id) } : {}),
            locked: false,
            turnStarted: false,
            family: null,
            lockedProvider: null,
            lockedModel: null,
            lockedReasoningEffort: null,
            pendingProvider: null,
            pendingModel: null,
            pendingReasoningEffort: null,
        }),
        apply: (state, event) => {
            const next = readEngineHint(event);
            if (next) {
                if (state.locked && state.family !== null && state.family !== next.family)
                    return state;
                const locked = next.turnStarted || state.locked;
                const provider = next.provider ?? next.family;
                const model = next.model ?? null;
                const effort = next.reasoningEffort ?? null;
                return {
                    ...state, family: next.family, locked, turnStarted: next.turnStarted || state.turnStarted,
                    lockedProvider: locked ? provider : null, lockedModel: locked ? model : null,
                    lockedReasoningEffort: locked ? effort : null, pendingProvider: provider, pendingModel: model, pendingReasoningEffort: effort,
                };
            }
            if (event.type === 'model/selection') {
                const provider = typeof event.data.provider === 'string' ? event.data.provider.trim() : '';
                const model = typeof event.data.model === 'string' ? event.data.model.trim() : '';
                if (!provider || !model)
                    return state;
                const selectionFamily = familyOfProvider(provider);
                // Once an explicit engine hint or a turn has established `state.family`,
                // a cross-family `model/selection` must never pollute pending or locked fields.
                if (state.family !== null && state.family !== selectionFamily)
                    return state;
                const effort = normalizeEffort(event.data.reasoningEffort);
                if (state.locked) {
                    // A selection cannot establish a family once a turn started; only the
                    // executed request/header may do that.
                    if (state.family === null)
                        return state;
                    if (state.family !== null && state.lockedModel !== null)
                        return state;
                    return {
                        ...state,
                        family: state.family ?? selectionFamily,
                        lockedProvider: provider,
                        lockedModel: model,
                        lockedReasoningEffort: state.lockedReasoningEffort ?? effort,
                        pendingProvider: provider,
                        pendingModel: model,
                        pendingReasoningEffort: effort,
                    };
                }
                if (state.pendingProvider === provider
                    && state.pendingModel === model
                    && (state.pendingReasoningEffort ?? null) === effort) {
                    return state;
                }
                return {
                    ...state,
                    pendingProvider: provider,
                    pendingModel: model,
                    pendingReasoningEffort: effort,
                };
            }
            if (event.type === 'turn/start') {
                if (state.turnStarted && state.locked)
                    return state;
                const family = state.family ?? (state.pendingProvider ? familyOfProvider(state.pendingProvider) : null);
                return {
                    ...state,
                    turnStarted: true,
                    locked: true,
                    family,
                    lockedProvider: state.lockedProvider ?? state.pendingProvider,
                    lockedModel: state.lockedModel ?? state.pendingModel,
                    lockedReasoningEffort: state.lockedReasoningEffort ?? state.pendingReasoningEffort ?? null,
                };
            }
            if (event.type === 'user/message' && event.data.source.kind === 'user') {
                if (state.locked)
                    return state;
                const family = state.family ?? (state.pendingProvider ? familyOfProvider(state.pendingProvider) : null);
                return {
                    ...state,
                    locked: true,
                    family,
                    lockedProvider: state.lockedProvider ?? state.pendingProvider,
                    lockedModel: state.lockedModel ?? state.pendingModel,
                    lockedReasoningEffort: state.lockedReasoningEffort ?? state.pendingReasoningEffort ?? null,
                };
            }
            if (event.type === 'request/header') {
                const cfg = event.data.header.config;
                const provider = typeof cfg.provider === 'string' ? cfg.provider.trim() : '';
                const model = typeof cfg.model === 'string' ? cfg.model.trim() : '';
                if (!provider || !model)
                    return state;
                const cfgFamily = familyOfProvider(provider);
                const cfgEffort = normalizeEffort(cfg.reasoningEffort);
                // Executed evidence outranks a pending intent and a merely started turn:
                // always converge on the header, even when the family differs. A choice
                // that never ran must never survive the turn it lost.
                return {
                    ...state,
                    locked: true,
                    turnStarted: true,
                    family: cfgFamily,
                    lockedProvider: provider,
                    lockedModel: model,
                    lockedReasoningEffort: cfgEffort,
                    pendingProvider: provider,
                    pendingModel: model,
                    pendingReasoningEffort: cfgEffort,
                };
            }
            return state;
        },
        wire: {
            viewSchema,
            view: (state) => {
                const family = state.family
                    ?? (state.pendingProvider ? familyOfProvider(state.pendingProvider) : (state.turnStarted ? 'dsh' : null));
                if ((state.locked || state.turnStarted) && family === 'agy-acp' && state.sessionId) {
                    onAgySessionObserved?.(state.sessionId);
                }
                const reasoningEffort = state.lockedReasoningEffort ?? state.pendingReasoningEffort ?? null;
                return {
                    locked: state.locked || state.turnStarted,
                    family,
                    lockedProvider: state.lockedProvider ?? state.pendingProvider,
                    lockedModel: state.lockedModel ?? state.pendingModel,
                    ...(reasoningEffort !== null ? { reasoningEffort } : {}),
                    strictSingleModelLock: getStrictSingleModelLock(),
                    cordisEnabled: getActiveBridgeRuntime()?.isSessionCordisEnabled(state.sessionId) ?? getCordisDefault(),
                };
            },
        },
    };
}
//# sourceMappingURL=projection.js.map