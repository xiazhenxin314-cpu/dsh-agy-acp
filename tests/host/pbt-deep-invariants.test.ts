import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { AcpSessionStore } from '../../lib/host/acp/session-store.js'
import {
  classifyEngineHistory,
  ENGINE_RECORD,
  type EngineEvent,
} from '../../lib/host/gate/engine-state.js'
import { createAgyRuntimeProjectionDefinition } from '../../lib/host/gate/projection.js'
import { WorkbenchSnapshotCache } from '../../lib/host/workbench/workbench-cache.js'
import { familyOfProvider, type RuntimeFamily } from '../../lib/shared/family.js'
import { createPromptGate } from '../../src/client/features/engine-toggle/prompt-gate.ts'

function makeMulberry32(seed: number) {
  let state = seed >>> 0
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (lo: number, hi: number): number => lo + Math.floor(next() * (hi - lo + 1))
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!
  const bool = (p = 0.5): boolean => next() < p
  return { next, int, pick, bool }
}

type Rng = ReturnType<typeof makeMulberry32>

async function openInMemoryStore(): Promise<AcpSessionStore> {
  const media = new Map<string, Record<string, Record<string, unknown>>>()
  const unit = (name: string) => {
    const tables = media.get(name) ?? (Object.create(null) as Record<string, Record<string, unknown>>)
    media.set(name, tables)
    return {
      loadAll: async () => ({ tables: structuredClone(tables), global: null }),
      putRecord: async (table: string, key: string, value: unknown) => {
        ;(tables[table] ??= Object.create(null))[key] = structuredClone(value)
      },
      close: async () => {},
    }
  }
  const storage = {
    storage: { backend: { get: () => ({ kv: { open: async (spec: { name: string }) => unit(spec.name) } }) } },
    emit() {},
  }
  const store = new AcpSessionStore({
    storageDomain: new DomainFacility(storage as never, { backend: 'memory-fixture' }),
    logger: { warn: () => {} },
  } as never)
  await store.init()
  return store
}

function foldProjection(events: readonly EngineEvent[]) {
  const def = createAgyRuntimeProjectionDefinition(() => false, () => false)
  let state = def.init({ id: 'pbt-session' })
  for (const event of events) {
    state = def.apply(state, event as never)
  }
  return { state, view: def.wire.view(state) }
}

const DSH_PROVIDERS = ['deepseek', 'deepseek-official', 'openai'] as const
const DSH_MODELS = ['deepseek-chat', 'deepseek-reasoner', 'gpt-4o'] as const
const AGY_MODELS = ['gemini-3-pro', 'gemini-4-neon', 'claude-sonnet-4'] as const
const EFFORTS = [undefined, 'low', 'medium', 'high'] as const

function randomEngineEvent(rng: Rng): EngineEvent {
  const kind = rng.pick(['engine-hint', 'model/selection', 'turn/start', 'request/header'] as const)
  if (kind === 'engine-hint') {
    const family: RuntimeFamily = rng.pick(['dsh', 'agy-acp'])
    const turnStarted = rng.bool(0.3)
    const includeModel = rng.bool(0.6)
    const includeProvider = rng.bool(0.5)
    const effort = rng.pick(EFFORTS)
    return {
      type: ENGINE_RECORD,
      ignorable: true,
      data: {
        family,
        turnStarted,
        ...(includeProvider ? { provider: family === 'agy-acp' ? 'agy-acp' : rng.pick(DSH_PROVIDERS) } : {}),
        ...(includeModel ? { model: family === 'agy-acp' ? rng.pick(AGY_MODELS) : rng.pick(DSH_MODELS) } : {}),
        ...(effort ? { reasoningEffort: effort } : {}),
      },
    }
  }
  if (kind === 'model/selection') {
    const isAgy = rng.bool(0.5)
    const effort = rng.pick(EFFORTS)
    return {
      type: 'model/selection',
      data: {
        provider: isAgy ? 'agy-acp' : rng.pick(DSH_PROVIDERS),
        model: isAgy ? rng.pick(AGY_MODELS) : rng.pick(DSH_MODELS),
        ...(effort ? { reasoningEffort: effort } : {}),
      },
    }
  }
  if (kind === 'turn/start') {
    return { type: 'turn/start', data: { turn: rng.int(1, 5) } }
  }
  const isAgy = rng.bool(0.5)
  const effort = rng.pick(EFFORTS)
  return {
    type: 'request/header',
    data: {
      header: {
        config: {
          provider: isAgy ? 'agy-acp' : rng.pick(DSH_PROVIDERS),
          model: isAgy ? rng.pick(AGY_MODELS) : rng.pick(DSH_MODELS),
          ...(effort ? { reasoningEffort: effort } : {}),
        },
      },
    },
  }
}

