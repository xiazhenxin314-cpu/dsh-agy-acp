import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { MIN_RECOMMENDED_AGY_VERSION } from '../../shared/constants.js';
import { AcpAgentLink } from './agent-link.js';
const execFileAsync = promisify(execFile);
function parseSemverTuple(raw) {
    const m = raw.trim().match(/(\d+)\.(\d+)\.(\d+)/);
    if (!m)
        return null;
    return [Number(m[1]), Number(m[2]), Number(m[3])];
}
export function isVersionBelow(version, minVersion) {
    if (!version)
        return false;
    const a = parseSemverTuple(version);
    const b = parseSemverTuple(minVersion);
    if (!a || !b)
        return false;
    for (let i = 0; i < 3; i++) {
        if (a[i] < b[i])
            return true;
        if (a[i] > b[i])
            return false;
    }
    return false;
}
/**
 * Manages the `agy acp --process-per-session --stdio` link lifecycle,
 * binary/version probing, and model catalog caching.
 */
export class AgyProcessPool {
    ctx;
    getAgyBin;
    onCatalogUpdated;
    mainLink;
    connectPromise;
    discoveryPromise;
    refreshByCwd = new Map();
    activeRefreshes = new Set();
    discoveredLinkIdentity;
    binaryCache;
    binaryProbePromise;
    disposeController = new AbortController();
    disposed = false;
    constructor(ctx, getAgyBin, onCatalogUpdated) {
        this.ctx = ctx;
        this.getAgyBin = getAgyBin;
        this.onCatalogUpdated = onCatalogUpdated;
    }
    async probeBinary(force = false) {
        if (!force && this.binaryCache)
            return this.binaryCache;
        if (!force && this.binaryProbePromise)
            return this.binaryProbePromise;
        const bin = this.getAgyBin();
        this.binaryProbePromise = (async () => {
            try {
                let resolvedPath = null;
                try {
                    const whichRes = await execFileAsync('which', [bin], { timeout: 3000 });
                    resolvedPath = whichRes.stdout.trim() || bin;
                }
                catch {
                    resolvedPath = null;
                }
                if (!resolvedPath && !bin.includes('/')) {
                    const info = {
                        installed: false,
                        path: null,
                        version: null,
                        versionWarning: `Binary "${bin}" not found in PATH.`,
                    };
                    this.binaryCache = info;
                    return info;
                }
                try {
                    const verRes = await execFileAsync(resolvedPath ?? bin, ['--version'], { timeout: 5000 });
                    const rawVer = verRes.stdout.trim().split(/\s+/)[0] ?? null;
                    const below = isVersionBelow(rawVer, MIN_RECOMMENDED_AGY_VERSION);
                    const info = {
                        installed: true,
                        path: resolvedPath ?? bin,
                        version: rawVer,
                        versionWarning: below
                            ? `agy ${rawVer} is below recommended ${MIN_RECOMMENDED_AGY_VERSION}; upgrade recommended for reliable ACP cancellation & subagents.`
                            : null,
                    };
                    this.binaryCache = info;
                    return info;
                }
                catch (err) {
                    const info = {
                        installed: false,
                        path: resolvedPath,
                        version: null,
                        versionWarning: `Failed to execute "${bin} --version": ${err instanceof Error ? err.message : String(err)}`,
                    };
                    this.binaryCache = info;
                    return info;
                }
            }
            finally {
                this.binaryProbePromise = undefined;
            }
        })();
        return this.binaryProbePromise;
    }
    getCachedModels() {
        return this.mainLink?.catalog.models ?? [];
    }
    getCachedCatalogState() {
        return this.mainLink?.catalog;
    }
    currentLink() {
        return this.mainLink?.closed ? undefined : this.mainLink;
    }
    async ensureLink(signal) {
        if (this.disposed)
            throw new Error('dsh-agy-acp: process pool is disposed');
        if (this.mainLink && !this.mainLink.closed)
            return this.mainLink;
        if (this.connectPromise)
            return this.connectPromise;
        this.connectPromise = (async () => {
            const bin = this.getAgyBin();
            const child = spawn(bin, ['acp', '--process-per-session', '--stdio'], {
                stdio: ['pipe', 'pipe', 'pipe'],
                env: process.env,
            });
            let spawnError;
            const onSpawnError = (err) => {
                spawnError = err;
                if (this.mainLink === link)
                    this.mainLink = undefined;
            };
            child.once('error', onSpawnError);
            child.stderr.on('data', (chunk) => {
                const msg = chunk.toString('utf8').trim();
                if (msg)
                    this.ctx.logger.debug(`[agy-acp stderr] ${msg}`);
            });
            const link = new AcpAgentLink(child, (catalog) => this.onCatalogUpdated(catalog.models), () => {
                if (this.mainLink === link)
                    this.mainLink = undefined;
            }, 
            // Saved ACP session ids are valid only for the process that created them, so
            // every spawned link carries a fresh identity instead of a process-local number.
            { identity: randomUUID() });
            let onSpawnReject;
            const spawnPromise = new Promise((_resolve, reject) => {
                onSpawnReject = reject;
                child.once('error', reject);
            });
            const connectSignal = signal
                ? AbortSignal.any([signal, this.disposeController.signal])
                : this.disposeController.signal;
            try {
                await Promise.race([link.initialize(connectSignal), spawnPromise]);
                if (spawnError !== undefined)
                    throw spawnError;
                // A dispose() that raced this connect must not leave a live agent process behind.
                if (this.disposed)
                    throw new Error('dsh-agy-acp: process pool was disposed during connect');
                this.mainLink = link;
                return link;
            }
            catch (err) {
                await link.close().catch(() => { });
                if (this.disposed)
                    throw new Error('dsh-agy-acp: process pool was disposed during connect');
                throw err;
            }
            finally {
                child.off('error', onSpawnError);
                if (onSpawnReject)
                    child.off('error', onSpawnReject);
                this.connectPromise = undefined;
            }
        })();
        return this.connectPromise;
    }
    /**
     * Ensure the catalog and each advertised model's real `thought_level` options
     * are populated using an ephemeral discovery session, then release it.
     */
    async discoverModels(cwd, signal) {
        const discoverySignal = signal
            ? AbortSignal.any([signal, this.disposeController.signal])
            : this.disposeController.signal;
        const link = await this.ensureLink(discoverySignal);
        if (link.catalog.models.length > 0 && this.discoveredLinkIdentity === link.identity) {
            return link.catalog.models;
        }
        if (this.discoveryPromise)
            return this.discoveryPromise;
        const run = (async () => {
            const discovery = await link.newSession(cwd, discoverySignal);
            try {
                const modelOptionId = link.catalog.modelOptionId;
                if (modelOptionId) {
                    for (const model of [...link.catalog.models]) {
                        if (discoverySignal.aborted || link.closed)
                            break;
                        if (link.hasObservedModelEfforts(model.id))
                            continue;
                        try {
                            await link.setConfigOption(discovery.sessionId, modelOptionId, model.id, discoverySignal);
                        }
                        catch (err) {
                            this.ctx.logger?.debug?.(`[agy-acp] model effort probe skipped for ${model.id}: ${err instanceof Error ? err.message : String(err)}`);
                        }
                    }
                }
                if (link.catalog.models.length > 0) {
                    this.discoveredLinkIdentity = link.identity;
                }
                return link.catalog.models;
            }
            finally {
                if (link.supportsCloseSession && !link.closed) {
                    await link.closeSession(discovery.sessionId, AbortSignal.timeout(3000)).catch(() => { });
                }
            }
        })();
        this.discoveryPromise = run;
        try {
            return await run;
        }
        finally {
            if (this.discoveryPromise === run)
                this.discoveryPromise = undefined;
        }
    }
    /**
     * Re-probe live available commands/skills using an ephemeral session on the
     * current link (each `session/new` spawns a fresh worker that re-scans disk).
     */
    async refreshCommands(cwd, signal) {
        if (!signal) {
            const existing = this.refreshByCwd.get(cwd);
            if (existing)
                return existing;
        }
        const refreshSignal = signal
            ? AbortSignal.any([signal, this.disposeController.signal])
            : this.disposeController.signal;
        const run = (async () => {
            const link = await this.ensureLink(refreshSignal);
            const probe = await link.newSession(cwd, refreshSignal);
            try {
                return link.getSessionCommands(probe.sessionId);
            }
            finally {
                if (link.supportsCloseSession && !link.closed) {
                    await link.closeSession(probe.sessionId, AbortSignal.timeout(3000)).catch(() => { });
                }
            }
        })();
        this.activeRefreshes.add(run);
        if (!signal)
            this.refreshByCwd.set(cwd, run);
        try {
            return await run;
        }
        finally {
            this.activeRefreshes.delete(run);
            if (!signal && this.refreshByCwd.get(cwd) === run) {
                this.refreshByCwd.delete(cwd);
            }
        }
    }
    async dispose() {
        this.disposed = true;
        this.disposeController.abort(new Error('dsh-agy-acp: process pool is disposed'));
        // A connect, discovery, or refresh pass in flight aborts and closes itself once disposed.
        await this.connectPromise?.catch(() => { });
        await this.discoveryPromise?.catch(() => { });
        await Promise.allSettled([...this.activeRefreshes]);
        this.refreshByCwd.clear();
        this.discoveredLinkIdentity = undefined;
        const link = this.mainLink;
        this.mainLink = undefined;
        if (link) {
            await link.close().catch(() => { });
        }
    }
}
//# sourceMappingURL=process-pool.js.map