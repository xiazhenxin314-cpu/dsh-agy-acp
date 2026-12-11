/** Pure ACP config/command/tier parsers and active link registry helpers. */
import { AGENT_METHODS, CLIENT_METHODS, PROTOCOL_VERSION, client, ndJsonStream, } from '@agentclientprotocol/sdk';
import { Readable, Writable } from 'node:stream';
import { ACP_SESSION_MODES, contextWindowForAgyModel, PLUGIN_ID, } from '../../shared/constants.js';
export const activeLinks = new Set();
const tierObservers = new Set();
let lastObservedTier = null;
let commandsRevision = 0;
let hasObservedCommands = false;
export let lastObservedCommands = [];
export function getObservedAgyTier() {
    return lastObservedTier ? { ...lastObservedTier } : null;
}
export function clearObservedAgyTier() {
    lastObservedTier = null;
    for (const observer of [...tierObservers]) {
        try {
            observer(null);
        }
        catch {
            // isolate listener failures
        }
    }
}
export function subscribeObservedAgyTier(observer) {
    tierObservers.add(observer);
    return () => {
        tierObservers.delete(observer);
    };
}
export function getActiveAcpLink() {
    for (const link of activeLinks) {
        if (!link.closed)
            return link;
    }
    return undefined;
}
export function getLatestAcpCommands(acpSessionId) {
    const link = getActiveAcpLink();
    if (link) {
        if (acpSessionId && link.hasSessionCommands(acpSessionId)) {
            return link.getSessionCommands(acpSessionId);
        }
        if (link.hasCachedAvailableCommands()) {
            return link.getCachedAvailableCommands();
        }
    }
    return lastObservedCommands;
}
export function getAcpSessionMode(acpSessionId) {
    if (!acpSessionId)
        return 'default';
    const link = getActiveAcpLink();
    return link ? link.getSessionMode(acpSessionId) : 'default';
}
export function getAcpSessionAvailableModes(acpSessionId) {
    const link = getActiveAcpLink();
    if (link && acpSessionId)
        return link.getSessionAvailableModes(acpSessionId);
    return [...ACP_SESSION_MODES];
}
export async function closeAllActiveAcpLinks() {
    await Promise.all([...activeLinks].map((link) => link.close().catch(() => { })));
}
export function recordObservedTier(tier) {
    lastObservedTier = tier;
    for (const observer of [...tierObservers]) {
        try {
            observer({ ...tier });
        }
        catch {
            // isolate listener failures
        }
    }
}
export function extractTierFromMeta(meta) {
    if (!meta || typeof meta !== 'object')
        return undefined;
    const agy = meta.antigravity;
    if (!agy || typeof agy !== 'object')
        return undefined;
    const tier = agy.tier;
    if (typeof tier === 'string') {
        const trimmed = tier.trim();
        return trimmed ? { id: null, name: trimmed } : undefined;
    }
    if (!tier || typeof tier !== 'object')
        return undefined;
    const rawId = tier.id;
    const rawName = tier.name;
    const id = typeof rawId === 'string' && rawId.trim() ? rawId.trim() : null;
    const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : null;
    return id !== null || name !== null ? { id, name } : undefined;
}
export function normalizeOpenOptions(signalOrOptions, maybeSignal) {
    if (signalOrOptions && typeof signalOrOptions === 'object' && 'aborted' in signalOrOptions) {
        return { signal: signalOrOptions };
    }
    const opts = signalOrOptions ?? {};
    const signal = opts.signal ?? maybeSignal;
    return signal ? { ...opts, signal } : opts;
}
export function flattenSelectOptions(options) {
    const flat = [];
    for (const item of options) {
        if ('options' in item && Array.isArray(item.options)) {
            flat.push(...item.options);
        }
        else if ('value' in item) {
            flat.push(item);
        }
    }
    return flat;
}
export function normalizeAcpSessionMode(raw) {
    if (typeof raw === 'string' && ACP_SESSION_MODES.includes(raw)) {
        return raw;
    }
    return 'default';
}
export function normalizeAvailableCommands(raw) {
    if (!Array.isArray(raw))
        return [];
    const out = [];
    const seen = new Set();
    for (const item of raw) {
        if (!item || typeof item.name !== 'string')
            continue;
        const name = item.name.trim();
        if (!name || seen.has(name))
            continue;
        seen.add(name);
        const description = typeof item.description === 'string' ? item.description.trim() : '';
        const hint = typeof item.input?.hint === 'string' && item.input.hint.trim()
            ? item.input.hint.trim()
            : undefined;
        out.push({
            name,
            description,
            ...(hint ? { inputHint: hint } : {}),
        });
    }
    return out;
}
export function extractCatalogFromConfigOptions(configOptions, knownWindows, knownEfforts) {
    if (!configOptions || configOptions.length === 0) {
        return { models: [], modelOptionId: null, thoughtOptionId: null, modeOptionId: null };
    }
    let modelOpt;
    let thoughtOpt;
    let modeOpt;
    for (const opt of configOptions) {
        if (opt.type !== 'select')
            continue;
        if (opt.category === 'model' || opt.id === 'model')
            modelOpt = opt;
        else if (opt.category === 'thought_level' || opt.id === 'thought_level')
            thoughtOpt = opt;
        else if (opt.category === 'mode' || opt.id === 'mode')
            modeOpt = opt;
    }
    const currentEfforts = thoughtOpt
        ? flattenSelectOptions(thoughtOpt.options).map((o) => ({ id: o.value, name: o.name }))
        : [];
    const currentDefaultEffort = thoughtOpt?.currentValue || undefined;
    const currentModelId = typeof modelOpt?.currentValue === 'string' && modelOpt.currentValue
        ? modelOpt.currentValue
        : undefined;
    if (knownEfforts && currentModelId) {
        knownEfforts.set(currentModelId, {
            efforts: currentEfforts,
            ...(currentDefaultEffort ? { defaultEffort: currentDefaultEffort } : {}),
        });
    }
    const flatModels = modelOpt ? flattenSelectOptions(modelOpt.options) : [];
    const models = flatModels.map((o) => {
        let modelEffort;
        if (knownEfforts) {
            modelEffort = knownEfforts.get(o.value);
        }
        else if (currentModelId) {
            if (o.value === currentModelId) {
                modelEffort = {
                    efforts: currentEfforts,
                    ...(currentDefaultEffort ? { defaultEffort: currentDefaultEffort } : {}),
                };
            }
        }
        else if (flatModels.length === 1) {
            modelEffort = {
                efforts: currentEfforts,
                ...(currentDefaultEffort ? { defaultEffort: currentDefaultEffort } : {}),
            };
        }
        return {
            id: o.value,
            name: o.name,
            ...(o.description ? { description: o.description } : {}),
            contextWindow: knownWindows?.get(o.value) ?? contextWindowForAgyModel(o.value),
            efforts: modelEffort?.efforts ?? [],
            ...(modelEffort?.defaultEffort ? { defaultEffort: modelEffort.defaultEffort } : {}),
        };
    });
    return {
        models,
        modelOptionId: modelOpt?.id ?? null,
        thoughtOptionId: thoughtOpt?.id ?? null,
        modeOptionId: modeOpt?.id ?? null,
    };
}
/**
 * Thin typed wrapper over `@agentclientprotocol/sdk` v1 `ClientConnection`.
 * Routes `session/update` synchronously in arrival order (capturing connection/session-level
 * commands & modes even before `session/new` resolves) and dispatches
 * `session/request_permission` to the active session handler.
 */
export function areAgyCommandsEqual(left, right) {
    if (left === right)
        return true;
    if (!left || !right || left.length !== right.length)
        return false;
    for (let i = 0; i < left.length; i += 1) {
        const a = left[i];
        const b = right[i];
        if (a.name !== b.name || a.description !== b.description || a.inputHint !== b.inputHint) {
            return false;
        }
    }
    return true;
}
export function getAcpCommandsRevision() { return commandsRevision; }
export function bumpAcpCommandsRevision() {
    commandsRevision += 1;
    return commandsRevision;
}
export function hasObservedAcpCommands() { return hasObservedCommands; }
export function setLastObservedCommands(cmds) {
    if (!hasObservedCommands || !areAgyCommandsEqual(lastObservedCommands, cmds)) {
        commandsRevision += 1;
    }
    lastObservedCommands = cmds;
    hasObservedCommands = true;
    return commandsRevision;
}
//# sourceMappingURL=agent-link-helpers.js.map