import { AsyncLocalStorage } from 'node:async_hooks';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { z as zod } from 'zod';
import { AGY_PROVIDER_ID } from '../../shared/constants.js';
import { classifyEngineHistory, engineStateSchema, } from '../gate/engine-state.js';
import { getOptionalService } from '../service-lookup.js';
const sessionRecordSchema = zod.object({
    acpSessionId: zod.string().min(1),
    cwd: zod.string().min(1),
    syncedMessageCount: zod.number().int().nonnegative(),
    lastSurfaceReplaceGeneration: zod.number().int().nonnegative(),
    currentModel: zod.string().optional(),
    currentEffort: zod.string().optional(),
    linkIdentity: zod.string().min(1).optional(),
});
const AGY_DOMAIN_SPEC = defineDomain({
    name: 'agy_acp',
    // Version 3 replaces the process-local `linkGeneration` counter of version 2
    // with a per-link `linkIdentity`. Version-1 and version-2 rows stay readable;
    // they carry no identity, so they are simply never reused — the safe default.
    version: 3,
    compatibleVersions: [1, 2],
    layout: 'per-record',
    invalidRecords: 'backup-and-skip',
    tables: {
        sessions: domainTable(sessionRecordSchema),
    },
});
// Not a derived cache: a bad authoritative row must fail closed, not be backed up and skipped.
const ENGINE_DOMAIN = defineDomain({
    name: 'agy_acp_engine',
    version: 1,
    layout: 'per-record',
    tables: { engines: domainTable(engineStateSchema) },
});
export class EngineStoreUnavailable extends Error {
}
export class IncompatibleEngineHistory extends Error {
}
/** Session ids whose store lane the current async call chain already holds. */
const heldLanes = new AsyncLocalStorage();
/**
 * Durable DSH sessionId -> ACP session mapping and engine row, backed by
 * `ctx.storageDomain`. `init()` fails closed when no durable domain exists, so a
 * plugin-managed store is never silently downgraded to process memory; the
 * in-memory map only serves stores a minimal host never opened.
 */