describe('PBT: Deep Invariants (Engine Projection, WorkbenchSnapshotCache, PromptGate + AcpSessionStore)', () => {
  it('1. Engine History & Projection invariants hold across 200 seeded random event streams (no split-brain)', () => {
    // Explicit regression witness for P2-3 split-brain:
    // [plugin:agy-acp/engine { family: 'dsh', turnStarted: false }, model/selection { provider: 'agy-acp', model: 'x' }]
    const witness: EngineEvent[] = [
      { type: ENGINE_RECORD, ignorable: true, data: { family: 'dsh', turnStarted: false } },
      { type: 'model/selection', data: { provider: 'agy-acp', model: 'x' } },
    ]
    const witnessHistory = classifyEngineHistory(witness)
    const witnessProj = foldProjection(witness)
    assert.equal(witnessHistory.kind, 'compatible')
    assert.equal(witnessHistory.state?.family, 'dsh')
    assert.equal(witnessProj.view.family, 'dsh')
    assert.equal(witnessProj.view.locked, false)
    assert.equal(familyOfProvider(witnessProj.view.lockedProvider ?? undefined), 'dsh')
    assert.notEqual(witnessProj.view.lockedProvider, 'agy-acp')
    assert.notEqual(witnessProj.view.lockedModel, 'x')

    const rng = makeMulberry32(0x20260008)
    let compatibleCount = 0
    for (let trial = 0; trial < 200; trial++) {
      const length = rng.int(0, 14)
      const events: EngineEvent[] = Array.from({ length }, () => randomEngineEvent(rng))

      // Determinism: folding the same stream twice must yield deep-equal results.
      const historyA = classifyEngineHistory(events)
      const historyB = classifyEngineHistory(events)
      assert.deepEqual(historyA, historyB, `trial ${trial}: classifyEngineHistory must be deterministic`)

      const projA = foldProjection(events)
      const projB = foldProjection(events)
      assert.deepEqual(projA, projB, `trial ${trial}: projection reducer must be deterministic`)

      // A real request/header is executed evidence: it must always keep the log
      // readable and decide the family, even when a pending hint says otherwise.
      const headers = events.filter((event) => event.type === 'request/header')
      const lastHeader = headers.at(-1)
      if (lastHeader !== undefined) {
        const config = (lastHeader.data as { header: { config: { provider: string } } }).header.config
        const factFamily = familyOfProvider(config.provider)
        assert.equal(
          historyA.kind,
          'compatible',
          `trial ${trial}: an executed header must never invalidate the log for events=${JSON.stringify(events)}`,
        )
        assert.equal(
          historyA.state?.family,
          factFamily,
          `trial ${trial}: executed fact must outrank pending intent for events=${JSON.stringify(events)}`,
        )
        assert.equal(historyA.state?.turnStarted, true, `trial ${trial}: an executed header starts the turn`)
        assert.equal(
          projA.view.family,
          factFamily,
          `trial ${trial}: projection must converge on the executed fact for events=${JSON.stringify(events)}`,
        )
        assert.equal(projA.view.locked, true, `trial ${trial}: an executed header locks the projection`)
      }

      // No cross-family pollution on any stream (even invalid ones).
      if (projA.view.family !== null && projA.view.lockedProvider !== null) {
        assert.equal(
          familyOfProvider(projA.view.lockedProvider),
          projA.view.family,
          `trial ${trial}: cross-family pollution in view (${JSON.stringify(projA.view)}) for events=${JSON.stringify(events)}`,
        )
      }

      // Authority unification: whenever history is compatible, projection agrees strictly on family and lock.
      if (historyA.kind === 'compatible') {
        compatibleCount += 1
        const expectedFamily = historyA.state?.family ?? null
        const expectedLocked = Boolean(historyA.state?.turnStarted)
        assert.equal(
          projA.view.family,
          expectedFamily,
          `trial ${trial}: family mismatch (proj=${projA.view.family}, history=${expectedFamily}) for events=${JSON.stringify(events)}`,
        )
        assert.equal(
          projA.view.locked,
          expectedLocked,
          `trial ${trial}: locked mismatch (proj=${projA.view.locked}, history=${expectedLocked}) for events=${JSON.stringify(events)}`,
        )
      }
    }
    assert.ok(compatibleCount > 0, 'expected non-zero compatible streams')
  })

  it('2. WorkbenchSnapshotCache bounded LRU, session version isolation, and stale single-flight rejection (200 steps)', async () => {
    const rng = makeMulberry32(0x57b0c4ce)
    const MAX_ENTRIES = 4
    const sessions = Array.from({ length: 8 }, (_, idx) => `sess-${idx}`)
    const cache = new WorkbenchSnapshotCache<{ readonly sid: string; readonly seq: number; readonly staleMarker: boolean }>({
      maxEntries: MAX_ENTRIES,
    })

    let seqCounter = 0
    const pendingLoads: Array<{
      readonly sid: string
      readonly startVersion: string
      readonly fingerprint: string
      readonly snapshot: { readonly sid: string; readonly seq: number; readonly staleMarker: boolean }
      readonly resolve: (value: { readonly fingerprint: string; readonly snapshot: { readonly sid: string; readonly seq: number; readonly staleMarker: boolean } }) => void
      readonly promise: Promise<{ readonly sid: string; readonly seq: number; readonly staleMarker: boolean }>
    }> = []

    const assertBounded = (step: number) => {
      assert.ok(
        cache.size <= MAX_ENTRIES,
        `step ${step}: cache.size (${cache.size}) exceeded maxEntries (${MAX_ENTRIES})`,
      )
    }

    for (let step = 0; step < 200; step++) {
      const op = rng.pick(['get', 'set', 'invalidate-one', 'invalidate-all', 'clear-session', 'single-flight', 'settle-flight'] as const)
      const sid = rng.pick(sessions)

      if (op === 'set') {
        seqCounter += 1
        const fp = `fp-${seqCounter}`
        cache.set(sid, fp, { sid, seq: seqCounter, staleMarker: false })
      } else if (op === 'get') {
        const fp = `fp-${rng.int(1, Math.max(1, seqCounter))}`
        const got = cache.get(sid, fp)
        if (got) assert.equal(got.sid, sid)
      } else if (op === 'invalidate-one') {
        const before = new Map(sessions.map((id) => [id, cache.versionTag(id)]))
        cache.invalidate(sid)
        assert.notEqual(cache.versionTag(sid), before.get(sid), `step ${step}: invalidate(${sid}) must bump its own versionTag`)
        for (const other of sessions) {
          if (other !== sid) {
            assert.equal(
              cache.versionTag(other),
              before.get(other),
              `step ${step}: invalidate(${sid}) mutated unrelated session ${other} versionTag`,
            )
          }
        }
      } else if (op === 'invalidate-all') {
        cache.invalidate()
        assert.equal(cache.size, 0, `step ${step}: global invalidate() must clear cache`)
      } else if (op === 'clear-session') {
        const before = new Map(sessions.map((id) => [id, cache.versionTag(id)]))
        cache.clearSession(sid)
        for (const other of sessions) {
          if (other !== sid) {
            assert.equal(
              cache.versionTag(other),
              before.get(other),
              `step ${step}: clearSession(${sid}) mutated unrelated session ${other} versionTag`,
            )
          }
        }
      } else if (op === 'single-flight') {
        seqCounter += 1
        const startVersion = cache.versionTag(sid)
        const fingerprint = `sf-fp-${seqCounter}`
        const snapshot = { sid, seq: seqCounter, staleMarker: true }
        let release!: (value: { readonly fingerprint: string; readonly snapshot: typeof snapshot }) => void
        const deferred = new Promise<{ readonly fingerprint: string; readonly snapshot: typeof snapshot }>((resolve) => {
          release = resolve
        })
        const promise = cache.runSingleFlight(sid, async () => deferred)
        pendingLoads.push({ sid, startVersion, fingerprint, snapshot, resolve: release, promise })

        // Randomly trigger in-flight invalidation on the same session to stress generation guard.
        if (rng.bool(0.55)) {
          cache.invalidate(sid)
        }
      } else if (op === 'settle-flight' && pendingLoads.length > 0) {
        const idx = rng.int(0, pendingLoads.length - 1)
        const item = pendingLoads.splice(idx, 1)[0]!
        const invalidatedBeforeSettle = cache.versionTag(item.sid) !== item.startVersion
        item.resolve({ fingerprint: item.fingerprint, snapshot: item.snapshot })
        await item.promise
        if (invalidatedBeforeSettle) {
          assert.equal(
            cache.get(item.sid, item.fingerprint),
            undefined,
            `step ${step}: stale single-flight result for ${item.sid} wrote back into cache after invalidation`,
          )
        }
      }

      assertBounded(step)
    }

    // Drain any remaining in-flight loads and verify stale results never poison the cache.
    for (const item of pendingLoads) {
      const invalidatedBeforeSettle = cache.versionTag(item.sid) !== item.startVersion
      item.resolve({ fingerprint: item.fingerprint, snapshot: item.snapshot })
      await item.promise
      if (invalidatedBeforeSettle) {
        assert.equal(
          cache.get(item.sid, item.fingerprint),
          undefined,
          `drain: stale single-flight result for ${item.sid} wrote back into cache after invalidation`,
        )
      }
      assertBounded(200)
    }
  })

  it('3. PromptGate + AcpSessionStore.waitForPendingChange concurrent interleaving (80 trials, zero deadlock/hang)', async () => {
    const rng = makeMulberry32(0x9a7e5708)
    const store = await openInMemoryStore()
    try {
      for (let trial = 0; trial < 80; trial++) {
        const sid = `gate-sess-${trial}`
        const session = Session.create(SessionId(sid))
        const targetFamily: RuntimeFamily = rng.pick(['dsh', 'agy-acp'])
        const targetModel = targetFamily === 'agy-acp' ? rng.pick(AGY_MODELS) : rng.pick(DSH_MODELS)

        const lifetime = new AbortController()
        const promptAbort = new AbortController()
        const listeners = new Set<() => void>()
        const notify = () => {
          for (const fn of [...listeners]) fn()
        }

        let carryPending = rng.bool(0.6)
        let mutationPending = rng.bool(0.7)
        let releaseMutation!: () => void
        const mutationPromise = mutationPending
          ? new Promise<void>((resolve) => {
            releaseMutation = resolve
          })
          : Promise.resolve()

        const gate = createPromptGate({
          isCarryPending: (id) => id === sid && carryPending,
          isMutationPending: (id) => id === sid && mutationPending,
          waitForMutation: () => mutationPromise,
          subscribe: (fn) => {
            listeners.add(fn)
            return () => { listeners.delete(fn) }
          },
          lifetimeSignal: lifetime.signal,
          timeoutMs: 1500,
        })

        // Start a real AcpSessionStore.mutateEngine lane that persists the new family.
        const mutateDelayMs = rng.int(1, 6)
        const mutateOp = store.mutateEngine(sid, async () => {
          await new Promise<void>((resolve) => setTimeout(resolve, mutateDelayMs))
          await store.saveEngine(session, {
            family: targetFamily,
            turnStarted: false,
            model: targetModel,
          })
          return targetFamily
        })

        // Start concurrent waiters: client PromptGate + host store.waitForPendingChange.
        const shouldAbortPrompt = rng.bool(0.25)
        const shouldAbortLifetime = !shouldAbortPrompt && rng.bool(0.15)
        const gateWait = gate.awaitSessionReady(sid, promptAbort.signal)
        const hostWait = store.waitForPendingChange(sid, undefined, 2000)

        // Randomly interleave carry completion, mutation settlement, and optional abort.
        const actions: Array<() => void> = []
        if (carryPending) {
          actions.push(() => {
            carryPending = false
            notify()
          })
        }
        if (mutationPending) {
          actions.push(() => {
            mutationPending = false
            releaseMutation()
            notify()
          })
        }
        if (shouldAbortPrompt) {
          actions.push(() => { promptAbort.abort(new Error('caller cancelled')) })
        } else if (shouldAbortLifetime) {
          actions.push(() => { lifetime.abort() })
        }

        // Fisher-Yates shuffle with deterministic PRNG.
        for (let i = actions.length - 1; i > 0; i--) {
          const j = rng.int(0, i)
          const tmp = actions[i]!
          actions[i] = actions[j]!
          actions[j] = tmp
        }

        for (const act of actions) {
          await new Promise<void>((resolve) => setTimeout(resolve, rng.int(0, 3)))
          act()
        }

        const [settledFamily, hostReady] = await Promise.all([
          mutateOp,
          hostWait,
          gateWait,
        ])

        assert.equal(settledFamily, targetFamily, `trial ${trial}: mutateEngine returned unexpected family`)
        assert.equal(hostReady, true, `trial ${trial}: waitForPendingChange must return true after mutateEngine settles`)
        assert.equal(store.isChanging(sid), false, `trial ${trial}: store.isChanging must clear after mutateEngine`)
        assert.equal(
          store.stateOf(session).family,
          targetFamily,
          `trial ${trial}: store.stateOf must observe committed family ${targetFamily}`,
        )
      }
    } finally {
      await store.close()
    }
  })
})
