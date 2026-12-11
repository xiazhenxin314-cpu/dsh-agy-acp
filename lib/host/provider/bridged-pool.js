/**
 * Manages isolated `agy acp --process-per-session --stdio --disable-telemetry`
 * child links for bridged DSH models.
 *
 * Each active `(provider, model)` route gets:
 * - An ephemeral isolated `HOME` dir (never touches the user's real `~/.gemini` OAuth).
 * - Its own loopback route token (`GEMINI_API_KEY` + `GOOGLE_GEMINI_BASE_URL`).
 * - Official ACP `authenticate('gemini-api-key')` handshake.
 *
 * @module host/provider/bridged-pool
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpAgentLink } from '../acp/agent-link.js';
function raceWithAbort(promise, signal) {
    if (!signal)
        return promise;
    if (signal.aborted) {
        return Promise.reject(signal.reason ?? new Error('dsh-agy-acp/provider: connection aborted'));
    }
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(signal.reason ?? new Error('dsh-agy-acp/provider: connection aborted'));
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then((val) => {
            signal.removeEventListener('abort', onAbort);
            resolve(val);
        }, (err) => {
            signal.removeEventListener('abort', onAbort);
            reject(err);
        });
    });
}
export class BridgedAcpPool {
    ctx;
    loopback;
    getAgyBin;
    resolveTarget;
    entries = new Map();
    disposeController = new AbortController();
    disposed = false;
    constructor(ctx, loopback, getAgyBin, resolveTarget) {
        this.ctx = ctx;
        this.loopback = loopback;
        this.getAgyBin = getAgyBin;
        this.resolveTarget = resolveTarget;
    }
    async ensureLink(ref, explicitEffort, signal) {
        if (this.disposed)
            throw new Error('dsh-agy-acp/provider: bridged pool is disposed');
        if (signal?.aborted)
            throw (signal.reason ?? new Error('dsh-agy-acp/provider: connection aborted'));
        const key = `${ref.provider}\0${ref.model}`;
        const target = await raceWithAbort(this.resolveTarget(ref, explicitEffort), signal);
        if (this.disposed)
            throw new Error('dsh-agy-acp/provider: bridged pool is disposed');
        let entry = this.entries.get(key);
        if (!entry) {
            entry = {};
            this.entries.set(key, entry);
        }
        entry.route?.updateTarget(target);
        if (entry.link && !entry.link.closed)
            return entry.link;
        if (entry.connectPromise)
            return raceWithAbort(entry.connectPromise, signal);
        entry.connectPromise = (async () => {
            const route = entry.route ?? await this.loopback.registerRoute(target);
            entry.route = route;
            route.updateTarget(target);
            const isolatedHome = entry.isolatedHome ?? join(tmpdir(), `dsh-agy-provider-${randomUUID()}`);
            entry.isolatedHome = isolatedHome;
            await mkdir(join(isolatedHome, '.gemini', 'antigravity-cli'), { recursive: true });
            const bin = this.getAgyBin();
            const child = spawn(bin, ['acp', '--process-per-session', '--stdio', '--disable-telemetry'], {
                stdio: ['pipe', 'pipe', 'pipe'],
                env: {
                    ...process.env,
                    HOME: isolatedHome,
                    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
                    GEMINI_API_KEY: route.routeToken,
                    GOOGLE_GEMINI_BASE_URL: route.baseUrl,
                },
            });
            let spawnError;
            const onSpawnError = (err) => {
                spawnError = err;
                if (entry.link === link)
                    entry.link = undefined;
            };
            child.once('error', onSpawnError);
            child.stderr.on('data', (chunk) => {
                const msg = chunk.toString('utf8').trim();
                if (msg)
                    this.ctx.logger?.debug?.(`[agy-acp-provider stderr] ${msg}`);
            });
            const link = new AcpAgentLink(child, undefined, () => {
                if (entry.link === link)
                    entry.link = undefined;
            }, {
                identity: `dsh-bridge:${randomUUID()}`,
                // The child runs under an isolated HOME, so its conversation
                // database lives there instead of the process default.
                conversationDataRoot: join(isolatedHome, '.gemini', 'antigravity-cli'),
            });
            let onSpawnReject;
            const spawnPromise = new Promise((_resolve, reject) => {
                onSpawnReject = reject;
                child.once('error', reject);
            });
            const connectSignal = this.disposeController.signal;
            try {
                await Promise.race([link.initialize(connectSignal), spawnPromise]);
                if (spawnError !== undefined)
                    throw spawnError;
                await Promise.race([link.authenticate('gemini-api-key', connectSignal), spawnPromise]);
                if (spawnError !== undefined)
                    throw spawnError;
                if (this.disposed)
                    throw new Error('dsh-agy-acp/provider: bridged pool disposed during connect');
                entry.link = link;
                return link;
            }
            catch (err) {
                await link.close().catch(() => { });
                throw err;
            }
            finally {
                child.off('error', onSpawnError);
                if (onSpawnReject)
                    child.off('error', onSpawnReject);
                entry.connectPromise = undefined;
            }
        })();
        return raceWithAbort(entry.connectPromise, signal);
    }
    async dispose() {
        this.disposed = true;
        this.disposeController.abort(new Error('dsh-agy-acp/provider: bridged pool disposed'));
        const entries = [...this.entries.values()];
        this.entries.clear();
        await Promise.allSettled(entries.map(async (entry) => {
            await entry.connectPromise?.catch(() => { });
            entry.route?.release();
            await entry.link?.close().catch(() => { });
            if (entry.isolatedHome) {
                await rm(entry.isolatedHome, { recursive: true, force: true }).catch(() => { });
            }
        }));
    }
}
//# sourceMappingURL=bridged-pool.js.map