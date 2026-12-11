/**
 * Per-`$DSH_HOME` configuration store for `@xiaoxia/dsh-agy-acp/bridge`.
 *
 * Isolation by `$DSH_HOME` is an architectural invariant, not a toggle:
 * `$DSH_HOME` is resolved from `ctx.profileContext.home` or `DSH_HOME` env,
 * config is persisted via `ctx.storageDomain` (`defineDomain` under `$DSH_HOME/storages`),
 * and all `.md` paths are strictly confined within `$DSH_HOME`.
 *
 * @module host/bridge/config-store
 */
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { z as zod } from 'zod';
import { DEFAULT_BRIDGE_CONTEXT_SUBDIR, createDefaultBridgeConfig, } from '../../shared/bridge-contracts.js';
import { getOptionalService } from '../service-lookup.js';
const CONFIG_RECORD_KEY = 'config_v1';
export const MAX_BRIDGE_PATH_LENGTH = 512;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const bridgeContextItemSchema = zod.discriminatedUnion('kind', [
    zod.object({
        kind: zod.literal('file'),
        id: zod.string().min(1),
        enabled: zod.boolean(),
        order: zod.number().int(),
        filePath: zod.string().min(1),
        label: zod.string().optional(),
    }),
    zod.object({
        kind: zod.literal('plugin'),
        id: zod.string().min(1),
        enabled: zod.boolean(),
        order: zod.number().int(),
        sectionId: zod.string().min(1),
        adapterId: zod.string().min(1),
        sourceLabel: zod.string().min(1),
    }),
]);
const bridgeConfigSchema = zod.object({
    version: zod.literal(1),
    tools: zod.object({
        cordisDefaultEnabled: zod.boolean(),
        selectedPresetId: zod.string().nullable(),
        presetTools: zod.record(zod.string(), zod.boolean()),
        thirdPartyTools: zod.record(zod.string(), zod.boolean()),
    }),
    context: zod.object({
        items: zod.array(bridgeContextItemSchema),
    }),
});
const BRIDGE_CONFIG_DOMAIN = defineDomain({
    name: 'agy_acp_bridge',
    version: 1,
    layout: 'per-record',
    invalidRecords: 'backup-and-skip',
    tables: {
        config: domainTable(bridgeConfigSchema),
    },
});
export function resolveActiveDshHome(ctx) {
    const profile = getOptionalService(ctx, 'profileContext');
    if (typeof profile?.home === 'string' && profile.home.trim()) {
        return resolve(profile.home.trim());
    }
    const envHome = process.env.DSH_HOME?.trim();
    if (envHome) {
        const expanded = envHome.startsWith('~/') ? join(homedir(), envHome.slice(2)) : envHome;
        return resolve(expanded);
    }
    return resolve(join(homedir(), '.dsh'));
}
export function isMarkdownPath(filePath) {
    const trimmed = filePath.trim();
    return Boolean(trimmed && trimmed.length <= MAX_BRIDGE_PATH_LENGTH && !CONTROL_CHAR_RE.test(trimmed) && /\.md$/i.test(trimmed));
}
export function isPathWithinRoot(root, target) {
    const rel = relative(resolve(root), resolve(target));
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}
/**
 * Resolves a context `.md` path anchored to `defaultContextDir` (`$DSH_HOME/dsh-agy-acp/`)
 * and enforces strict lexical containment within `dshHome`. Returns `null` on escape.
 */
export function resolveContextFilePath(dshHome, defaultContextDir, rawPath) {
    const trimmed = rawPath.trim();
    if (!trimmed || trimmed.length > MAX_BRIDGE_PATH_LENGTH || CONTROL_CHAR_RE.test(trimmed))
        return null;
    if (trimmed.startsWith('~/') || trimmed === '~')
        return null;
    const candidate = isAbsolute(trimmed) ? resolve(trimmed) : resolve(defaultContextDir, trimmed);
    return isPathWithinRoot(dshHome, candidate) ? candidate : null;
}
/**
 * Resolves a directory query path anchored to `defaultContextDir` and confined within `dshHome`.
 */
export function resolveScopedDirectoryPath(dshHome, defaultContextDir, requestedDir) {
    if (!requestedDir || !requestedDir.trim())
        return resolve(defaultContextDir);
    const trimmed = requestedDir.trim();
    if (trimmed.length > MAX_BRIDGE_PATH_LENGTH || CONTROL_CHAR_RE.test(trimmed))
        return null;
    if (trimmed.startsWith('~/') || trimmed === '~')
        return null;
    const candidate = isAbsolute(trimmed) ? resolve(trimmed) : resolve(defaultContextDir, trimmed);
    return isPathWithinRoot(dshHome, candidate) ? candidate : null;
}
function sanitizeBoolMap(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return {};
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
        const key = k.trim();
        if (key && typeof v === 'boolean')
            out[key] = v;
    }
    return out;
}
function sanitizeContextItems(raw, dshHome, defaultContextDir) {
    if (!Array.isArray(raw))
        return [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < raw.length; i += 1) {
        const entry = raw[i];
        if (!entry || typeof entry !== 'object')
            continue;
        const rec = entry;
        const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : '';
        if (!id || seen.has(id))
            continue;
        const enabled = typeof rec.enabled === 'boolean' ? rec.enabled : true;
        const order = typeof rec.order === 'number' && Number.isFinite(rec.order) ? Math.trunc(rec.order) : i * 10;
        if (rec.kind === 'file') {
            const filePath = typeof rec.filePath === 'string' ? rec.filePath.trim() : '';
            if (!filePath || !isMarkdownPath(filePath))
                continue;
            if (!resolveContextFilePath(dshHome, defaultContextDir, filePath))
                continue;
            const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : undefined;
            seen.add(id);
            out.push({ kind: 'file', id, enabled, order, filePath, ...(label ? { label } : {}) });
        }
        else if (rec.kind === 'plugin') {
            const sectionId = typeof rec.sectionId === 'string' ? rec.sectionId.trim() : '';
            const adapterId = typeof rec.adapterId === 'string' ? rec.adapterId.trim() : '';
            const sourceLabel = typeof rec.sourceLabel === 'string' ? rec.sourceLabel.trim() : adapterId;
            if (!sectionId || !adapterId)
                continue;
            seen.add(id);
            out.push({ kind: 'plugin', id, enabled, order, sectionId, adapterId, sourceLabel });
        }
    }
    return out.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}
