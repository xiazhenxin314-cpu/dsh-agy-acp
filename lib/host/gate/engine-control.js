var __addDisposableResource = (this && this.__addDisposableResource) || function (env, value, async) {
    if (value !== null && value !== void 0) {
        if (typeof value !== "object" && typeof value !== "function") throw new TypeError("Object expected.");
        var dispose, inner;
        if (async) {
            if (!Symbol.asyncDispose) throw new TypeError("Symbol.asyncDispose is not defined.");
            dispose = value[Symbol.asyncDispose];
        }
        if (dispose === void 0) {
            if (!Symbol.dispose) throw new TypeError("Symbol.dispose is not defined.");
            dispose = value[Symbol.dispose];
            if (async) inner = dispose;
        }
        if (typeof dispose !== "function") throw new TypeError("Object not disposable.");
        if (inner) dispose = function() { try { inner.call(this); } catch (e) { return Promise.reject(e); } };
        env.stack.push({ value: value, dispose: dispose, async: async });
    }
    else if (async) {
        env.stack.push({ async: true });
    }
    return value;
};
var __disposeResources = (this && this.__disposeResources) || (function (SuppressedError) {
    return function (env) {
        function fail(e) {
            env.error = env.hasError ? new SuppressedError(e, env.error, "An error was suppressed during disposal.") : e;
            env.hasError = true;
        }
        var r, s = 0;
        function next() {
            while (r = env.stack.pop()) {
                try {
                    if (!r.async && s === 1) return s = 0, env.stack.push(r), Promise.resolve().then(next);
                    if (r.dispose) {
                        var result = r.dispose.call(r.value);
                        if (r.async) return s |= 2, Promise.resolve(result).then(next, function(e) { fail(e); return next(); });
                    }
                    else s |= 1;
                }
                catch (e) {
                    fail(e);
                }
            }
            if (s === 1) return env.hasError ? Promise.reject(env.error) : Promise.resolve();
            if (env.hasError) throw env.error;
        }
        return next();
    };
})(typeof SuppressedError === "function" ? SuppressedError : function (error, suppressed, message) {
    var e = new Error(message);
    return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
});
import { brandString } from '@deepseek-ai/dsh-brand';
import { SessionId } from '@deepseek-ai/dsh-session';
import { AGY_PROVIDER_ID } from '../../shared/constants.js';
import { familyOfProvider } from '../../shared/family.js';
import { IncompatibleEngineHistory } from '../acp/session-store.js';
import { getOptionalService } from '../service-lookup.js';
import { publishEngineHint } from './engine-state.js';
/** Raised when a live AGY session advertises no option for the requested value. */
class MissingAgyOption extends Error {
}
export async function sessionExists(ctx, id) {
    if (getOptionalService(ctx, 'sessions')?.get(SessionId(id)))
        return true;
    const query = getOptionalService(ctx, 'sessionQuery');
    if (!query)
        return false;
    try {
        const env_1 = { stack: [], error: void 0, hasError: false };
        try {
            const observation = __addDisposableResource(env_1, await query.observeSession(SessionId(id), { projectionMode: 'none' }), false);
            return observation.header.id === id;
        }
        catch (e_1) {
            env_1.error = e_1;
            env_1.hasError = true;
        }
        finally {
            __disposeResources(env_1);
        }
    }
    catch {
        return false;
    }
}
export function announceEngineState(ctx, agent, state) {
    try {
        publishEngineHint(agent.session, state);
    }
    catch (error) {
        // The durable row is already committed by the caller, so a hint failure is
        // reported and swallowed here; the catch body must not throw either, or it
        // would turn a stored transition into a failed one.
        ctx.logger?.warn?.('dsh-agy-acp: saved engine state could not publish its session hint', error);
    }
}
export function stateWithTurn(ctx, store, agent) {
    const state = store.stateOf(agent.session);
    const boundary = getOptionalService(ctx, 'agents')?.turnBoundaryOf(agent.session);
    return state.turnStarted || !boundary?.lastTurn ? state : { ...state, turnStarted: true };
}
/** Public refusal for a session the controller could not resolve. */
function refusalFor(code) {
    if (code === 'session/not-found')
        return { status: 404, error: 'Session is not available.' };
    if (code === 'session/agent-busy' || code === 'session/writer-held') {
        return { status: 409, error: 'Session is busy with another writer.' };
    }
    return { status: 503, error: 'Session is not available.' };
}
/**
 * Resolve the requested choice: an explicit input wins, then the session's own
 * family state, then the remembered family default. An omitted effort follows
 * the session only while it keeps the same model.
 */
