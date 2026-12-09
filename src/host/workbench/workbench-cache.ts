/**
 * Bounded LRU snapshot cache with per-session version isolation, per-session
 * roster memoization, and single-flight deduplication with generation guards.
 *
 * @module host/workbench/workbench-cache
 */
import type { AgyWorkbenchSnapshot } from '../../shared/workbench-contracts.js'
import { createRosterMemo, type RosterMemo } from './swarm-fingerprint.js'

export const DEFAULT_MAX_CACHE_ENTRIES = 64

export interface WorkbenchCacheOptions {
  readonly maxEntries?: number
}

export interface CachedSnapshotEntry<TSnapshot> {
  readonly fingerprint: string
  readonly snapshot: TSnapshot
}

interface InFlightEntry<TSnapshot> {
  readonly gen: string
  readonly promise: Promise<TSnapshot>
}

export class WorkbenchSnapshotCache<TSnapshot = AgyWorkbenchSnapshot> {
  private readonly maxEntries: number
  private readonly snapshots = new Map<string, CachedSnapshotEntry<TSnapshot>>()
  private readonly rosterMemos = new Map<string, RosterMemo>()
  private readonly sessionVersions = new Map<string, number>()
  private readonly inFlight = new Map<string, InFlightEntry<TSnapshot>>()
  private globalVersion = 0

  constructor(options?: WorkbenchCacheOptions) {
    const raw = options?.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES
    this.maxEntries = Number.isFinite(raw) ? Math.max(1, Math.floor(raw)) : DEFAULT_MAX_CACHE_ENTRIES
  }

  get size(): number {
    return this.snapshots.size
  }

  getRosterMemo(sessionId: string): RosterMemo {
    let memo = this.rosterMemos.get(sessionId)
    if (!memo) {
      memo = createRosterMemo()
      this.rosterMemos.set(sessionId, memo)
    }
    return memo
  }

  versionTag(sessionId: string): string {
    return `${this.globalVersion}:${this.sessionVersions.get(sessionId) ?? 0}`
  }

  invalidate(sessionId?: string): void {
    if (sessionId !== undefined) {
      this.sessionVersions.set(sessionId, (this.sessionVersions.get(sessionId) ?? 0) + 1)
      this.snapshots.delete(sessionId)
      this.inFlight.delete(sessionId)
      return
    }
    this.globalVersion += 1
    this.snapshots.clear()
    this.rosterMemos.clear()
    this.sessionVersions.clear()
    this.inFlight.clear()
  }

  clearSession(sessionId: string): void {
    this.invalidate(sessionId)
    this.rosterMemos.delete(sessionId)
  }

  get(sessionId: string, fingerprint: string): TSnapshot | undefined {
    const entry = this.snapshots.get(sessionId)
    if (!entry || entry.fingerprint !== fingerprint) return undefined
    // Promote hit to Map tail for O(1) LRU ordering.
    this.snapshots.delete(sessionId)
    this.snapshots.set(sessionId, entry)
    return entry.snapshot
  }

  set(sessionId: string, fingerprint: string, snapshot: TSnapshot): void {
    if (this.snapshots.has(sessionId)) {
      this.snapshots.delete(sessionId)
    }
    this.snapshots.set(sessionId, { fingerprint, snapshot })
    while (this.snapshots.size > this.maxEntries) {
      const oldestSessionId = this.snapshots.keys().next().value
      if (oldestSessionId === undefined) break
      this.snapshots.delete(oldestSessionId)
      this.rosterMemos.delete(oldestSessionId)
    }
  }

  runSingleFlight(
    sessionId: string,
    load: (gen: string) => Promise<CachedSnapshotEntry<TSnapshot>>,
  ): Promise<TSnapshot> {
    const gen = this.versionTag(sessionId)
    const existing = this.inFlight.get(sessionId)
    if (existing && existing.gen === gen) return existing.promise

    let current: Promise<TSnapshot> | undefined
    let settled = false
    const promise = (async (): Promise<TSnapshot> => {
      try {
        const { fingerprint, snapshot } = await load(gen)
        if (this.versionTag(sessionId) === gen) {
          this.set(sessionId, fingerprint, snapshot)
        }
        return snapshot
      } finally {
        settled = true
        if (current && this.inFlight.get(sessionId)?.promise === current) {
          this.inFlight.delete(sessionId)
        }
      }
    })()
    current = promise

    if (!settled && this.versionTag(sessionId) === gen) {
      this.inFlight.set(sessionId, { gen, promise })
    }
    return promise
  }
}
