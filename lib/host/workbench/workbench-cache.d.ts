/**
 * Bounded LRU snapshot cache with per-session version isolation, per-session
 * roster memoization, and single-flight deduplication with generation guards.
 *
 * @module host/workbench/workbench-cache
 */
import type { AgyWorkbenchSnapshot } from '../../shared/workbench-contracts.js';
import { type RosterMemo } from './swarm-fingerprint.js';
export declare const DEFAULT_MAX_CACHE_ENTRIES = 64;
export interface WorkbenchCacheOptions {
    readonly maxEntries?: number;
}
export interface CachedSnapshotEntry<TSnapshot> {
    readonly fingerprint: string;
    readonly snapshot: TSnapshot;
}
export declare class WorkbenchSnapshotCache<TSnapshot = AgyWorkbenchSnapshot> {
    private readonly maxEntries;
    private readonly snapshots;
    private readonly rosterMemos;
    private readonly sessionVersions;
    private readonly inFlight;
    private globalVersion;
    constructor(options?: WorkbenchCacheOptions);
    get size(): number;
    getRosterMemo(sessionId: string): RosterMemo;
    versionTag(sessionId: string): string;
    invalidate(sessionId?: string): void;
    clearSession(sessionId: string): void;
    get(sessionId: string, fingerprint: string): TSnapshot | undefined;
    set(sessionId: string, fingerprint: string, snapshot: TSnapshot): void;
    runSingleFlight(sessionId: string, load: (gen: string) => Promise<CachedSnapshotEntry<TSnapshot>>): Promise<TSnapshot>;
}
