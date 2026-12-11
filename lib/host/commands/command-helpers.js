import { ACP_SESSION_MODES, AGY_ENGINE_EVENT_TYPE, DSH_COMMAND_GROUP_NAMES, } from '../../shared/constants.js';
import { getLatestAcpCommands } from '../acp/agent-link.js';
import { clearSessionTurboAutoApprove, setSessionTurboAutoApprove, } from '../approval/permission-bridge.js';
import { ENGINE_RECORD } from '../gate/engine-state.js';
export { DSH_COMMAND_GROUP_NAMES };
/** Session events that publish an engine family hint; the durable store stays authoritative. */
export const ENGINE_HINT_TYPES = new Set([ENGINE_RECORD, AGY_ENGINE_EVENT_TYPE]);
const perSessionDesiredMode = new Map();
export function setSessionDesiredAcpMode(dshSessionId, mode) {
    if (!dshSessionId)
        return;
    perSessionDesiredMode.set(dshSessionId, mode);
}
export function clearSessionDesiredAcpMode(dshSessionId) {
    if (!dshSessionId)
        return;
    perSessionDesiredMode.delete(dshSessionId);
}
export function getSessionDesiredAcpMode(dshSessionId, agent, config) {
    if (dshSessionId && perSessionDesiredMode.has(dshSessionId)) {
        return perSessionDesiredMode.get(dshSessionId);
    }
    // Infer from DSH session events (`plan/mode`, `sandbox/mode`, `approval/policy`) if present.
    const snapshotEvents = agent?.session?.snapshotEvents;
    if (typeof snapshotEvents === 'function') {
        try {
            let planActive = false;
            let sandbox;
            let approval;
            for (const evt of snapshotEvents.call(agent.session)) {
                if (evt.type === 'plan/mode')
                    planActive = Boolean(evt.data?.active);
                else if (evt.type === 'sandbox/mode')
                    sandbox = evt.data?.mode;
                else if (evt.type === 'approval/policy')
                    approval = evt.data?.policy;
            }
            if (planActive)
                return 'plan';
            if (sandbox === 'read-only')
                return 'plan';
            if (sandbox === 'danger-full-access' && approval === 'never')
                return 'accept-edits';
            if (sandbox === 'workspace-write' && approval === 'ask')
                return 'default';
        }
        catch {
            // ignore snapshot failure
        }
    }
    const fallback = config?.acpPermissionMode?.get?.();
    if (fallback && ACP_SESSION_MODES.includes(fallback)) {
        return fallback;
    }
    return config?.turboAutoApprove?.get?.() ? 'accept-edits' : 'default';
}
export function clearSessionCommandState(dshSessionId) {
    perSessionDesiredMode.delete(dshSessionId);
    clearSessionTurboAutoApprove(dshSessionId);
}
export function appendPlanModeEvent(agent, active) {
    const session = agent.session;
    if (typeof session.append !== 'function')
        return;
    try {
        let current = false;
        if (typeof session.snapshotEvents === 'function') {
            for (const evt of session.snapshotEvents()) {
                if (evt.type === 'plan/mode')
                    current = Boolean(evt.data?.active);
            }
        }
        if (current !== active) {
            session.append('plan/mode', { active });
        }
    }
    catch {
        // Ignore if session is detached or read-only in unit tests.
    }
}
/**
 * Engine family of a live session. AcpSessionStore.stateOf is the single
 * authoritative source: model selection, the UI projection, and process-global
 * caches are never consulted, so a stale preference cannot re-admit AGY commands.
 */
