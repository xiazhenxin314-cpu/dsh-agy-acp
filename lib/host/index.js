import { closeAllActiveAcpLinks } from './acp/agent-link.js';
import { AgyAuthManager } from './acp/auth-manager.js';
import { AgyProcessPool } from './acp/process-pool.js';
import { AcpSessionStore } from './acp/session-store.js';
import { installAcpCompactionInterceptor, } from './adapter/acp-compaction.js';
import { createAgyCompactionTrigger, } from './adapter/compaction-trigger.js';
import { readAgyCompactionBaseline, readAgyHasModelStepAfter } from './acp/conversation-db.js';
import { getSessionDesiredAcpMode, installAcpCommandBridge, } from './commands/acp-command-bridge.js';
import { createAgyCommandDiscovery } from './commands/agy-command-discovery.js';
import { Config } from './config.js';
import { AcpAgentDriver } from './driver/acp-agent-driver.js';
import { installAcpAgentDriver } from './driver/session-controller.js';
import { changeEngine, sessionExists, stateWithTurn } from './gate/engine-control.js';
import { createAgyRuntimeProjectionDefinition, } from './gate/projection.js';
import { FamilyDefaultTracker } from './gate/family-defaults.js';
import { McpBridge } from './mcp/mcp-bridge.js';
import { registerAgyBinResolver } from './provider-state.js';
import { registerAgyWebRoutes } from './routes/api.js';
import { getOptionalService } from './service-lookup.js';
import { getActiveBridgeRuntime } from './bridge-host.js';
import { clearLiveAgyTelemetry, createAgyTelemetryProjectionDefinition, } from './telemetry/projection.js';
import { AgyBrainReader } from './workbench/brain-reader.js';
import { SubagentMirrorManager } from './workbench/subagent-mirror.js';
export { Config };
export const name = 'agy-acp';
/**
 * Intentionally omits `'llm'`: Antigravity ACP runs as an independent ACP Client
 * via `AcpAgentDriver` and NEVER registers as a raw DSH `ctx.llm` model provider.
 */
