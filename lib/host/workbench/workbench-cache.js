import { createRosterMemo } from './swarm-fingerprint.js';
export const DEFAULT_MAX_CACHE_ENTRIES = 64;
export class WorkbenchSnapshotCache {
    maxEntries;
    snapshots = new Map();
    rosterMemos = new Map();
    sessionVersions = new Map();
    inFlight = new Map();
    globalVersion = 0;
    constructor(options) {
        const raw = options?.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
        this.maxEntries = Number.isFinite(raw) ? Math.max(1, Math.floor(raw)) : DEFAULT_MAX_CACHE_ENTRIES;
    }
    get size() {
        return this.snapshots.size;
    }
    getRosterMemo(sessionId) {
        let memo = this.rosterMemos.get(sessionId);
        if (!memo) {
            memo = createRosterMemo();
            this.rosterMemos.set(sessionId, memo);
        }
        return memo;
    }
    versionTag(sessionId) {
        return `${this.globalVersion}:${this.sessionVersions.get(sessionId) ?? 0}`;
    }
    invalidate(sessionId) {
        if (sessionId !== undefined) {
            this.sessionVersions.set(sessionId, (this.sessionVersions.get(sessionId) ?? 0) + 1);
            this.snapshots.delete(sessionId);
            this.inFlight.delete(sessionId);
            return;
        }
        this.globalVersion += 1;
        this.snapshots.clear();
        this.rosterMemos.clear();
        this.sessionVersions.clear();
        this.inFlight.clear();
    }
    clearSession(sessionId) {
        this.invalidate(sessionId);
        this.rosterMemos.delete(sessionId);
    }
    get(sessionId, fingerprint) {
        const entry = this.snapshots.get(sessionId);
        if (!entry || entry.fingerprint !== fingerprint)
            return undefined;
        // Promote hit to Map tail for O(1) LRU ordering.
        this.snapshots.delete(sessionId);
        this.snapshots.set(sessionId, entry);
        return entry.snapshot;
    }
    set(sessionId, fingerprint, snapshot) {
        if (this.snapshots.has(sessionId)) {
            this.snapshots.delete(sessionId);
        }
        this.snapshots.set(sessionId, { fingerprint, snapshot });
        while (this.snapshots.size > this.maxEntries) {
            const oldestSessionId = this.snapshots.keys().next().value;
            if (oldestSessionId === undefined)
                break;
            this.snapshots.delete(oldestSessionId);
            this.rosterMemos.delete(oldestSessionId);
        }
    }
    runSingleFlight(sessionId, load) {
        const gen = this.versionTag(sessionId);
        const existing = this.inFlight.get(sessionId);
        if (existing && existing.gen === gen)
            return existing.promise;
        let current;
        let settled = false;
        const promise = (async () => {
            try {
                const { fingerprint, snapshot } = await load(gen);
                if (this.versionTag(sessionId) === gen) {
                    this.set(sessionId, fingerprint, snapshot);
                }
                return snapshot;
            }
            finally {
                settled = true;
                if (current && this.inFlight.get(sessionId)?.promise === current) {
                    this.inFlight.delete(sessionId);
                }
            }
        })();
        current = promise;
        if (!settled && this.versionTag(sessionId) === gen) {
            this.inFlight.set(sessionId, { gen, promise });
        }
        return promise;
    }
}
//# sourceMappingURL=workbench-cache.js.map