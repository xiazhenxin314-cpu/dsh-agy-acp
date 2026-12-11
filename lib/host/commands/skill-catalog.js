import { getOptionalService } from '../service-lookup.js';
import { isAgentOnAgy, readDurableEngine, } from './command-helpers.js';
/** Live agent for a session id, from either the command bridge or the host registry. */
function liveAgent(ctx, sessionId) {
    return getOptionalService(ctx, 'agents')?.get?.(sessionId);
}
let warnedUnreadyEngine = false;
function warnUnreadyEngine(deps) {
    if (warnedUnreadyEngine)
        return;
    warnedUnreadyEngine = true;
    try {
        deps.ctx.logger.warn('dsh-agy-acp: engine state was not ready; using the projection hint for skill isolation');
    }
    catch {
        // A logging failure must not change the catalog decision.
    }
}
/**
 * Whether this session belongs to the AGY engine. Resolution order: unready table
 * -> live agent (`stateOf`) -> durable engine row -> observed projection hint ->
 * DSH default. The DSH default mirrors `AcpSessionStore.stateOf`: a session with
 * no row and no readable hint is a brand-new DSH session, so it keeps DSH's own
 * skills. An unready engine table answers for neither a live nor a cold session,
 * so it is checked first: the projection hint answers and the unreadable state is
 * warned about once, whichever branch would otherwise have run.
 */
export function isAgySessionId(deps, sessionId) {
    if (!deps.sessionStore.engineReady) {
        warnUnreadyEngine(deps);
        return deps.observedAgySessions.has(sessionId);
    }
    const live = liveAgent(deps.ctx, sessionId);
    if (live)
        return isAgentOnAgy(live, deps.sessionStore);
    const durable = readDurableEngine(deps.sessionStore, sessionId);
    if (durable)
        return durable.family === 'agy-acp';
    return deps.observedAgySessions.has(sessionId);
}
/**
 * Wraps `ctx.sessionSkillCatalog.list` so AGY sessions return an empty DSH
 * skill catalog (served separately by `@xiaoxia/dsh-agy-acp`'s `/` source)
 * while every other session delegates untouched.
 */
export function installAgySkillCatalogIsolation(deps) {
    const { ctx } = deps;
    const inject = ctx.inject;
    if (typeof inject !== 'function')
        return undefined;
    let disposeWrapper;
    const scope = inject.call(ctx, ['sessionSkillCatalog'], (scopedCtx) => {
        const catalog = getOptionalService(scopedCtx, 'sessionSkillCatalog');
        if (!catalog || typeof catalog.list !== 'function')
            return;
        const originalList = catalog.list;
        const wrappedList = async function (request, signal) {
            const sessionId = typeof request?.sessionId === 'string' ? request.sessionId : '';
            if (sessionId && isAgySessionId(deps, sessionId)) {
                return { skills: [] };
            }
            return originalList.call(this, request, signal);
        };
        catalog.list = wrappedList;
        const restore = () => {
            if (catalog.list === wrappedList)
                catalog.list = originalList;
        };
        scopedCtx.effect(() => () => restore(), 'dsh-agy-acp: sessionSkillCatalog wrapper');
        disposeWrapper = restore;
    });
    return () => {
        disposeWrapper?.();
        try {
            scope?.dispose?.();
        }
        catch {
            // ignore
        }
    };
}
//# sourceMappingURL=skill-catalog.js.map