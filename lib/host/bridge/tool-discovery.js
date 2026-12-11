import { CORDIS_MCP_TOOL_NAMES, EXCLUDED_MCP_TOOL_NAMES } from '../../shared/constants.js';
import { getOptionalService } from '../service-lookup.js';
const PTC_REGISTRY_MODULE = '@deepseek-ai/dsh-tool-registry-ptc';
const CORDIS_TOOL_SET = new Set(CORDIS_MCP_TOOL_NAMES);
const EXCLUDED_TOOL_SET = new Set(EXCLUDED_MCP_TOOL_NAMES);
export function isBridgeableToolName(name) {
    return Boolean(name && name.trim() && !EXCLUDED_TOOL_SET.has(name));
}
function toInputSchema(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { type: 'object', properties: {} };
    }
    let cloned;
    try {
        cloned = structuredClone(raw);
    }
    catch {
        try {
            const parsed = JSON.parse(JSON.stringify(raw));
            cloned = (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
                ? parsed
                : { type: 'object', properties: {} };
        }
        catch {
            return { type: 'object', properties: {} };
        }
    }
    if (cloned.type === undefined)
        cloned.type = 'object';
    if (cloned.properties === undefined && cloned.type === 'object')
        cloned.properties = {};
    return cloned;
}
export function toMcpDescriptor(tool) {
    return {
        name: tool.name,
        description: tool.description,
        inputSchema: toInputSchema(tool.parameters),
    };
}
export function resolveToolsService(ctx, agent) {
    const agentCtx = agent?.ctx;
    return getOptionalService(agentCtx, 'tools')
        ?? getOptionalService(ctx, 'tools');
}
/**
 * Collects live tools visible in `scope`, supplementing `getAll(scope)` with
 * individual `get(name, scope)` probes for Cordis & adapter-declared tool names
 * so PTC-wrapped scopes still surface non-PTC tools cleanly.
 */