function pickChoice(input, base, remembered) {
    const provider = input.provider ?? base.provider ?? remembered?.provider;
    const model = input.model ?? base.model ?? remembered?.model;
    const inherited = model === base.model ? base.reasoningEffort
        : model === remembered?.model ? remembered?.reasoningEffort : undefined;
    const reasoningEffort = input.reasoningEffort === null ? undefined : input.reasoningEffort ?? inherited;
    return { provider, model, reasoningEffort };
}
function sameState(left, right) {
    return left.family === right.family && left.turnStarted === right.turnStarted
        && left.provider === right.provider && left.model === right.model
        && left.reasoningEffort === right.reasoningEffort;
}
/** Whether the request asks for anything the first-turn lock already fixed. */
function disagrees(current, input) {
    if (input.provider !== undefined && input.provider !== current.provider)
        return true;
    if (input.model !== undefined && input.model !== current.model)
        return true;
    if (input.reasoningEffort === null)
        return current.reasoningEffort !== undefined;
    return input.reasoningEffort !== undefined && input.reasoningEffort !== current.reasoningEffort;
}
/**
 * Reject an AGY choice the running agent does not advertise. An unpublished
 * catalog cannot contradict a choice, which stays a desired selection enforced
 * at turn admission instead of a fake acknowledgement.
 */
function invalidAgyChoice(models, choice) {
    if (choice.model === undefined || models.length === 0)
        return undefined;
    const model = models.find(candidate => candidate.id === choice.model);
    if (!model)
        return { status: 400, error: 'Choose a model the running AGY agent advertises.' };
    if (choice.reasoningEffort !== undefined && model.efforts.length > 0
        && !model.efforts.some(effort => effort.id === choice.reasoningEffort)) {
        return { status: 400, error: 'Choose a reasoning effort that AGY model advertises.' };
    }
    return undefined;
}
/**
 * The link that owns a mapped ACP session, never a process-wide fallback. A
 * saved id only addresses the process (link identity) that created it, so a replaced
 * link is no live peer for this mapping.
 */
function liveLink(pool, record) {
    if (!record?.acpSessionId || record.linkIdentity === undefined || typeof pool?.currentLink !== 'function')
        return undefined;
    const link = pool.currentLink();
    if (link === undefined || link.closed)
        return undefined;
    return record.linkIdentity === link.identity ? link : undefined;
}
function readStored(store, id) {
    try {
        return store.readEngine(id);
    }
    catch {
        return undefined;
    }
}
function readAgentSelection(agent) {
    try {
        const current = agent.model.current();
        return current ? { provider: current.provider, model: current.model, reasoningEffort: current.reasoningEffort } : {};
    }
    catch {
        return {};
    }
}
function toSelection(choice) {
    return {
        provider: choice.provider,
        model: choice.model,
        ...(choice.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: brandString(choice.reasoningEffort) }),
    };
}
/** Undo an already-recorded native selection after the durable row refused it. */
function restoreAgentSelection(agent, previous) {
    if (previous.provider === undefined || previous.model === undefined)
        return;
    try {
        agent.model.select(toSelection({
            provider: previous.provider,
            model: previous.model,
            ...(previous.reasoningEffort === undefined ? {} : { reasoningEffort: previous.reasoningEffort }),
        }));
    }
    catch {
        // The compensating write is best effort; the refused row stays the authority.
    }
}
function recordDefaults(ports, choice) {
    if (choice.provider === undefined || choice.model === undefined)
        return;
    try {
        ports.defaults.record({
            provider: choice.provider,
            model: choice.model,
            ...(choice.reasoningEffort === undefined ? {} : { reasoningEffort: choice.reasoningEffort }),
        });
    }
    catch {
        // A sticky-default write must never undo a committed engine change.
    }
}
/** Publish the DSH-wide default only after the session transition committed. */
async function saveOfficialDefault(ctx, choice) {
    const service = getOptionalService(ctx, 'agentDefaultModel');
    if (typeof service?.saveSelection !== 'function')
        return;
    try {
        await service.saveSelection({
            provider: choice.provider,
            model: choice.model,
            ...(choice.reasoningEffort === undefined ? {} : { reasoningEffort: choice.reasoningEffort }),
        });
    }
    catch {
        ctx.logger?.warn?.('dsh-agy-acp: the DSH default model was not saved after an engine change');
    }
}
/** Push one live AGY choice while remembering every value a rollback must restore. */
async function pushAgyChoice(link, record, current, choice) {
    const previous = {
        provider: AGY_PROVIDER_ID,
        model: record.currentModel ?? current.model,
        reasoningEffort: record.currentEffort ?? current.reasoningEffort,
    };
    const steps = [];
    const rollback = async () => {
        for (const step of steps.splice(0).reverse()) {
            if (step.previousValue === undefined)
                continue;
            await link.setConfigOption(record.acpSessionId, step.optionId, step.previousValue).catch(() => { });
        }
    };
    const push = async (optionId, value, prior) => {
        if (optionId === null)
            throw new MissingAgyOption();
        await link.setConfigOption(record.acpSessionId, optionId, value);
        steps.push({ optionId, previousValue: prior });
    };
    try {
        if (choice.model !== undefined && choice.model !== previous.model) {
            await push(link.catalog.modelOptionId, choice.model, previous.model);
        }
        if (choice.reasoningEffort !== undefined && choice.reasoningEffort !== previous.reasoningEffort) {
            await push(link.catalog.thoughtOptionId, choice.reasoningEffort, previous.reasoningEffort);
        }
    }
    catch (error) {
        // A rejected or unsupported push is undone before any durable write can claim it.
        await rollback();
        return error instanceof MissingAgyOption
            ? { status: 503, error: 'The live AGY session advertises no option for that choice.' }
            : { status: 409, error: 'The live AGY session rejected the model change.' };
    }
    return { rollback, applied: steps.length };
}
/**
 * Keep the ACP mapping's model cache equal to what the live peer accepted.
 *
 * The mapping row also owns the link identity and the sync progress, so the
 * read-modify-write runs inside the session's store lane: a watermark committed
 * by the turn must never be dropped by this cache update.
 */
