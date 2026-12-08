/**
 * Per-session AGY skill store with single-flight fetches, revision tracking,
 * cooldown-throttled revalidation, and EngineStore lifecycle synchronization.
 *
 * @module client/features/agy-skills/store
 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  AGY_PROVIDER_ID,
  API_COMMANDS_PATH,
  DSH_COMMAND_GROUP_NAMES,
} from '../../../shared/constants.js'
import type { AgyAvailableCommand, AgyCommandsSnapshot } from '../../../shared/contracts.js'
import type { RuntimeFamily } from '../../../shared/family.js'
import type { EngineStore } from '../engine-toggle/store.js'
import { filterAgySkillNames } from './search.js'

const DEFAULT_REVALIDATE_COOLDOWN_MS = 2_000
const MAX_TRACKED_SESSIONS = 64

interface SessionSkillEntry {
  settled?: readonly AgyAvailableCommand[]
  revision?: number
  lastFetchedAt: number
  fetchedWhileOptimistic: boolean
  seq: number
  inFlight?: Promise<readonly AgyAvailableCommand[]>
  abort?: AbortController
}

interface ViewRecord {
  readonly family: RuntimeFamily
  readonly locked: boolean
  readonly optimistic: boolean
}

export interface AgySkillStoreDeps {
  readonly engine: EngineStore
  readonly cooldownMs?: number
  readonly now?: () => number
  readonly onLeaveAgySession?: (sessionId: SessionId) => void
}

function sameSkills(
  left: readonly AgyAvailableCommand[] | undefined,
  right: readonly AgyAvailableCommand[] | undefined,
): boolean {
  if (left === right) return true
  if (!left || !right || left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!
    const b = right[i]!
    if (a.name !== b.name || a.description !== b.description || a.inputHint !== b.inputHint) {
      return false
    }
  }
  return true
}

function extractSkills(payload: AgyCommandsSnapshot): readonly AgyAvailableCommand[] {
  const raw = Array.isArray(payload.skills) ? payload.skills : payload.commands
  if (!Array.isArray(raw)) return []
  return raw.filter((cmd) => Boolean(cmd && typeof cmd.name === 'string' && !DSH_COMMAND_GROUP_NAMES.has(cmd.name)))
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal, fallback: T): Promise<T> {
  if (signal.aborted) return Promise.resolve(fallback)
  return new Promise<T>((resolve) => {
    const onAbort = () => resolve(fallback)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(signal.aborted ? fallback : value)
      },
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve(fallback)
      },
    )
  })
}

export class AgySkillStore {
  private readonly entries = new Map<SessionId, SessionSkillEntry>()
  private readonly lexiconListeners = new Map<SessionId, Set<() => void>>()
  private readonly lastViews = new Map<SessionId, ViewRecord>()
  private readonly cooldownMs: number
  private readonly now: () => number
  private readonly unsubEngine: () => void
  private disposed = false

  constructor(private readonly deps: AgySkillStoreDeps) {
    this.cooldownMs = deps.cooldownMs ?? DEFAULT_REVALIDATE_COOLDOWN_MS
    this.now = deps.now ?? Date.now
    this.unsubEngine = deps.engine.subscribe(() => this.handleEngineChange())
  }

  private pruneSessionMaps(protectedId?: SessionId): void {
    const activeId = this.deps.engine.getSnapshot().sessionId
    const tryEvictFrom = (keys: Iterable<SessionId>, limit: number, size: () => number) => {
      if (size() <= limit) return
      for (const id of keys) {
        if (size() <= limit) break
        if (id === activeId || id === protectedId) continue
        if (this.lexiconListeners.has(id)) continue
        const entry = this.entries.get(id)
        if (entry?.inFlight) continue
        entry?.abort?.abort()
        this.entries.delete(id)
        this.lastViews.delete(id)
      }
    }
    tryEvictFrom([...this.entries.keys()], MAX_TRACKED_SESSIONS, () => this.entries.size)
    tryEvictFrom([...this.lastViews.keys()], MAX_TRACKED_SESSIONS, () => this.lastViews.size)
  }

  private getOrCreateEntry(sessionId: SessionId): SessionSkillEntry {
    let entry = this.entries.get(sessionId)
    if (!entry) {
      entry = { lastFetchedAt: 0, fetchedWhileOptimistic: false, seq: 0 }
      this.entries.set(sessionId, entry)
      this.pruneSessionMaps(sessionId)
    }
    return entry
  }

  private recordView(sessionId: SessionId): ViewRecord {
    const view = this.deps.engine.viewOf(sessionId)
    const rec: ViewRecord = { family: view.family, locked: view.locked, optimistic: view.optimistic }
    this.lastViews.set(sessionId, rec)
    if (this.lastViews.size > MAX_TRACKED_SESSIONS) this.pruneSessionMaps(sessionId)
    return rec
  }

  isAgySession(sessionId: SessionId): boolean {
    return this.deps.engine.viewOf(sessionId).family === AGY_PROVIDER_ID
  }

  notifyLexicon(sessionId: SessionId): void {
    const listeners = this.lexiconListeners.get(sessionId)
    if (!listeners) return
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (error) {
        console.error('[agy-acp] agy-skill lexicon listener failed:', error)
      }
    }
  }

  subscribeLexicon(sessionId: SessionId, listener: () => void): () => void {
    this.recordView(sessionId)
    let set = this.lexiconListeners.get(sessionId)
    if (!set) {
      set = new Set()
      this.lexiconListeners.set(sessionId, set)
    }
    set.add(listener)
    return () => {
      const current = this.lexiconListeners.get(sessionId)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) this.lexiconListeners.delete(sessionId)
    }
  }

  lexicon(sessionId: SessionId): readonly string[] | undefined {
    this.recordView(sessionId)
    if (this.disposed || !this.isAgySession(sessionId)) return undefined
    const settled = this.entries.get(sessionId)?.settled
    return settled ? settled.map((item) => item.name) : undefined
  }

  warm(sessionId: SessionId): void {
    this.recordView(sessionId)
    if (this.disposed || !this.isAgySession(sessionId)) return
    void this.fetchForSession(sessionId).catch(() => {})
  }

  async candidates(sessionId: SessionId, query: string, signal: AbortSignal): Promise<readonly AgyAvailableCommand[]> {
    this.recordView(sessionId)
    if (this.disposed || signal.aborted || !this.isAgySession(sessionId)) return []
    const entry = this.entries.get(sessionId)
    if (entry?.settled !== undefined) {
      if (this.now() - entry.lastFetchedAt >= this.cooldownMs) {
        void this.fetchForSession(sessionId).catch(() => {})
      }
      return filterAgySkillNames(entry.settled, query)
    }
    const items = await raceWithSignal(this.fetchForSession(sessionId), signal, [] as readonly AgyAvailableCommand[])
    if (signal.aborted || !this.isAgySession(sessionId)) return []
    return filterAgySkillNames(items, query)
  }

  fetchForSession(sessionId: SessionId, options: { readonly force?: boolean } = {}): Promise<readonly AgyAvailableCommand[]> {
    this.recordView(sessionId)
    if (this.disposed || !this.isAgySession(sessionId)) return Promise.resolve([])
    const entry = this.getOrCreateEntry(sessionId)
    if (entry.inFlight) {
      if (!options.force) return entry.inFlight
      entry.abort?.abort()
    }

    const abort = new AbortController()
    const seq = (entry.seq += 1)
    const wasOptimistic = this.deps.engine.viewOf(sessionId).optimistic
    entry.fetchedWhileOptimistic = wasOptimistic
    entry.abort = abort

    const promise = (async (): Promise<readonly AgyAvailableCommand[]> => {
      try {
        const res = await fetch(`${API_COMMANDS_PATH}?sessionId=${encodeURIComponent(String(sessionId))}`, {
          credentials: 'same-origin',
          signal: abort.signal,
        })
        if (!res.ok) {
          if (!this.disposed && !abort.signal.aborted && entry.seq === seq) {
            entry.lastFetchedAt = this.now()
          }
          return entry.settled ?? []
        }
        const payload = (await res.json()) as AgyCommandsSnapshot
        if (this.disposed || abort.signal.aborted || entry.seq !== seq) {
          return entry.settled ?? []
        }
        const nextSkills = extractSkills(payload)
        const nextRev = payload.commandsRevision
        const stillOptimistic = this.deps.engine.viewOf(sessionId).optimistic
        const changed = entry.settled === undefined
          || !sameSkills(entry.settled, nextSkills)
          || (nextRev !== undefined && nextRev !== entry.revision)

        entry.lastFetchedAt = this.now()
        entry.fetchedWhileOptimistic = stillOptimistic
        if (changed) {
          entry.settled = nextSkills
          if (nextRev !== undefined) entry.revision = nextRev
          if (this.isAgySession(sessionId)) this.notifyLexicon(sessionId)
        }
        return entry.settled ?? nextSkills
      } catch {
        if (!this.disposed && !abort.signal.aborted && entry.seq === seq) {
          entry.lastFetchedAt = this.now()
        }
        return entry.settled ?? []
      } finally {
        if (entry.seq === seq) {
          entry.inFlight = undefined
          entry.abort = undefined
        }
      }
    })()

    entry.inFlight = promise
    return promise
  }

  private handleEngineChange(): void {
    if (this.disposed) return
    const tracked = new Set<SessionId>([
      ...this.lastViews.keys(),
      ...this.lexiconListeners.keys(),
      ...this.entries.keys(),
    ])
    const currentId = this.deps.engine.getSnapshot().sessionId
    if (currentId !== undefined) tracked.add(currentId)

    for (const sessionId of tracked) {
      const prev = this.lastViews.get(sessionId)
      const view = this.deps.engine.viewOf(sessionId)
      const next: ViewRecord = { family: view.family, locked: view.locked, optimistic: view.optimistic }
      this.lastViews.set(sessionId, next)
      if (!prev) continue

      const entry = this.entries.get(sessionId)
      const familyChanged = prev.family !== next.family
      const becameLocked = !prev.locked && next.locked
      const settledOptimistic = prev.optimistic && !next.optimistic && entry?.fetchedWhileOptimistic === true

      if (familyChanged) {
        if (next.family !== AGY_PROVIDER_ID) {
          entry?.abort?.abort()
          if (prev.family === AGY_PROVIDER_ID) {
            this.deps.onLeaveAgySession?.(sessionId)
          }
        } else if (!entry?.settled) {
          void this.fetchForSession(sessionId).catch(() => {})
        }
        this.notifyLexicon(sessionId)
      } else if (next.family === AGY_PROVIDER_ID && (becameLocked || settledOptimistic)) {
        void this.fetchForSession(sessionId, { force: true }).catch(() => {})
      }
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unsubEngine()
    for (const entry of this.entries.values()) {
      entry.abort?.abort()
    }
    this.entries.clear()
    this.lexiconListeners.clear()
    this.lastViews.clear()
  }
}