export function collectScopedTools(service, scope, adapters) {
    const into = new Map();
    if (!service)
        return into;
    try {
        const all = service.getAll?.(scope);
        if (Array.isArray(all)) {
            for (const tool of all) {
                if (tool && isBridgeableToolName(tool.name) && !into.has(tool.name)) {
                    into.set(tool.name, tool);
                }
            }
        }
    }
    catch {
        // Scoped listing can throw on unloaded roots; probe explicitly below.
    }
    const probeNames = new Set(CORDIS_MCP_TOOL_NAMES);
    for (const adapter of adapters) {
        for (const name of adapter.probeToolNames ?? [])
            probeNames.add(name);
    }
    for (const name of probeNames) {
        if (into.has(name) || !isBridgeableToolName(name))
            continue;
        try {
            const found = service.get?.(name, scope);
            if (found && isBridgeableToolName(found.name)) {
                into.set(found.name, found);
            }
        }
        catch {
            // Ignore individual lookup errors.
        }
    }
    return into;
}
export async function discoverToolsForSettings(ctx, config, adapters, supervisor) {
    const toolsService = resolveToolsService(ctx);
    const globalTools = collectScopedTools(toolsService, undefined, adapters);
    const cordisTools = CORDIS_MCP_TOOL_NAMES.map((name) => {
        const def = globalTools.get(name);
        return {
            name,
            description: def?.description ?? '',
            enabled: config.tools.cordisDefaultEnabled,
            available: Boolean(def),
            sourceLabel: 'DSH Cordis 套件',
        };
    });
    const presets = [];
    const presetToolNames = new Set();
    const presetsService = getOptionalService(ctx, 'agentPresets');
    if (presetsService?.list) {
        // Fail-closed: if compositionInventory is unavailable or throws, do not expose
        // unverified presets that might mount `@deepseek-ai/dsh-tool-registry-ptc`.
        let inventory = null;
        if (typeof presetsService.compositionInventory === 'function') {
            try {
                const result = await presetsService.compositionInventory();
                if (Array.isArray(result))
                    inventory = result;
            }
            catch (err) {
                ctx.logger?.warn(`dsh-agy-acp/bridge: compositionInventory failed; skipping preset discovery (fail-closed): ${String(err)}`);
            }
        }
        if (inventory !== null) {
            const list = await presetsService.list().catch(() => []);
            const ptcPresetIds = new Set(inventory
                .filter((comp) => comp.rows?.some((r) => r.moduleName === PTC_REGISTRY_MODULE && r.enabled !== false))
                .map((comp) => comp.id));
            for (const preset of list) {
                if (ptcPresetIds.has(preset.id))
                    continue;
                const presetTools = [];
                if (presetsService.acquireScope) {
                    try {
                        const lease = await presetsService.acquireScope(preset.id);
                        try {
                            const scoped = collectScopedTools(toolsService, lease.key, adapters);
                            for (const [name, def] of scoped) {
                                if (CORDIS_TOOL_SET.has(name))
                                    continue;
                                presetToolNames.add(name);
                                presetTools.push({
                                    name,
                                    description: def.description ?? '',
                                    enabled: config.tools.presetTools[name] ?? (name === 'present'),
                                    available: true,
                                    sourceLabel: `Preset: ${preset.name ?? preset.id}`,
                                });
                            }
                        }
                        finally {
                            await lease[Symbol.asyncDispose]?.();
                            await lease.dispose?.();
                        }
                    }
                    catch {
                        // Skip preset if scope acquisition fails.
                    }
                }
                presets.push({
                    id: preset.id,
                    name: preset.name ?? preset.id,
                    ...(preset.description ? { description: preset.description } : {}),
                    tools: presetTools.sort((a, b) => a.name.localeCompare(b.name)),
                });
            }
        }
    }
    const adapterByTool = new Map();
    const activeAdapterIds = new Set();
    for (const adapter of adapters) {
        const matched = supervisor.matchTools(adapter, globalTools);
        if (matched.length > 0) {
            activeAdapterIds.add(adapter.id);
            for (const toolName of matched)
                adapterByTool.set(toolName, adapter);
        }
        else if (supervisor.getHealth(adapter.id).status === 'error') {
            // Surface faulted adapter health on its known probe tools so UI reflects the error.
            for (const toolName of adapter.probeToolNames ?? []) {
                if (globalTools.has(toolName) && !adapterByTool.has(toolName)) {
                    adapterByTool.set(toolName, adapter);
                }
            }
        }
    }
    const thirdPartyTools = [];
    for (const [name, def] of globalTools) {
        if (CORDIS_TOOL_SET.has(name))
            continue;
        const adapter = adapterByTool.get(name);
        if (presetToolNames.has(name) && (!adapter || adapter.id === 'dsh-present'))
            continue;
        const health = adapter ? supervisor.getHealth(adapter.id) : undefined;
        thirdPartyTools.push({
            name,
            description: def.description ?? '',
            enabled: config.tools.thirdPartyTools[name] ?? Boolean(adapter && health?.status !== 'error'),
            available: true,
            sourceLabel: adapter ? adapter.sourceLabel : '第三方插件',
            ...(adapter ? { adapterId: adapter.id, adapterStatus: health?.status ?? 'ok', ...(health?.error ? { adapterError: health.error } : {}) } : {}),
        });
    }
    thirdPartyTools.sort((a, b) => a.sourceLabel.localeCompare(b.sourceLabel) || a.name.localeCompare(b.name));
    return { cordisTools, presets, thirdPartyTools, activeAdapterIds };
}
/**
 * Resolve the exact set of DSH tools allowed for one live Agent session.
 */
export function resolveAllowedToolsForAgent(input) {
    const service = resolveToolsService(input.ctx, input.agent);
    const live = collectScopedTools(service, input.agent, input.adapters);
    const adapterByTool = new Map();
    for (const adapter of input.adapters) {
        for (const name of input.supervisor.matchTools(adapter, live)) {
            adapterByTool.set(name, adapter);
        }
    }
    const hasSelectedPreset = input.config.tools.selectedPresetId !== null;
    const allowed = new Map();
    for (const [name, def] of live) {
        if (CORDIS_TOOL_SET.has(name)) {
            if (input.cordisEnabled)
                allowed.set(name, def);
            continue;
        }
        const presetSetting = input.config.tools.presetTools[name];
        if (presetSetting !== undefined) {
            if (presetSetting === false)
                continue;
            // Only allow preset-scoped tools when a preset is selected, or when
            // the tool is owned by an active built-in adapter (e.g. `present`).
            if (hasSelectedPreset || adapterByTool.has(name)) {
                allowed.set(name, def);
            }
            continue;
        }
        const thirdPartySetting = input.config.tools.thirdPartyTools[name];
        if (thirdPartySetting !== undefined) {
            if (thirdPartySetting)
                allowed.set(name, def);
            continue;
        }
        // Default-on for live built-in adapters (`soul-memory`, `image-gen`, `present`)
        // when user has not explicitly turned the tool off in BridgeConfigV1.
        if (adapterByTool.has(name)) {
            allowed.set(name, def);
        }
    }
    return allowed;
}
//# sourceMappingURL=tool-discovery.js.map