async function rememberMapping(store, id, record, choice, clearEffort = false) {
    try {
        await store.serialize(id, async () => {
            const latest = store.get(id) ?? record;
            const { currentEffort: _dropped, ...withoutEffort } = latest;
            const base = clearEffort ? withoutEffort : latest;
            await store.set(id, {
                ...base,
                ...(choice.model === undefined ? {} : { currentModel: choice.model }),
                ...(choice.reasoningEffort === undefined ? {} : { currentEffort: choice.reasoningEffort }),
            });
        });
    }
    catch {
        // The live peer already carries the choice; the mapping row is only a cache.
    }
}
/**
 * AGY transition: validate against the advertised catalog, rewrite a live peer
 * first, then commit the durable row. A session without a live peer is admitted
 * as a desired choice enforced at turn admission, never acknowledged as applied.
 */
async function applyAgy(ctx, store, id, input, current, ports, agent) {
    const record = store.get(id);
    const link = liveLink(ports.pool, record);
    const models = link?.catalog.models ?? [];
    const base = current.family === AGY_PROVIDER_ID
        ? { provider: current.provider, model: current.model, reasoningEffort: current.reasoningEffort }
        : {};
    // The engine itself owns the AGY route, so an admitted choice always names it.
    const choice = { ...pickChoice(input, base, ports.defaults.getAgyDefault()), provider: AGY_PROVIDER_ID };
    const invalid = invalidAgyChoice(models, choice);
    if (invalid)
        return invalid;
    const next = {
        family: AGY_PROVIDER_ID,
        turnStarted: current.turnStarted,
        provider: AGY_PROVIDER_ID,
        ...(choice.model === undefined ? {} : { model: choice.model }),
        ...(choice.reasoningEffort === undefined ? {} : { reasoningEffort: choice.reasoningEffort }),
    };
    const pushed = link !== undefined && record !== undefined
        ? await pushAgyChoice(link, record, current, choice)
        : undefined;
    if (pushed !== undefined && 'status' in pushed)
        return pushed;
    const stored = readStored(store, id);
    try {
        await store.saveEngine(agent.session, next);
    }
    catch (error) {
        // The row refused the choice, so the live peer must not keep it either.
        await pushed?.rollback();
        throw error;
    }
    if (stored === undefined || !sameState(stored, next))
        announceEngineState(ctx, agent, next);
    recordDefaults(ports, choice);
    const clearEffort = input.reasoningEffort === null;
    const peerMatches = link !== undefined && record !== undefined && pushed !== undefined && !clearEffort;
    if (link !== undefined && record !== undefined && (clearEffort || (pushed !== undefined && pushed.applied > 0))) {
        await rememberMapping(store, id, record, choice, clearEffort);
    }
    return { status: 200, applied: peerMatches ? 'live' : 'deferred' };
}
/**
 * Native DSH transition: one lock-owned provider/model/effort choice. The catalog
 * validates it, `agent.model.select` records it, a refused durable row is
 * compensated, and the DSH-wide default follows only a committed transition.
 * The RPC `selectModel` gate is deliberately not called here: it holds the same
 * session lane this transition already owns.
 */
