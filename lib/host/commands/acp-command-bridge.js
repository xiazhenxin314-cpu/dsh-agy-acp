import { brandString } from '@deepseek-ai/dsh-brand';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { getOptionalService } from '../service-lookup.js';
import { ENGINE_HINT_TYPES, appendPlanModeEvent, applyAcpSessionMode, clearSessionCommandState, getSessionDesiredAcpMode, isAgentOnAgy, resolveActiveLinkAndSession, } from './command-helpers.js';
import { installAgySkillCatalogIsolation } from './skill-catalog.js';
export { clearSessionCommandState, getSessionDesiredAcpMode, mapAgyCommandsToSkillEntries, setSessionDesiredAcpMode, } from './command-helpers.js';
export function installAcpCommandBridge(deps) {
    const { ctx, config, pool, sessionStore, observedAgySessions } = deps;
    const mountedByAgent = new Map();
    const agentLookup = new Map();
    const disposers = [];
    const unmountCommands = (agentId) => {
        const off = mountedByAgent.get(agentId);
        if (!off)
            return;
        mountedByAgent.delete(agentId);
        try {
            off();
        }
        catch {
            // ignore
        }
    };
    const syncAgentCommands = (agent) => {
        if (!isAgentOnAgy(agent, sessionStore)) {
            unmountCommands(agent.id);
            return;
        }
        if (mountedByAgent.has(agent.id))
            return;
        const mount = mountAgentCommands(agent);
        if (mount)
            mountedByAgent.set(agent.id, mount);
    };
    const mountAgentCommands = (agent) => {
        // Inject `commands` on `agent.ctx` so registrations belong to this agent's ScopedLayer!
        const injectFn = agent.ctx.inject;
        if (typeof injectFn === 'function') {
            let registration;
            const scope = injectFn.call(agent.ctx, ['commands'], (cmdCtx) => {
                const commands = getOptionalService(cmdCtx, 'commands');
                if (!commands || typeof commands.register !== 'function')
                    return;
                registration = registerScopedCommands(cmdCtx, commands);
            });
            if (!registration?.ok) {
                try {
                    scope?.dispose?.();
                }
                catch {
                    // ignore
                }
                ctx.logger.warn(`dsh-agy-acp: AGY commands were not mounted for ${agent.id}; the next engine hint retries`);
                return undefined;
            }
            return () => {
                try {
                    scope?.dispose?.();
                }
                catch {
                    // ignore
                }
            };
        }
        const commands = getOptionalService(agent.ctx, 'commands');
        if (!commands || typeof commands.register !== 'function')
            return undefined;
        const { ok, disposers } = registerScopedCommands(agent.ctx, commands);
        if (!ok) {
            ctx.logger.warn(`dsh-agy-acp: AGY commands were not mounted for ${agent.id}; the next engine hint retries`);
            return undefined;
        }
        return () => {
            for (const off of [...disposers].reverse()) {
                try {
                    off();
                }
                catch {
                    // ignore
                }
            }
        };
    };
    const applyMode = async (agent, mode, turbo, signal, announcePlanMode = true) => {
        const outcome = await applyAcpSessionMode({
            pool,
            sessionStore,
            agent,
            mode,
            ...(turbo === undefined ? {} : { turbo }),
            ...(signal === undefined ? {} : { signal }),
            log: (message) => ctx.logger.warn(message),
        });
        if (announcePlanMode) {
            appendPlanModeEvent(agent, mode === 'plan' && outcome.status !== 'rejected' && outcome.status !== 'family-changed');
        }
        return outcome;
    };
    /** Success wording must never claim a mode Antigravity did not acknowledge. */
    const describeMode = (outcome, applied, deferred) => {
        if (outcome.status === 'rejected') {
            return {
                kind: 'error',
                text: `Antigravity did not confirm the mode change (${outcome.error ?? 'rejected'}); nothing was applied.`,
            };
        }
        if (outcome.status === 'family-changed') {
            return { kind: 'error', text: 'This session is not bound to the Antigravity engine.' };
        }
        return outcome.status === 'confirmed'
            ? { kind: 'success', text: applied }
            : { kind: 'success', text: `${deferred} It applies when the Antigravity session opens.` };
    };
    /** Delivery is host-owned: AGY sessions must never be driven through followup/steer. */
    const admitUserMessage = async (agent, message, signal) => {
        try {
            await deps.admitAcpMessage(agent, message, signal);
            return undefined;
        }
        catch (error) {
            return error instanceof Error ? error.message : String(error);
        }
    };
    const registerScopedCommands = (cmdCtx, commands) => {
        const regDisposers = [];
        let ok = true;
        const registerOne = (def) => {
            try {
                const off = commands.register(def);
                regDisposers.push(off);
                cmdCtx.effect?.(() => off, `dsh-agy-acp: command /${def.name}`);
            }
            catch (err) {
                ok = false;
                ctx.logger.warn(`dsh-agy-acp: failed to register scoped /${def.name}: ${err instanceof Error ? err.message : String(err)}`);
            }
        };
        // 1. Shadow /plan -> ACP session mode ('plan' / 'default') + DSH `plan/mode` event.
        //    A forwarded task is admitted by the host, never queued through agent.followup.
        registerOne({
            definitionId: brandString('@deepseek-ai/dsh-plan-mode'),
            name: 'plan',
            description: 'Enter or leave Antigravity Plan mode',
            input: { hint: '[off|message]', attachments: true },
            handler: async ({ agent, rawInput, attachments, signal }) => {
                const trimmed = rawInput.trim();
                const lower = trimmed.toLowerCase();
                if (lower === 'off' && attachments.length > 0) {
                    return { kind: 'error', text: 'Attachments cannot accompany /plan off.' };
                }
                if (lower === 'off') {
                    const outcome = await applyMode(agent, 'default', undefined, signal);
                    return describeMode(outcome, 'Antigravity Plan mode off (default mode).', 'Antigravity Plan mode off requested.');
                }
                const outcome = await applyMode(agent, 'plan', undefined, signal);
                if (outcome.status === 'rejected' || outcome.status === 'family-changed') {
                    // A refused mode never carries the task: nothing was applied.
                    return describeMode(outcome, '', '');
                }
                if ((trimmed !== '' && lower !== 'on') || attachments.length > 0) {
                    const failure = await admitUserMessage(agent, createUserMessage({
                        content: [
                            ...attachments,
                            ...(trimmed === '' || lower === 'on' ? [] : [{ type: 'text', text: trimmed }]),
                        ],
                        source: { kind: 'user' },
                    }), signal);
                    if (failure) {
                        return { kind: 'error', text: `Antigravity did not accept the plan request: ${failure}` };
                    }
                }
                return describeMode(outcome, 'Antigravity Plan mode on (read-only planning). Use /plan off to leave.', 'Antigravity Plan mode requested.');
            },
        });
        // 2. Shadow /goal -> host admission of the native Antigravity /goal line
        registerOne({
            definitionId: brandString('@deepseek-ai/dsh-command-goal'),
            name: 'goal',
            description: 'Forward /goal directly to Antigravity native goal runner',
            input: { hint: '<objective>', attachments: true },
            handler: async ({ agent, rawInput, attachments, signal }) => {
                if (!isAgentOnAgy(agent, sessionStore)) {
                    return { kind: 'error', text: 'This session is not bound to the Antigravity engine.' };
                }
                const trimmed = rawInput.trim();
                if (!trimmed && attachments.length === 0) {
                    return {
                        kind: 'error',
                        text: 'Usage: /goal <objective> (sent directly to Antigravity native /goal).',
                    };
                }
                const promptLine = trimmed ? `/goal ${trimmed}` : '/goal';
                const failure = await admitUserMessage(agent, createUserMessage({
                    content: [
                        ...attachments,
                        { type: 'text', text: promptLine },
                    ],
                    source: { kind: 'user' },
                }), signal);
                if (failure) {
                    return { kind: 'error', text: `Antigravity did not accept the goal request: ${failure}` };
                }
                return {
                    kind: 'success',
                    text: `Forwarded to Antigravity native ${promptLine}`,
                };
            },
        });
        // 3. Shadow /permission -> default | accept-edits | plan | turbo (plus DSH presets)
        registerOne({
            definitionId: brandString('@deepseek-ai/dsh-permission-presets'),
            name: 'permission',
            description: 'Switch Antigravity permission mode (default, accept-edits, plan, turbo)',
            input: { hint: '<default|accept-edits|plan|turbo>' },
            handler: async ({ agent, rawInput, signal }) => {
                const arg = rawInput.trim().toLowerCase();
                if (!arg) {
                    // Report the owning link's acknowledged mode, never a process-global one.
                    const { link, acpSessionId } = await resolveActiveLinkAndSession(pool, sessionStore, agent.id);
                    const liveMode = link && acpSessionId
                        ? link.getSessionMode(acpSessionId)
                        : getSessionDesiredAcpMode(agent.id, agent, config);
                    return {
                        kind: 'success',
                        text: `Antigravity permission mode: ${liveMode} (available: default, accept-edits, plan, turbo)`,
                    };
                }
                const presetsSvc = getOptionalService(ctx, 'permissionPresets');
                if (arg === 'turbo' || arg === 'danger-full-access') {
                    if (presetsSvc?.names?.includes('danger-full-access')) {
                        try {
                            presetsSvc.set?.(agent.session, 'danger-full-access');
                        }
                        catch {
                            // ignore if projection not ready
                        }
                    }
                    const outcome = await applyMode(agent, 'accept-edits', true, signal);
                    return describeMode(outcome, 'Antigravity Turbo mode enabled (accept-edits + auto-approve; system denylist still enforced).', 'Antigravity Turbo mode requested (accept-edits + auto-approve).');
                }
                if (arg === 'default' || arg === 'workspace-write') {
                    if (presetsSvc?.names?.includes('workspace-write')) {
                        try {
                            presetsSvc.set?.(agent.session, 'workspace-write');
                        }
                        catch {
                            // ignore
                        }
                    }
                    const outcome = await applyMode(agent, 'default', false, signal);
                    return describeMode(outcome, 'Antigravity permission set to default (ask on approval).', 'Antigravity permission requested: default (ask on approval).');
                }
                if (arg === 'accept-edits') {
                    if (presetsSvc?.names?.includes('workspace-write')) {
                        try {
                            presetsSvc.set?.(agent.session, 'workspace-write');
                        }
                        catch {
                            // ignore
                        }
                    }
                    const outcome = await applyMode(agent, 'accept-edits', false, signal);
                    return describeMode(outcome, 'Antigravity permission set to accept-edits (edits auto-approved; commands ask).', 'Antigravity permission requested: accept-edits.');
                }
                if (arg === 'plan' || arg === 'read-only') {
                    const outcome = await applyMode(agent, 'plan', false, signal);
                    return describeMode(outcome, 'Antigravity permission set to plan (read-only planning).', 'Antigravity permission requested: plan.');
                }
                if (presetsSvc?.names?.includes(arg) && typeof presetsSvc.resolve === 'function') {
                    try {
                        const spec = presetsSvc.resolve(arg);
                        presetsSvc.set?.(agent.session, arg);
                        if (spec.sandbox === 'danger-full-access' && spec.approval === 'never') {
                            const outcome = await applyMode(agent, 'accept-edits', true, signal);
                            return describeMode(outcome, `Antigravity permission preset "${arg}" (turbo auto-approve)`, `Antigravity permission preset "${arg}" requested (turbo auto-approve)`);
                        }
                        if (spec.sandbox === 'read-only') {
                            const outcome = await applyMode(agent, 'plan', false, signal);
                            return describeMode(outcome, `Antigravity permission preset "${arg}" (plan mode)`, `Antigravity permission preset "${arg}" requested (plan mode)`);
                        }
                        const outcome = await applyMode(agent, 'default', false, signal);
                        return describeMode(outcome, `Antigravity permission preset "${arg}" (default ask)`, `Antigravity permission preset "${arg}" requested (default ask)`);
                    }
                    catch (err) {
                        return { kind: 'error', text: err instanceof Error ? err.message : String(err) };
                    }
                }
                return {
                    kind: 'error',
                    text: `Unknown permission mode "${arg}". Available: default, accept-edits, plan, turbo.`,
                };
            },
        });
        return { ok, disposers: regDisposers };
    };
    // An engine-family hint is the mount/unmount trigger; the durable store still decides the family.
    // A Composer permission change is applied through the same acknowledged-mode path as /permission.
    disposers.push(ctx.on('session/event', (session, event) => {
        const evtType = event.type;
        const agent = agentLookup.get(session.id);
        if (ENGINE_HINT_TYPES.has(evtType)) {
            if (!agent)
                return;
            syncAgentCommands(agent);
            if (!isAgentOnAgy(agent, sessionStore)) {
                // A family change (including a rollback) leaves no stale mode intent or Turbo behind.
                clearSessionCommandState(agent.id);
            }
            return;
        }
        if (evtType === 'model/selection') {
            if (agent)
                syncAgentCommands(agent);
            return;
        }
        if (evtType === 'permission/preset' || evtType === 'sandbox/mode' || evtType === 'approval/policy') {
            if (!agent || !isAgentOnAgy(agent, sessionStore))
                return;
            const snapshotEvents = session.snapshotEvents;
            if (typeof snapshotEvents !== 'function')
                return;
            let sandbox;
            let approval;
            let preset;
            for (const evt of snapshotEvents.call(session)) {
                if (evt.type === 'sandbox/mode')
                    sandbox = evt.data?.mode;
                else if (evt.type === 'approval/policy')
                    approval = evt.data?.policy;
                else if (evt.type === 'permission/preset')
                    preset = evt.data?.preset;
            }
            // plan/mode is owned by the plan-mode command path, so these syncs stay silent.
            if (sandbox === 'danger-full-access' && approval === 'never') {
                void applyMode(agent, 'accept-edits', true, undefined, false);
            }
            else if (sandbox === 'read-only') {
                void applyMode(agent, 'plan', false, undefined, false);
            }
            else if (sandbox === 'workspace-write' || preset === 'workspace-write') {
                void applyMode(agent, 'default', false, undefined, false);
            }
        }
    }));
    disposers.push(ctx.on('agent/created', ({ agent }) => {
        agentLookup.set(agent.id, agent);
        syncAgentCommands(agent);
        return undefined;
    }));
    disposers.push(ctx.on('agent/disposed', ({ agent }) => {
        agentLookup.delete(agent.id);
        unmountCommands(agent.id);
        clearSessionCommandState(agent.id);
    }));
    const agentsSvc = getOptionalService(ctx, 'agents');
    for (const existing of agentsSvc?.list?.() ?? []) {
        agentLookup.set(existing.id, existing);
        syncAgentCommands(existing);
    }
    const disposeCatalogIsolation = installAgySkillCatalogIsolation({ ctx, pool, sessionStore, observedAgySessions });
    if (disposeCatalogIsolation)
        disposers.push(disposeCatalogIsolation);
    return () => {
        for (const d of disposers.splice(0).reverse()) {
            try {
                d();
            }
            catch {
                // ignore
            }
        }
        for (const off of mountedByAgent.values()) {
            try {
                off();
            }
            catch {
                // ignore
            }
        }
        mountedByAgent.clear();
        agentLookup.clear();
    };
}
//# sourceMappingURL=acp-command-bridge.js.map