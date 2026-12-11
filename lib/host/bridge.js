import { BRIDGE_ENTRY_ID } from '../shared/bridge-contracts.js';
import { CORDIS_MCP_TOOL_NAMES } from '../shared/constants.js';
import { registerBridgeRuntime } from './bridge-host.js';
import { AdapterSupervisor } from './bridge/adapter-contract.js';
import { createBuiltinBridgeAdapters } from './bridge/adapters/index.js';
import { BridgeConfigStore } from './bridge/config-store.js';
import { composeBridgeContext } from './bridge/context-composer.js';
import { executeBridgedToolCall } from './bridge/execution-pipeline.js';
import { resolveAllowedToolsForAgent, toMcpDescriptor } from './bridge/tool-discovery.js';
import { registerBridgeWebRoutes } from './routes/bridge-api.js';
import { emitSessionCordisChange } from './submodules/registry.js';
export const name = BRIDGE_ENTRY_ID;
function isAdapterEnabledByConfig(adapter, store, supervisor) {
    if (supervisor.getHealth(adapter.id).status === 'error')
        return false;
    const probes = adapter.probeToolNames ?? [];
    if (probes.length === 0)
        return supervisor.getHealth(adapter.id).status === 'ok';
    const { thirdPartyTools, presetTools } = store.getConfig().tools;
    return probes.some((toolName) => {
        if (thirdPartyTools[toolName] !== undefined)
            return thirdPartyTools[toolName];
        if (presetTools[toolName] !== undefined)
            return presetTools[toolName];
        return true;
    });
}
export function createBridgeRuntime(ctx, store, adapters, supervisor) {
    const sessionCordisOverrides = new Map();
    const isSessionCordisEnabled = (sessionId) => {
        if (sessionId && sessionCordisOverrides.has(sessionId)) {
            return sessionCordisOverrides.get(sessionId) === true;
        }
        return store.getConfig().tools.cordisDefaultEnabled;
    };
    return {
        describeTools(agent, sessionId) {
            const allowed = resolveAllowedToolsForAgent({
                ctx,
                agent,
                sessionId,
                config: store.getConfig(),
                cordisEnabled: isSessionCordisEnabled(sessionId),
                adapters,
                supervisor,
            });
            return [...allowed.values()].map(toMcpDescriptor);
        },
        callTool(sessionId, agent, toolName, args, signal) {
            const allowed = resolveAllowedToolsForAgent({
                ctx,
                agent,
                sessionId,
                config: store.getConfig(),
                cordisEnabled: isSessionCordisEnabled(sessionId),
                adapters,
                supervisor,
            });
            return executeBridgedToolCall({
                ctx,
                agent,
                name: toolName,
                args,
                signal,
                isAllowed: allowed.has(toolName),
            });
        },
        assembleContext(hostCtx, agent, rawSections, forwardedTools, signal) {
            return composeBridgeContext({
                ctx: hostCtx,
                agent,
                rawSections,
                forwardedTools,
                config: store.getConfig(),
                dshHome: store.getDshHome(),
                defaultContextDir: store.getDefaultContextDir(),
                adapters,
                supervisor,
                signal,
            });
        },
        getExemptRuntimePrefixes() {
            const out = new Set();
            for (const adapter of adapters) {
                if (isAdapterEnabledByConfig(adapter, store, supervisor)) {
                    for (const prefix of adapter.runtimeContextPrefixes ?? [])
                        out.add(prefix);
                }
            }
            return [...out];
        },
        getExemptCompactionMarkers() {
            const out = new Set();
            for (const adapter of adapters) {
                if (isAdapterEnabledByConfig(adapter, store, supervisor)) {
                    for (const marker of adapter.compactionExemptMarkers ?? [])
                        out.add(marker);
                }
            }
            return [...out];
        },
        getUnwrapToolNames() {
            const out = new Set(CORDIS_MCP_TOOL_NAMES);
            for (const adapter of adapters) {
                for (const toolName of adapter.unwrapToolNames ?? [])
                    out.add(toolName);
            }
            return out;
        },
        getCordisDefaultEnabled() {
            return store.getConfig().tools.cordisDefaultEnabled;
        },
        isSessionCordisEnabled,
        setSessionCordisEnabled(sessionId, enabled) {
            if (!sessionId || sessionCordisOverrides.get(sessionId) === enabled)
                return;
            sessionCordisOverrides.set(sessionId, enabled);
            emitSessionCordisChange(sessionId, enabled);
        },
        clearSession(sessionOrAgentId) {
            if (sessionCordisOverrides.delete(sessionOrAgentId)) {
                emitSessionCordisChange(sessionOrAgentId, undefined);
            }
            for (const adapter of adapters) {
                try {
                    adapter.clearSession?.(sessionOrAgentId);
                }
                catch { /* isolate cleanup */ }
            }
        },
    };
}
export function apply(ctx) {
    const store = new BridgeConfigStore(ctx);
    const supervisor = new AdapterSupervisor((msg) => ctx.logger.warn(msg));
    const adapters = createBuiltinBridgeAdapters();
    void store.load().catch((err) => {
        ctx.logger.warn(`dsh-agy-acp/bridge: failed to load persisted config: ${String(err)}`);
    });
    for (const adapter of adapters) {
        if (adapter.attach) {
            ctx.effect(() => supervisor.attach(adapter, ctx), `dsh-agy-acp-bridge: adapter ${adapter.id}`);
        }
    }
    const runtime = createBridgeRuntime(ctx, store, adapters, supervisor);
    ctx.effect(() => registerBridgeRuntime(runtime), 'dsh-agy-acp-bridge: runtime registration');
    ctx.effect(() => () => { void store.close(); }, 'dsh-agy-acp-bridge: config store teardown');
    if (typeof ctx.inject === 'function') {
        const inject = ctx.inject;
        const storageScope = inject(['storageDomain'], (scopedCtx) => {
            void store.load(scopedCtx);
        });
        ctx.effect(() => () => storageScope?.dispose?.(), 'dsh-agy-acp-bridge: storage teardown');
        const webScope = inject(['webServer'], (scopedCtx) => {
            scopedCtx.effect(() => registerBridgeWebRoutes({ ctx: scopedCtx, store, adapters, supervisor }), 'dsh-agy-acp-bridge: web routes');
        });
        ctx.effect(() => () => webScope?.dispose?.(), 'dsh-agy-acp-bridge: web routes teardown');
    }
}
//# sourceMappingURL=bridge.js.map