export function readSessionEngine(sessionStore, session) {
    try {
        return sessionStore.stateOf(session);
    }
    catch {
        return undefined;
    }
}
/** Durable (cold, not-yet-live) engine row; undefined when the store cannot answer. */
export function readDurableEngine(sessionStore, dshSessionId) {
    if (!dshSessionId || !sessionStore.engineReady)
        return undefined;
    try {
        return sessionStore.readEngine(dshSessionId);
    }
    catch {
        return undefined;
    }
}
export function isAgentOnAgy(agent, sessionStore) {
    return readSessionEngine(sessionStore, agent.session)?.family === 'agy-acp';
}
/** Commands/skills for one session: the owning link's live list, else the pre-link preview. */
export function resolveSessionCommands(pool, sessionStore, dshSessionId) {
    const record = sessionStore.get(dshSessionId);
    const link = pool.currentLink();
    if (record?.acpSessionId && link) {
        if (record.linkIdentity === undefined || record.linkIdentity === link.identity) {
            return link.getSessionCommands(record.acpSessionId);
        }
        return link.getCachedAvailableCommands();
    }
    if (link?.hasCachedAvailableCommands()) {
        return link.getCachedAvailableCommands();
    }
    return getLatestAcpCommands();
}
export function filterAgySkillCommands(commands) {
    return commands.filter((cmd) => !DSH_COMMAND_GROUP_NAMES.has(cmd.name));
}
/**
 * Mapping plus the owning pool link only: the process-global last-active link and
 * implicit link creation are deliberately unused, so a command can never mutate
 * another session's engine. A link whose identity is not the one the durable record
 * names does not own this ACP session, so it is treated exactly like no live link.
 */
export async function resolveActiveLinkAndSession(pool, sessionStore, dshSessionId) {
    const record = sessionStore.get(dshSessionId);
    const link = pool.currentLink();
    if (record?.acpSessionId === undefined || link === undefined || record.linkIdentity !== link.identity) {
        return { link: undefined, acpSessionId: undefined };
    }
    return { link, acpSessionId: record.acpSessionId };
}
export function mapAgyCommandsToSkillEntries(commands) {
    return commands
        .filter((cmd) => !DSH_COMMAND_GROUP_NAMES.has(cmd.name))
        .map((cmd) => ({
        name: cmd.name,
        description: cmd.description || `Antigravity /${cmd.name}`,
        ...(cmd.inputHint ? { whenToUse: cmd.inputHint } : {}),
        modelInvocable: true,
    }));
}
/**
 * Applies one mode to the session's own ACP link and reports what really happened.
 * Turbo is granted only after an acknowledged accept-edits mode, and is cleared
 * immediately on a downgrade, a rejected mode, or an engine-family change.
 */
export async function applyAcpSessionMode(input) {
    const { pool, sessionStore, agent, mode, turbo } = input;
    if (!isAgentOnAgy(agent, sessionStore)) {
        clearSessionCommandState(agent.id);
        return { status: 'family-changed' };
    }
    const previous = perSessionDesiredMode.get(agent.id);
    setSessionDesiredAcpMode(agent.id, mode);
    const { link, acpSessionId } = await resolveActiveLinkAndSession(pool, sessionStore, agent.id);
    if (!link || !acpSessionId) {
        // No owning link yet: the driver applies the desired mode when the session opens.
        if (turbo === true && mode === 'accept-edits')
            setSessionTurboAutoApprove(agent.id, true);
        else
            clearSessionTurboAutoApprove(agent.id);
        return { status: 'deferred' };
    }
    try {
        await link.setSessionMode(acpSessionId, mode, input.signal);
        if (link.getSessionMode(acpSessionId) !== mode) {
            throw new Error(`Antigravity did not acknowledge mode "${mode}".`);
        }
    }
    catch (error) {
        clearSessionTurboAutoApprove(agent.id);
        if (previous)
            perSessionDesiredMode.set(agent.id, previous);
        else
            clearSessionDesiredAcpMode(agent.id);
        const reason = error instanceof Error ? error.message : String(error);
        input.log?.(`dsh-agy-acp: setSessionMode(${mode}) rejected for ${agent.id}: ${reason}`);
        return { status: 'rejected', acpSessionId, error: reason };
    }
    if (turbo === true && mode === 'accept-edits')
        setSessionTurboAutoApprove(agent.id, true);
    else
        clearSessionTurboAutoApprove(agent.id);
    return { status: 'confirmed', acpSessionId };
}
/**
 * The bridge mounts per-agent `/plan`, `/goal`, `/permission` shadows, applies
 * `permission/preset` / `sandbox/mode` / `approval/policy` through the acknowledged
 * mode path, and delegates the skill-catalog isolation to `skill-catalog.ts`.
 */
//# sourceMappingURL=command-helpers.js.map