export const inject = ['agents', 'sessionProjections', 'storageDomain', 'sessionController', 'workspaceRegistry', 'workingDirectory', 'systemPrompt'];
function parsePersistedSelection(raw) {
    if (typeof raw !== 'string' || !raw.trim())
        return null;
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
            return null;
        const obj = parsed;
        if (typeof obj.provider !== 'string' || !obj.provider.trim())
            return null;
        if (typeof obj.model !== 'string' || !obj.model.trim())
            return null;
        const effort = typeof obj.reasoningEffort === 'string' && obj.reasoningEffort.trim()
            ? obj.reasoningEffort.trim()
            : undefined;
        return {
            provider: obj.provider.trim(),
            model: obj.model.trim(),
            ...(effort ? { reasoningEffort: effort } : {}),
        };
    }
    catch {
        return null;
    }
}
export async function apply(ctx, config) {
    const sessionStore = new AcpSessionStore(ctx);
    await sessionStore.init();
    ctx.effect(() => () => sessionStore.close(), 'dsh-agy-acp: durable session state');
    for (const agent of ctx.agents.list()) {
        await sessionStore.hydrateEngine(agent.session).catch(() => {
            ctx.logger.warn('dsh-agy-acp: existing session engine state was not hydrated');
        });
    }
    const brainReader = new AgyBrainReader(sessionStore);
    const subagentMirror = new SubagentMirrorManager(ctx);
    brainReader.setSubagentUpdateListener(({ parentSessionId, item, promptText }) => {
        void subagentMirror.syncSubagent({
            parentSessionId,
            item,
            promptText,
            ...(item.conversationId ? { loadTranscript: () => brainReader.getTranscript(item.conversationId) } : {}),
        });
    });
    let persistQueue = Promise.resolve();
    const defaultsTracker = new FamilyDefaultTracker({
        initialDsh: parsePersistedSelection(config.lastDshSelection?.get?.()),
        initialAgy: parsePersistedSelection(config.lastAgySelection?.get?.()),
        persistSelection: (family, selection) => {
            const json = JSON.stringify(selection);
            const configKey = family === 'agy' ? 'lastAgySelection' : 'lastDshSelection';
            if (family === 'agy')
                config.lastAgySelection?.set?.(json);
            else
                config.lastDshSelection?.set?.(json);
            const editor = getOptionalService(ctx, 'configEditor');
            const entry = ctx.fiber?.entry;
            if (editor && entry !== undefined) {
                persistQueue = persistQueue
                    .then(() => editor.edit(entry, (current) => ({ ...current, [configKey]: json })))
                    .catch(() => { });
            }
        },
    });
    const mcpBridge = new McpBridge({
        log: (msg) => ctx.logger.debug(msg),
    });
    const pool = new AgyProcessPool(ctx, () => config.agyBin, () => { });
    ctx.effect(() => registerAgyBinResolver(() => config.agyBin), 'dsh-agy-acp: shared agyBin resolver');
    const authManager = new AgyAuthManager({
        getAgyBin: () => config.agyBin,
        getRemark: () => config.accountRemark?.get?.() ?? '',
        getPersistedEmail: () => config.accountEmail?.get?.() ?? '',
        persistEmail: (email) => {
            config.accountEmail?.set?.(email);
            const editor = getOptionalService(ctx, 'configEditor');
            const entry = ctx.fiber?.entry;
            if (editor && entry !== undefined) {
                void editor.edit(entry, (current) => ({ ...current, accountEmail: email })).catch(() => { });
            }
        },
        pool,
        logger: ctx.logger,
        recyclePool: async () => {
            await closeAllActiveAcpLinks();
        },
    });
    const disposers = [];
    const observedAgySessions = new Set();
    let disposed = false;
    const getDesiredModeForSession = (sessionId) => {
        const agentsSvc = getOptionalService(ctx, 'agents');
        return getSessionDesiredAcpMode(sessionId, agentsSvc?.get?.(sessionId), config);
    };
    const commandDiscovery = createAgyCommandDiscovery({
        ctx,
        config,
        pool,
        sessionStore,
        observedAgySessions,
        getDesiredModeForSession,
    });
    // Warm binary probe, model discovery & auth cache asynchronously without blocking Fiber activation.
    void pool.probeBinary().then((info) => {
        if (disposed)
            return undefined;
        if (info.installed) {
            void authManager.getStatus().catch(() => { });
            return pool.discoverModels(process.cwd()).then(() => commandDiscovery.captureBaseline(process.cwd()), () => undefined);
        }
        return undefined;
    });
    let projectionHandle;
    let telemetryProjectionHandle;
    const listAgySessionIds = () => sessionStore.listAgyEngineIds();
    const isSessionLocked = (sessionId) => {
        const agentsSvc = getOptionalService(ctx, 'agents');
        const agent = agentsSvc?.get?.(sessionId);
        if (!agent)
            return true;
        try {
            return stateWithTurn(ctx, sessionStore, agent).turnStarted;
        }
        catch {
            return true;
        }
    };
    // The driver reports settlement/occupancy into these hooks; the trigger is created
    // immediately afterwards, so every hook tolerates the (brief) absence of one.
    let compactionTrigger;
    const driver = new AcpAgentDriver({
        ctx,
        pool,
        sessionStore,
        mcpBridge,
        config,
        brainReader,
        defaultsTracker,
        assertCanRun: (agent) => {
            if (agent.session.header.origin === 'subagent' || ctx.workspaceRegistry.archivedSessionIds.includes(agent.id)) {
                throw new Error('This session is not eligible for a standalone ACP turn.');
            }
        },
        compaction: {
            noteTurnStarted: (agent, binding) => { compactionTrigger?.noteTurnStarted(agent, binding); },
            observeOccupancy: (sessionId, usage) => { compactionTrigger?.observeOccupancy(sessionId, usage); },
            noteTurnSettled: async (agent) => { compactionTrigger?.noteTurnSettled(agent); },
            forget: (sessionId) => { compactionTrigger?.forget(sessionId); },
        },
    });
    /** One AGY conversation acquired for DSH's own compaction request. */
    const conversationFor = (agent, link, acpSessionId) => {
        const dataRoot = link.conversationDataRoot;
        const readBaseline = () => (dataRoot === undefined
            ? readAgyCompactionBaseline(acpSessionId)
            : readAgyCompactionBaseline(acpSessionId, { dataRoot }));
        return {
            acpSessionId,
            // Cancellation is ours: the ACP request is never aborted locally, so AGY's
            // own response (or a retirement) decides when the conversation is free.
            prompt: (blocks) => link.prompt(acpSessionId, [...blocks]),
            cancel: () => link.cancel(acpSessionId),
            registerSession: (callbacks) => link.registerSession(acpSessionId, callbacks),
            readCompactionBaseline: readBaseline,
            hasModelStepAfter: (index) => readAgyHasModelStepAfter(acpSessionId, index, dataRoot === undefined ? undefined : { dataRoot }),
            retire: () => driver.retireCompactionBinding(agent, acpSessionId),
            // The conversation belongs to the user's session: compaction never closes it.
            release: () => { },
        };
    };
    const nativeLinkIdentity = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    /**
     * No live binding: only the saved conversation on a native AGY link may be
     * loaded. A new ACP session is never created here, and a bridged (isolated
     * HOME) conversation whose link is gone is refused instead of being replaced
     * by an empty one.
     */
    const loadSavedConversation = async (agent, signal) => {
        const saved = sessionStore.get(agent.id);
        if (saved === undefined) {
            throw new Error('dsh-agy-acp: this session has no AGY conversation yet; run one AGY turn before compacting.');
        }
        if (saved.lastSurfaceReplaceGeneration !== agent.session.surface.replaceGeneration) {
            throw new Error('dsh-agy-acp: the saved AGY conversation was superseded by a newer one; run one AGY turn before compacting.');
        }
        const link = pool.currentLink() ?? await pool.ensureLink(signal);
        if (link.closed) {
            throw new Error('dsh-agy-acp: the AGY connection closed before the saved conversation could be loaded; retry.');
        }
        if (link.supportsLoadSession !== true) {
            throw new Error('dsh-agy-acp: this AGY build cannot load the saved conversation (session/load unsupported); run one AGY turn before compacting.');
        }
        const identity = saved.linkIdentity;
        if (identity === undefined || !nativeLinkIdentity.test(identity) || !nativeLinkIdentity.test(link.identity)) {
            throw new Error('dsh-agy-acp: the saved AGY conversation belongs to a bridged or earlier AGY link that is no longer live; run one AGY turn before compacting.');
        }
        await link.loadSession(saved.acpSessionId, saved.cwd, { signal });
        return conversationFor(agent, link, saved.acpSessionId);
    };
    const resolveCompactionConversation = async (agent, signal) => {
        // Throws a classified busy error while any turn, parked wait or retirement owns
        // the conversation; only a cleanly settled session may be compacted.
        const binding = driver.compactionBinding(agent);
        if (binding !== undefined)
            return conversationFor(agent, binding.link, binding.acpSessionId);
        return loadSavedConversation(agent, signal);
    };
    const compaction = getOptionalService(ctx, 'compaction');
    const getAgentById = (sessionId) => {
        const agentsSvc = getOptionalService(ctx, 'agents');
        return agentsSvc?.get?.(sessionId);
    };
    const isCompactionAgySession = (sessionId) => {
        try {
            return driver.isAgySession(getAgentById(sessionId));
        }
        catch {
            return false;
        }
    };
    const readCompactionStepIndex = (agent, binding) => {
        const acpSessionId = binding?.acpSessionId ?? sessionStore.get(agent.id)?.acpSessionId;
        if (acpSessionId === undefined)
            return undefined;
        const dataRoot = binding?.link.conversationDataRoot;
        const baseline = dataRoot === undefined
            ? readAgyCompactionBaseline(acpSessionId)
            : readAgyCompactionBaseline(acpSessionId, { dataRoot });
        // An absent database cannot hide an older step, so zero is truthful; an
        // unreadable one is unknown and must never be compared as zero.
        if (baseline.kind === 'known')
            return baseline.index;
        return baseline.kind === 'absent' ? 0 : undefined;
    };
    const midTurnCandidates = new Map();
    compactionTrigger = compaction === undefined
        ? undefined
        : createAgyCompactionTrigger({
            isAgySession: isCompactionAgySession,
            readCompactionStepIndex,
            compactNow: (agent, signal) => compaction.compactNow(agent, signal),
            setMidTurnCandidate: (id, candidate) => {
                if (candidate === undefined)
                    midTurnCandidates.delete(id);
                else
                    midTurnCandidates.set(id, candidate);
            },
            logger: ctx.logger,
        });
    ctx.effect(() => () => compactionTrigger?.dispose(), 'dsh-agy-acp: automatic AGY compaction trigger');
    for (const agent of ctx.agents.list())
        driver.watchAgent(agent);
    ctx.on('agent/created', async ({ agent }) => {
        if (agent.session.header.origin === 'subagent')
            return;
        driver.watchAgent(agent);
        await sessionStore.hydrateEngine(agent.session).catch(() => {
            ctx.logger.warn('dsh-agy-acp: a newly created session engine state was not hydrated');
        });
    });
    // Backstop for native wakeups (including wakes that were already queued when we mounted).
    ctx.on('agent/pre-step', async ({ agent, modelSelection }, next) => {
        try {
            const route = stateWithTurn(ctx, sessionStore, agent);
            if (route.family !== 'dsh' || modelSelection.provider === 'agy-acp' || sessionStore.isChanging(agent.id)) {
                return { kind: 'reject' };
            }
            const previous = sessionStore.readEngine(agent.id);
            if (config.strictSingleModelLock && previous?.turnStarted && (previous.provider !== modelSelection.provider || previous.model !== modelSelection.model
                || previous.reasoningEffort !== modelSelection.reasoningEffort))
                return { kind: 'reject' };
            if (!previous?.turnStarted || previous.provider !== modelSelection.provider || previous.model !== modelSelection.model
                || previous.reasoningEffort !== modelSelection.reasoningEffort) {
                await sessionStore.saveEngine(agent.session, { family: 'dsh', turnStarted: true, ...modelSelection });
            }
        }
        catch {
            return { kind: 'reject' };
        }
        return next();
    }, { prepend: true });
    ctx.effect(() => installAcpAgentDriver(ctx, driver, sessionStore, config.strictSingleModelLock, (id) => subagentMirror.isMirrorChild(id)), 'dsh-agy-acp: standalone session controller');
    ctx.effect(() => installAcpCommandBridge({
        ctx,
        config,
        pool,
        sessionStore,
        admitAcpMessage: (agent, message, signal) => driver.admitMessage(agent, message, signal),
        observedAgySessions,
    }), 'dsh-agy-acp: acp slash command & skill bridge');
    const injectOptional = (service, mount) => {
        const scope = ctx.inject([service], (scopedCtx) => {
            if (!disposed)
                mount(scopedCtx);
        });
        if (scope?.dispose) {
            // Return the promise: the teardown awaits every disposer instead of resolving immediately.
            disposers.push(() => scope.dispose?.());
        }
    };
    injectOptional('llm', (scopedCtx) => {
        scopedCtx.effect(() => installAcpCompactionInterceptor({
            ctx: scopedCtx,
            isAgySession: isCompactionAgySession,
            getAgent: getAgentById,
            resolveConversation: resolveCompactionConversation,
            consumeMidTurnCandidate: (id) => {
                const candidate = midTurnCandidates.get(id);
                midTurnCandidates.delete(id);
                return candidate;
            },
            logger: ctx.logger,
        }), 'dsh-agy-acp: AGY self-compaction llm/stream interceptor');
    });
    injectOptional('agentDefaultModel', (scopedCtx) => {
        const defaultModelSvc = getOptionalService(scopedCtx, 'agentDefaultModel');
        defaultsTracker.record(defaultModelSvc?.currentSelection());
    });
    injectOptional('webServer', (scopedCtx) => {
        scopedCtx.effect(() => registerAgyWebRoutes({
            ctx: scopedCtx,
            getConfigEntry: () => ctx.fiber?.entry,
            config,
            pool,
            defaultsTracker,
            authManager,
            sessionStore,
            brainReader,
            authorizeSession: (sessionId) => sessionExists(ctx, sessionId),
            changeSessionEngine: (sessionId, input) => changeEngine(ctx, sessionStore, sessionId, input, config.strictSingleModelLock, {
                pool, defaults: defaultsTracker, isActive: (agent) => driver.isActive(agent),
            }),
            getTelemetryProjectionHandle: () => telemetryProjectionHandle,
            getDesiredModeForSession,
            getCommandsSnapshot: (sessionId, signal) => commandDiscovery.getCommandsSnapshot(sessionId, signal),
            isSessionLocked,
            listAgySessionIds,
        }), 'dsh-agy-acp: web routes');
    });
    // Clean up any active ACP turn when DSH turn stops, errors, or agent disposes.
    ctx.on('agent/turn-stopping', ({ agent }) => {
        void driver.cancelSession(agent.id);
    });
    ctx.on('agent/error', ({ agent }) => {
        void driver.cancelSession(agent.id);
    });
    ctx.on('agent/disposed', ({ agent }) => {
        driver.releaseSession(agent);
        void subagentMirror.releaseParent(agent.id);
        getActiveBridgeRuntime()?.clearSession(agent.id);
        clearLiveAgyTelemetry(agent.id);
        brainReader.clearSession(agent.id);
    });
    const projectionDef = createAgyRuntimeProjectionDefinition(() => config.strictSingleModelLock, () => getActiveBridgeRuntime()?.getCordisDefaultEnabled() ?? false, (sessionId) => {
        observedAgySessions.add(sessionId);
    });
    const telemetryProjectionDef = createAgyTelemetryProjectionDefinition();
    ctx.effect(() => async () => {
        disposed = true;
        for (const d of disposers.splice(0).reverse()) {
            try {
                await d();
            }
            catch {
                // ignore gate teardown error
            }
        }
        const handles = [projectionHandle, telemetryProjectionHandle];
        projectionHandle = undefined;
        telemetryProjectionHandle = undefined;
        // Order matters: turns stop before their tenants, link, and login child go away.
        await subagentMirror.dispose();
        await driver.dispose();
        await authManager.dispose();
        await pool.dispose();
        await mcpBridge.close();
        await Promise.all(handles.map((h) => h?.dispose()));
    }, 'dsh-agy-acp: driver, pool and store teardown');
    void ctx.sessionProjections.register(projectionDef).then((handle) => {
        if (disposed) {
            void handle.dispose();
            return;
        }
        projectionHandle = handle;
    }).catch((error) => {
        ctx.logger.warn(`dsh-agy-acp: runtime projection registration failed: ${String(error)}`);
    });
    void ctx.sessionProjections.register(telemetryProjectionDef).then((handle) => {
        if (disposed) {
            void handle.dispose();
            return;
        }
        telemetryProjectionHandle = handle;
    }).catch((error) => {
        ctx.logger.warn(`dsh-agy-acp: telemetry projection registration failed: ${String(error)}`);
    });
}
//# sourceMappingURL=index.js.map