function normalizeConfig(raw, dshHome, defaultContextDir) {
    const defaults = createDefaultBridgeConfig();
    if (!raw || typeof raw !== 'object')
        return defaults;
    const rec = raw;
    const rawTools = (rec.tools && typeof rec.tools === 'object' ? rec.tools : {});
    const rawContext = (rec.context && typeof rec.context === 'object' ? rec.context : {});
    const selectedPresetId = typeof rawTools.selectedPresetId === 'string' && rawTools.selectedPresetId.trim()
        ? rawTools.selectedPresetId.trim()
        : null;
    return {
        version: 1,
        tools: {
            cordisDefaultEnabled: typeof rawTools.cordisDefaultEnabled === 'boolean'
                ? rawTools.cordisDefaultEnabled
                : defaults.tools.cordisDefaultEnabled,
            selectedPresetId,
            presetTools: rawTools.presetTools !== undefined ? sanitizeBoolMap(rawTools.presetTools) : defaults.tools.presetTools,
            thirdPartyTools: sanitizeBoolMap(rawTools.thirdPartyTools),
        },
        context: {
            items: sanitizeContextItems(rawContext.items, dshHome, defaultContextDir),
        },
    };
}
export class BridgeConfigStore {
    ctx;
    dshHome;
    defaultContextDir;
    config = createDefaultBridgeConfig();
    domain;
    table;
    openPromise;
    writeChain = Promise.resolve();
    hasLocalMutation = false;
    closed = false;
    constructor(ctx) {
        this.ctx = ctx;
        this.dshHome = resolveActiveDshHome(ctx);
        this.defaultContextDir = join(this.dshHome, DEFAULT_BRIDGE_CONTEXT_SUBDIR);
    }
    getDshHome() {
        return this.dshHome;
    }
    getDefaultContextDir() {
        return this.defaultContextDir;
    }
    getConfig() {
        return this.config;
    }
    async load(targetCtx = this.ctx) {
        if (this.closed)
            return this.config;
        if (this.table)
            return this.config;
        if (!this.openPromise) {
            const storage = getOptionalService(targetCtx, 'storageDomain')
                ?? getOptionalService(this.ctx, 'storageDomain');
            if (storage && typeof storage.open === 'function') {
                this.openPromise = (async () => {
                    const opened = await storage.open(BRIDGE_CONFIG_DOMAIN);
                    if (this.closed) {
                        try {
                            await opened.close();
                        }
                        catch { /* ignore late close error */ }
                        return;
                    }
                    this.domain = opened;
                    this.table = opened.table('config');
                    if (this.hasLocalMutation) {
                        await this.table.put(CONFIG_RECORD_KEY, this.config);
                        return;
                    }
                    const stored = this.table.get(CONFIG_RECORD_KEY);
                    if (stored !== undefined) {
                        this.config = normalizeConfig(stored, this.dshHome, this.defaultContextDir);
                    }
                })().catch((err) => {
                    this.openPromise = undefined;
                    this.ctx.logger?.warn(`dsh-agy-acp/bridge: storageDomain open failed: ${String(err)}`);
                });
            }
        }
        if (this.openPromise)
            await this.openPromise;
        return this.config;
    }
    update(patch) {
        const run = async () => {
            if (this.closed)
                throw new Error('BridgeConfigStore is closed');
            await this.load();
            if (this.closed)
                throw new Error('BridgeConfigStore is closed');
            const prev = this.config;
            const next = normalizeConfig({
                version: 1,
                tools: {
                    cordisDefaultEnabled: patch.tools?.cordisDefaultEnabled ?? prev.tools.cordisDefaultEnabled,
                    selectedPresetId: patch.tools?.selectedPresetId !== undefined
                        ? patch.tools.selectedPresetId
                        : prev.tools.selectedPresetId,
                    presetTools: patch.tools?.presetTools !== undefined
                        ? { ...prev.tools.presetTools, ...patch.tools.presetTools }
                        : prev.tools.presetTools,
                    thirdPartyTools: patch.tools?.thirdPartyTools !== undefined
                        ? { ...prev.tools.thirdPartyTools, ...patch.tools.thirdPartyTools }
                        : prev.tools.thirdPartyTools,
                },
                context: {
                    items: patch.context?.items !== undefined ? patch.context.items : prev.context.items,
                },
            }, this.dshHome, this.defaultContextDir);
            this.hasLocalMutation = true;
            if (this.table) {
                await this.table.put(CONFIG_RECORD_KEY, next);
            }
            this.config = next;
            return next;
        };
        const result = this.writeChain.then(run, run);
        this.writeChain = result.then(() => undefined, () => undefined);
        return result;
    }
    async close() {
        this.closed = true;
        const pendingOpen = this.openPromise;
        this.openPromise = undefined;
        if (pendingOpen) {
            try {
                await pendingOpen;
            }
            catch { /* ignore */ }
        }
        const dom = this.domain;
        this.domain = undefined;
        this.table = undefined;
        if (dom) {
            try {
                await dom.close();
            }
            catch { /* ignore close error */ }
        }
    }
}
//# sourceMappingURL=config-store.js.map