export class AcpSessionStore {
    memory = new Map();
    domain;
    table;
    engineDomain;
    engineTable;
    classified = new WeakMap();
    lanes = new Map();
    changing = new Set();
    closed = false;
    openPromise;
    ctx;
    // A plain field, not a constructor parameter property: the repo test runner
    // (node --experimental-strip-types) rejects parameter properties.
    constructor(ctx) {
        this.ctx = ctx;
    }
    async init(targetCtx = this.ctx) {
        if (this.closed)
            throw new EngineStoreUnavailable('ACP session storage is closed.');
        if (this.openPromise)
            return this.openPromise;
        const storage = getOptionalService(targetCtx, 'storageDomain')
            ?? getOptionalService(this.ctx, 'storageDomain');
        if (!storage)
            throw new EngineStoreUnavailable('DSH durable storage is unavailable.');
        const open = async () => {
            const engines = await storage.open(ENGINE_DOMAIN);
            try {
                const sessions = await storage.open(AGY_DOMAIN_SPEC);
                try {
                    if (this.closed)
                        throw new EngineStoreUnavailable('ACP session storage is closing.');
                    const sessionsTable = sessions.table('sessions');
                    for (const [id, record] of this.memory.entries()) {
                        if (sessionsTable.get(id) === undefined) {
                            await sessionsTable.put(id, record);
                        }
                    }
                    if (this.closed)
                        throw new EngineStoreUnavailable('ACP session storage is closing.');
                    this.domain = sessions;
                    this.table = sessionsTable;
                    this.engineDomain = engines;
                    this.engineTable = engines.table('engines');
                }
                catch (error) {
                    await sessions.close();
                    throw error;
                }
            }
            catch (error) {
                // A failed open leaves the store not ready: no half-open domain, no table.
                this.domain = this.engineDomain = undefined;
                this.table = this.engineTable = undefined;
                await engines.close();
                throw error;
            }
        };
        this.openPromise = open().catch(error => { this.openPromise = undefined; throw error; });
        return this.openPromise;
    }
    get(dshSessionId) {
        return this.table ? this.table.get(dshSessionId) : this.memory.get(dshSessionId);
    }
    get engineReady() { return this.engineTable !== undefined && !this.closed; }
    readEngine(id) {
        return this.requireEngineTable().get(id);
    }
    stateOf(session) {
        const table = this.requireEngineTable();
        // A committed row is final. A pending (`turnStarted: false`) row is only a
        // desire: once the log proves a turn started — above all when it names the
        // engine that actually ran in a request/header — the log wins and the stale
        // desire stops describing the session.
        const durable = table.get(session.id);
        if (durable?.turnStarted)
            return durable;
        const history = this.engineHistory(session);
        if (history.kind !== 'compatible') {
            // A row always beats a log the reader refuses; otherwise the log refuses.
            if (durable)
                return durable;
            throw new IncompatibleEngineHistory('Session has incompatible engine history.');
        }
        const derived = history.state;
        if (derived?.turnStarted)
            return derived;
        return durable ?? derived ?? { family: 'dsh', turnStarted: false };
    }
    engineHistory(session) {
        const events = session.snapshotEvents();
        const count = events.length;
        const lastSeq = events.at(-1)?.seq;
        const cached = this.classified.get(session);
        if (cached && cached.count === count && cached.lastSeq === lastSeq) {
            return cached.history;
        }
        const history = classifyEngineHistory(events, (message) => {
            try {
                this.ctx.logger?.warn?.(message);
            }
            catch {
                // A logging failure must never turn a readable log into a refusal.
            }
        });
        this.classified.set(session, { count, lastSeq, history });
        return history;
    }
    async hydrateEngine(session) {
        const state = this.stateOf(session);
        const table = this.requireEngineTable();
        const durable = table.get(session.id);
        // Only executed (or started) state becomes durable authority. A pending
        // choice stays in the log and still routes the blank's next turn, but it
        // can never be resurrected as "this session is AGY" after the plugin was
        // removed and reinstalled while a DSH turn ran.
        if (!durable) {
            if (state.turnStarted)
                await table.put(session.id, engineStateSchema.parse(state));
            return;
        }
        // Repair a stale pending row in place with the evidence that superseded it.
        if (!durable.turnStarted && state.turnStarted)
            await table.put(session.id, engineStateSchema.parse(state));
    }
    async saveEngine(session, state) {
        const previous = this.stateOf(session);
        if (previous.turnStarted && (!state.turnStarted || previous.family !== state.family)) {
            throw new IncompatibleEngineHistory('The session engine is locked.');
        }
        await this.requireEngineTable().put(session.id, engineStateSchema.parse(state));
    }
    /**
     * Run `operation` while holding the session's lane. A nested call made by an
     * operation that already holds the lane runs inline instead of queueing behind
     * the very lock it inherits, so a transition can update the mapping row inside
     * its own lane without deadlocking.
     * @param sessionId - DSH session id the lane belongs to.
     * @param operation - work that must not interleave with another lane holder.
     * @returns the operation's own result or failure.
     */
    serialize(sessionId, operation) {
        if (heldLanes.getStore()?.has(sessionId))
            return operation();
        const run = (this.lanes.get(sessionId) ?? Promise.resolve()).then(() => {
            const held = new Set(heldLanes.getStore() ?? []);
            held.add(sessionId);
            return heldLanes.run(held, operation);
        });
        const settled = run.then(() => { }, () => { });
        this.lanes.set(sessionId, settled);
        void settled.then(() => { if (this.lanes.get(sessionId) === settled)
            this.lanes.delete(sessionId); });
        return run;
    }
    listAgyEngineIds() {
        if (!this.engineReady)
            return [];
        // Pending rows are advertised only after their own log vouches for AGY.
        // Otherwise a row left behind by an uninstalled plugin would resurface the
        // very engine the session stopped running.
        let live;
        try {
            const agents = getOptionalService(this.ctx, 'agents');
            live = new Map((agents?.list() ?? []).map((agent) => [String(agent.id), agent.session]));
        }
        catch {
            live = undefined;
        }
        return [...this.requireEngineTable().entries()].filter(([id, state]) => {
            if (state.family !== AGY_PROVIDER_ID)
                return false;
            if (state.turnStarted)
                return true;
            const session = live?.get(id);
            if (!session)
                return false;
            try {
                return this.stateOf(session).family === AGY_PROVIDER_ID;
            }
            catch {
                return false;
            }
        }).map(([id]) => id);
    }
    /** Drop an engine row; the log becomes the only remaining evidence. */
    async deleteEngine(id) {
        if (!this.engineTable || this.closed)
            throw new EngineStoreUnavailable('Engine state is not ready.');
        await this.engineTable.delete(id);
    }
    isChanging(id) { return this.changing.has(id); }
    async waitForPendingChange(id, signal, timeoutMs = 4000) {
        if (!this.changing.has(id))
            return true;
        signal?.throwIfAborted();
        const waitMs = Math.max(0, timeoutMs);
        const deadline = Date.now() + waitMs;
        let timer;
        let onAbort;
        let timedOut = false;
        const timerPromise = new Promise((resolve) => {
            timer = setTimeout(() => {
                timedOut = true;
                resolve('timeout');
            }, waitMs);
        });
        const abortPromise = signal
            ? new Promise((_, reject) => {
                onAbort = () => {
                    try {
                        signal.throwIfAborted();
                    }
                    catch (error) {
                        reject(error);
                    }
                };
                signal.addEventListener('abort', onAbort, { once: true });
            })
            : undefined;
        try {
            while (this.changing.has(id)) {
                signal?.throwIfAborted();
                if (timedOut || Date.now() >= deadline)
                    break;
                const lane = this.lanes.get(id);
                if (!lane) {
                    await Promise.resolve();
                    if (!this.changing.has(id))
                        break;
                    const racers = [timerPromise];
                    if (abortPromise)
                        racers.push(abortPromise);
                    await Promise.race(racers);
                    break;
                }
                const racers = [lane, timerPromise];
                if (abortPromise)
                    racers.push(abortPromise);
                const winner = await Promise.race(racers);
                if (winner === 'timeout')
                    break;
            }
        }
        finally {
            if (timer !== undefined)
                clearTimeout(timer);
            if (signal && onAbort)
                signal.removeEventListener('abort', onAbort);
        }
        signal?.throwIfAborted();
        return !this.changing.has(id);
    }
    mutateEngine(id, operation) {
        if (this.changing.has(id))
            return Promise.reject(new IncompatibleEngineHistory('Engine change already in progress.'));
        this.changing.add(id);
        return this.serialize(id, operation).finally(() => { this.changing.delete(id); });
    }
    requireEngineTable() {
        if (!this.engineTable || this.closed)
            throw new EngineStoreUnavailable('Engine state is not ready.');
        return this.engineTable;
    }
    listSessionIds() {
        const ids = new Set(this.memory.keys());
        if (this.table) {
            for (const [k] of this.table.entries()) {
                ids.add(k);
            }
        }
        return [...ids];
    }
    async set(dshSessionId, record) {
        if (this.closed)
            throw new EngineStoreUnavailable('ACP session storage is closed.');
        const validated = sessionRecordSchema.parse(record);
        if (!this.table) {
            // Minimal profiles and tests run without `storageDomain`; there the cache is the store.
            this.memory.set(dshSessionId, validated);
            return;
        }
        // Durable first, memory second: a rejected write surfaces instead of leaving the
        // process believing a mapping is saved, and the cache never claims more than the medium.
        await this.table.put(dshSessionId, validated);
        this.memory.set(dshSessionId, validated);
    }
    async delete(dshSessionId) {
        if (this.table) {
            await this.table.delete(dshSessionId);
        }
        this.memory.delete(dshSessionId);
    }
    async close() {
        this.closed = true;
        await this.openPromise?.catch(() => { });
        await Promise.allSettled(this.lanes.values());
        await Promise.all([this.domain?.close(), this.engineDomain?.close()]);
        this.domain = this.engineDomain = undefined;
        this.table = this.engineTable = undefined;
        this.memory.clear();
    }
}
//# sourceMappingURL=session-store.js.map