async function applyDsh(ctx, store, id, input, current, ports, agent) {
    const live = readAgentSelection(agent);
    const dshLive = live.provider !== undefined && familyOfProvider(live.provider) === 'dsh' ? live : {};
    const base = current.family === 'dsh'
        ? {
            provider: current.provider ?? dshLive.provider,
            model: current.model ?? dshLive.model,
            reasoningEffort: current.reasoningEffort ?? dshLive.reasoningEffort,
        }
        : dshLive;
    const choice = pickChoice(input, base, ports.defaults.getDshDefault());
    if (choice.provider === undefined || choice.model === undefined) {
        return { status: 400, error: 'Select the DSH model before switching the engine.' };
    }
    const resolved = { provider: choice.provider, model: choice.model, reasoningEffort: choice.reasoningEffort };
    if (familyOfProvider(resolved.provider) !== 'dsh') {
        return { status: 400, error: 'The provider does not belong to the DSH engine.' };
    }
    const catalog = getOptionalService(ctx, 'llm');
    if (typeof catalog?.isModelInCatalog !== 'function') {
        return { status: 503, error: 'The DSH model catalog is unavailable.' };
    }
    let available;
    try {
        available = await catalog.isModelInCatalog(resolved.provider, resolved.model);
    }
    catch {
        return { status: 503, error: 'The DSH model catalog is unavailable.' };
    }
    if (!available)
        return { status: 400, error: 'Choose a model the DSH catalog advertises.' };
    if (typeof catalog.resolveCallConfig !== 'function') {
        return { status: 503, error: 'The DSH model catalog is unavailable.' };
    }
    try {
        await catalog.resolveCallConfig(resolved);
    }
    catch {
        return { status: 400, error: 'The DSH model adapter cannot call that provider, model, and effort.' };
    }
    const next = {
        family: 'dsh',
        turnStarted: current.turnStarted,
        provider: resolved.provider,
        model: resolved.model,
        ...(resolved.reasoningEffort === undefined ? {} : { reasoningEffort: resolved.reasoningEffort }),
    };
    agent.model.select(toSelection(resolved));
    const stored = readStored(store, id);
    try {
        await store.saveEngine(agent.session, next);
    }
    catch (error) {
        restoreAgentSelection(agent, live);
        throw error;
    }
    if (stored === undefined || !sameState(stored, next))
        announceEngineState(ctx, agent, next);
    recordDefaults(ports, resolved);
    await saveOfficialDefault(ctx, resolved);
    return { status: 200, applied: 'live' };
}
function isTurnActive(ports, agent) {
    try {
        return ports.isActive(agent) === true;
    }
    catch {
        return true;
    }
}
/** Resolve the session, apply both locks, and hand the request to its family. */
async function transition(ctx, store, id, input, strict, ports, controller) {
    let agent;
    try {
        const found = await controller.resolveAgent(SessionId(id));
        if (!('agent' in found))
            return refusalFor(found.error?.code);
        agent = found.agent;
    }
    catch {
        return { status: 404, error: 'Session is not available.' };
    }
    const current = stateWithTurn(ctx, store, agent);
    if (agent.status === 'running' || isTurnActive(ports, agent)) {
        return { status: 409, error: 'The session is running; change the engine outside a turn.' };
    }
    if (current.turnStarted && input.engine !== current.family) {
        return { status: 409, error: 'The session engine is locked after the first turn.' };
    }
    if (current.turnStarted && strict && disagrees(current, input)) {
        return { status: 409, error: 'The session is strictly locked to its first-turn model.' };
    }
    return input.engine === AGY_PROVIDER_ID
        ? applyAgy(ctx, store, id, input, current, ports, agent)
        : applyDsh(ctx, store, id, input, current, ports, agent);
}
/**
 * Change one session's engine. The store lane is the explicit lock: a competing
 * change is refused rather than queued, and the running-turn check inside the
 * lane keeps a native or ACP turn from racing the durable write.
 */
export async function changeEngine(ctx, store, id, input, strict, ports) {
    if (!store.engineReady)
        return { status: 503, error: 'Engine state is unavailable.' };
    const controller = getOptionalService(ctx, 'sessionController');
    if (typeof controller?.resolveAgent !== 'function') {
        return { status: 503, error: 'Session controller is unavailable.' };
    }
    if (input.provider !== undefined && familyOfProvider(input.provider) !== input.engine) {
        return { status: 400, error: 'The provider does not belong to the requested engine.' };
    }
    try {
        return await store.mutateEngine(id, () => transition(ctx, store, id, input, strict, ports, controller));
    }
    catch (error) {
        return error instanceof IncompatibleEngineHistory
            ? { status: 409, error: 'The session engine is changing, running, or locked.' }
            : { status: 503, error: 'Engine state could not be committed.' };
    }
}
//# sourceMappingURL=engine-control.js.map