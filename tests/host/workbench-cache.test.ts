/**
 * Behavioral tests for WorkbenchSnapshotCache: per-session version isolation,
 * per-session rosterMemo independence, bounded LRU eviction with coupled
 * rosterMemo cleanup, single-flight deduplication, and generation-guarded
 * stale-write prevention.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { WorkbenchSnapshotCache } from '../../lib/host/workbench/workbench-cache.js'

interface FakeSnapshot {
  readonly id: string
  readonly rev: number
}

function deferred<T>(): {
  readonly promise: Promise<T>
  readonly resolve: (value: T) => void
  readonly reject: (reason?: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('WorkbenchSnapshotCache', () => {
  it('isolates per-session versions and cache entries on invalidate(sessionId) and resets all on global invalidate()', () => {
    const cache = new WorkbenchSnapshotCache<FakeSnapshot>()
    const snap1: FakeSnapshot = { id: 's1', rev: 1 }
    const snap2: FakeSnapshot = { id: 's2', rev: 1 }

    assert.equal(cache.versionTag('s1'), '0:0')
    assert.equal(cache.versionTag('s2'), '0:0')

    cache.set('s1', 'fp-1', snap1)
    cache.set('s2', 'fp-2', snap2)

    cache.invalidate('s1')

    assert.equal(cache.versionTag('s1'), '0:1')
    assert.equal(cache.versionTag('s2'), '0:0', 'invalidating s1 must not bump s2 version')
    assert.equal(cache.get('s1', 'fp-1'), undefined, 's1 snapshot must be cleared')
    assert.equal(cache.get('s2', 'fp-2'), snap2, 's2 snapshot must remain cached')

    const memo2 = cache.getRosterMemo('s2')
    memo2.key = 'stat-s2'
    memo2.ids = ['member-a']

    cache.invalidate()

    assert.equal(cache.versionTag('s1'), '1:0')
    assert.equal(cache.versionTag('s2'), '1:0')
    assert.equal(cache.get('s2', 'fp-2'), undefined)
    assert.equal(cache.size, 0)
    const freshMemo2 = cache.getRosterMemo('s2')
    assert.notEqual(freshMemo2, memo2)
    assert.equal(freshMemo2.key, '')
    assert.deepEqual(freshMemo2.ids, [])
  })

  it('maintains independent rosterMemo instances per session and clears them on clearSession()', () => {
    const cache = new WorkbenchSnapshotCache<FakeSnapshot>()
    const memo1 = cache.getRosterMemo('s1')
    const memo2 = cache.getRosterMemo('s2')

    assert.notEqual(memo1, memo2)
    memo1.key = 'k1'
    memo1.ids = ['c1', 'c2']
    memo2.key = 'k2'
    memo2.ids = ['c3']

    assert.equal(cache.getRosterMemo('s1'), memo1)
    assert.equal(cache.getRosterMemo('s2'), memo2)
    assert.equal(cache.getRosterMemo('s1').key, 'k1')
    assert.deepEqual(cache.getRosterMemo('s2').ids, ['c3'])

    cache.set('s1', 'fp-1', { id: 's1', rev: 1 })
    cache.clearSession('s1')

    assert.equal(cache.get('s1', 'fp-1'), undefined)
    assert.equal(cache.versionTag('s1'), '0:1')
    const resetMemo1 = cache.getRosterMemo('s1')
    assert.notEqual(resetMemo1, memo1)
    assert.equal(resetMemo1.key, '')
    assert.deepEqual(resetMemo1.ids, [])
    // s2 remains untouched
    assert.equal(cache.getRosterMemo('s2'), memo2)
    assert.equal(cache.versionTag('s2'), '0:0')
  })

  it('evicts the least recently used session beyond maxEntries and cleans up its rosterMemo', () => {
    const cache = new WorkbenchSnapshotCache<FakeSnapshot>({ maxEntries: 2 })
    const s1: FakeSnapshot = { id: 's1', rev: 1 }
    const s2: FakeSnapshot = { id: 's2', rev: 1 }
    const s3: FakeSnapshot = { id: 's3', rev: 1 }

    const memo1 = cache.getRosterMemo('s1')
    memo1.key = 'm1'
    memo1.ids = ['a']
    const memo2 = cache.getRosterMemo('s2')
    memo2.key = 'm2'
    memo2.ids = ['b']

    cache.set('s1', 'fp-1', s1)
    cache.set('s2', 'fp-2', s2)

    // Touch s1 so s2 becomes the least recently used entry.
    assert.equal(cache.get('s1', 'fp-1'), s1)

    cache.set('s3', 'fp-3', s3)

    assert.equal(cache.size, 2)
    assert.equal(cache.get('s2', 'fp-2'), undefined, 's2 (LRU) must be evicted')
    assert.equal(cache.get('s1', 'fp-1'), s1, 's1 (recently hit) must stay')
    assert.equal(cache.get('s3', 'fp-3'), s3, 's3 (newly inserted) must stay')

    // s2's rosterMemo must have been evicted alongside its snapshot; s1's remains intact.
    const nextMemo2 = cache.getRosterMemo('s2')
    assert.notEqual(nextMemo2, memo2)
    assert.equal(nextMemo2.key, '')
    assert.deepEqual(nextMemo2.ids, [])
    assert.equal(cache.getRosterMemo('s1'), memo1)
  })

  it('deduplicates concurrent single-flight loads for the same session', async () => {
    const cache = new WorkbenchSnapshotCache<FakeSnapshot>()
    const gate = deferred<{ fingerprint: string; snapshot: FakeSnapshot }>()
    const seenGens: string[] = []
    let loadCalls = 0

    const load = (gen: string) => {
      loadCalls += 1
      seenGens.push(gen)
      return gate.promise
    }

    const p1 = cache.runSingleFlight('s1', load)
    const p2 = cache.runSingleFlight('s1', load)
    const p3 = cache.runSingleFlight('s1', load)

    assert.equal(loadCalls, 1, '3 concurrent calls must trigger only 1 load')
    assert.equal(p1, p2)
    assert.equal(p2, p3)
    assert.deepEqual(seenGens, ['0:0'])

    const snap: FakeSnapshot = { id: 's1', rev: 42 }
    gate.resolve({ fingerprint: 'fp-42', snapshot: snap })

    const results = await Promise.all([p1, p2, p3])
    assert.deepEqual(results, [snap, snap, snap])
    assert.equal(cache.get('s1', 'fp-42'), snap)

    // After completion, inFlight is cleared so a subsequent call invokes load again.
    let secondCalls = 0
    const nextSnap: FakeSnapshot = { id: 's1', rev: 43 }
    const out = await cache.runSingleFlight('s1', async () => {
      secondCalls += 1
      return { fingerprint: 'fp-43', snapshot: nextSnap }
    })
    assert.equal(secondCalls, 1)
    assert.equal(out, nextSnap)
    assert.equal(cache.get('s1', 'fp-43'), nextSnap)
  })

  it('prevents stale in-flight writes after invalidate(sessionId) and launches a fresh load', async () => {
    const cache = new WorkbenchSnapshotCache<FakeSnapshot>()
    const staleGate = deferred<{ fingerprint: string; snapshot: FakeSnapshot }>()
    const freshGate = deferred<{ fingerprint: string; snapshot: FakeSnapshot }>()
    const gens: string[] = []

    const pStale = cache.runSingleFlight('s1', (gen) => {
      gens.push(gen)
      return staleGate.promise
    })

    // Invalidate while the first scan is still in flight.
    cache.invalidate('s1')

    const pFresh = cache.runSingleFlight('s1', (gen) => {
      gens.push(gen)
      return freshGate.promise
    })

    assert.notEqual(pFresh, pStale, 'new call after invalidate must start a new flight')
    assert.deepEqual(gens, ['0:0', '0:1'])

    // Stale load resolves first — must NOT write back to cache or disturb pFresh.
    const staleSnap: FakeSnapshot = { id: 's1', rev: 1 }
    staleGate.resolve({ fingerprint: 'fp-stale', snapshot: staleSnap })
    assert.equal(await pStale, staleSnap)
    assert.equal(cache.get('s1', 'fp-stale'), undefined, 'stale load must not pollute cache')

    // A concurrent caller during pFresh's flight must still deduplicate onto pFresh.
    let extraCalls = 0
    const pFreshDup = cache.runSingleFlight('s1', async () => {
      extraCalls += 1
      return { fingerprint: 'fp-unexpected', snapshot: { id: 's1', rev: 99 } }
    })
    assert.equal(pFreshDup, pFresh)
    assert.equal(extraCalls, 0)

    const freshSnap: FakeSnapshot = { id: 's1', rev: 2 }
    freshGate.resolve({ fingerprint: 'fp-fresh', snapshot: freshSnap })
    assert.equal(await pFresh, freshSnap)
    assert.equal(cache.get('s1', 'fp-fresh'), freshSnap)
  })

  it('blocks stale in-flight write-back on clearSession() and cleans up inFlight on rejection', async () => {
    const cache = new WorkbenchSnapshotCache<FakeSnapshot>()
    const gate = deferred<{ fingerprint: string; snapshot: FakeSnapshot }>()

    const p1 = cache.runSingleFlight('s1', () => gate.promise)
    cache.clearSession('s1')
    gate.resolve({ fingerprint: 'fp-cleared', snapshot: { id: 's1', rev: 1 } })
    await p1
    assert.equal(cache.get('s1', 'fp-cleared'), undefined, 'clearSession must block stale write-back')

    // Rejection cleans up inFlight so retries succeed.
    await assert.rejects(
      cache.runSingleFlight('s1', async () => {
        throw new Error('boom')
      }),
      /boom/,
    )

    const recovered: FakeSnapshot = { id: 's1', rev: 2 }
    const out = await cache.runSingleFlight('s1', async () => ({
      fingerprint: 'fp-recovered',
      snapshot: recovered,
    }))
    assert.equal(out, recovered)
    assert.equal(cache.get('s1', 'fp-recovered'), recovered)
  })

  it('does not poison inFlight when load throws synchronously', async () => {
    const cache = new WorkbenchSnapshotCache<string>()
    let calls = 0
    await assert.rejects(
      cache.runSingleFlight('s1', () => {
        calls += 1
        throw new Error('sync-boom')
      }),
      /sync-boom/,
    )
    const recovered = await cache.runSingleFlight('s1', async () => {
      calls += 1
      return { fingerprint: 'fp-ok', snapshot: 'snap-ok' }
    })
    assert.equal(recovered, 'snap-ok')
    assert.equal(calls, 2)
  })
})
