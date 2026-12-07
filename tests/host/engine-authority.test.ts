import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appendPluginRecord, Session, SessionId } from '@deepseek-ai/dsh-session'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { AcpSessionStore, IncompatibleEngineHistory } from '../../lib/host/acp/session-store.js'
import {
  classifyEngineHistory,
  ENGINE_RECORD,
  publishEngineHint,
} from '../../lib/host/gate/engine-state.js'
import { createAgyRuntimeProjectionDefinition } from '../../lib/host/gate/projection.js'
import { familyOfProvider } from '../../lib/shared/family.js'

/** A real DomainFacility store; warnings are captured for the degradation tests. */
async function openStore(warnings: string[] = []): Promise<AcpSessionStore> {
  const media = new Map<string, Record<string, Record<string, unknown>>>()
  const unit = (name: string) => {
    const tables = media.get(name) ?? Object.create(null) as Record<string, Record<string, unknown>>
    media.set(name, tables)
    return {
      loadAll: async () => ({ tables: structuredClone(tables), global: null }),
      putRecord: async (table: string, key: string, value: unknown) => {
        (tables[table] ??= Object.create(null))[key] = structuredClone(value)
      },
      close: async () => {},
    }
  }
  const storage = {
    storage: { backend: { get: () => ({ kv: { open: async (spec: { name: string }) => unit(spec.name) } }) } },
    emit() {},
  }
  const logger = { warn: (message: string) => warnings.push(message) }
  const store = new AcpSessionStore({
    storageDomain: new DomainFacility(storage as never, { backend: 'memory-fixture' }),
    logger,
  } as never)
  await store.init()
  return store
}

test('an engine hint is an ignorable V4 plugin record, not an ordinary event', () => {
  const session = Session.create(SessionId('engine-test'))
  publishEngineHint(session, { family: 'agy-acp', turnStarted: false, model: 'test-model' })
  const [event] = session.snapshotEvents()
  assert.equal(event?.type, 'plugin:agy-acp/engine')
  assert.equal(event?.ignorable, true)
  assert.deepEqual(classifyEngineHistory(session.snapshotEvents()), {
    kind: 'compatible', state: { family: 'agy-acp', turnStarted: false, model: 'test-model' },
  })
})

test('historical engine records are classified without changing the input', () => {
  const data = Object.freeze({ engine: 'agy-acp', model: 'test-model' })
  const old = Object.freeze({ type: 'agy-acp/engine', data })
  assert.equal(classifyEngineHistory([old]).kind, 'incompatible-v4')
  const migrated = Object.freeze({ ...old, type: 'plugin:agy-acp/engine', ignorable: true })
  assert.equal(classifyEngineHistory([migrated, { type: 'turn/start', data: { turn: 1 } }]).state?.turnStarted, true)
  assert.deepEqual(old, { type: 'agy-acp/engine', data })
})

test('legacy selection-only sessions keep the last choice before their first turn', () => {
  const native = { type: 'model/selection', data: { provider: 'deepseek-official', model: 'deepseek-flash' } }
  const choice = { provider: 'agy-acp', model: 'gemini-4-neon', reasoningEffort: 'high' }
  const agy = { type: 'model/selection', data: choice }
  const start = { type: 'turn/start', data: { turn: 1 } }
  const blocked = { type: 'turn/end', data: { turn: 1, reason: { kind: 'blocked' } } }
  const legacy = [native, agy, { type: 'session/end-seed', data: {} }]
  const expected = { ...choice, family: 'agy-acp', turnStarted: false }
  assert.deepEqual(classifyEngineHistory(legacy).state, expected)
  assert.deepEqual(classifyEngineHistory([...legacy, start, blocked, native]).state, { ...expected, turnStarted: true })
  const hint = { type: ENGINE_RECORD, ignorable: true as const, data: { family: 'dsh', turnStarted: false } }
  assert.equal(classifyEngineHistory([native, hint, agy]).state?.family, 'dsh')
})

test('real DSH DomainFacility reopens the authoritative row without a session hint', async () => {
  const media = new Map<string, Record<string, Record<string, unknown>>>()
  const unit = (name: string) => {
    const tables = media.get(name) ?? Object.create(null) as Record<string, Record<string, unknown>>
    media.set(name, tables)
    return {
      loadAll: async () => ({ tables: structuredClone(tables), global: null }),
      putRecord: async (table: string, key: string, value: unknown) => {
        (tables[table] ??= Object.create(null))[key] = structuredClone(value)
      },
      close: async () => {},
    }
  }
  const ctx = { storage: { backend: { get: () => ({ kv: { open: async (spec: { name: string }) => unit(spec.name) } }) } }, emit() {} }
  const facility = new DomainFacility(ctx as never, { backend: 'memory-fixture' })
  const open = async () => {
    const store = new AcpSessionStore({ storageDomain: facility } as never)
    await store.init()
    return store
  }
  const id = SessionId('engine-durable-test')
  const first = await open()
  const saved = { family: 'agy-acp', turnStarted: true, model: 'test-model' } as const
  await first.saveEngine(Session.create(id), saved)
  await first.close()
  const reopened = await open()
  try {
    assert.deepEqual(reopened.stateOf(Session.create(id)), saved)
    await assert.rejects(reopened.saveEngine(Session.create(id), { family: 'dsh', turnStarted: true }), /locked/)
  } finally { await reopened.close() }
})

test('a durable engine row wins over a corrupt engine plugin record', async () => {
  const store = await openStore()
  try {
    const id = SessionId('engine-row-over-hint')
    await store.saveEngine(Session.create(id), { family: 'agy-acp', turnStarted: false })
    const session = Session.create(id)
    appendPluginRecord(session, ENGINE_RECORD, { family: 'unknown', turnStarted: 'nope' } as never)
    assert.deepEqual(store.stateOf(session), { family: 'agy-acp', turnStarted: false })
  } finally { await store.close() }
})

test('a corrupt ignorable hint with no row degrades to the DSH default with a warning', async () => {
  const warnings: string[] = []
  const store = await openStore(warnings)
  try {
    const session = Session.create(SessionId('engine-corrupt-hint'))
    appendPluginRecord(session, ENGINE_RECORD, { family: 'unknown', turnStarted: 'nope' } as never)
    assert.deepEqual(store.stateOf(session), { family: 'dsh', turnStarted: false })
    assert.equal(warnings.length, 1)
    assert.match(warnings[0] ?? '', /unreadable engine hint/)
  } finally { await store.close() }
})

test('only the legacy required engine event still refuses the log', () => {
  assert.equal(
    classifyEngineHistory([{ type: 'agy-acp/engine', data: { engine: 'agy-acp' } }]).kind,
    'incompatible-v4',
  )
  const warnings: string[] = []
  const degraded = classifyEngineHistory(
    [{ type: ENGINE_RECORD, data: { family: 'agy-acp', turnStarted: false } }],
    (message) => warnings.push(message),
  )
  assert.equal(degraded.kind, 'compatible')
  assert.equal(warnings.length, 1)
})

test('a session with no durable row but the legacy non-ignorable event refuses the log', async () => {
  const store = await openStore()
  try {
    const session = Session.create(SessionId('engine-legacy-only'))
    // The pre-V4 required event: no ignorable marker, so it is not a hint.
    session.append('agy-acp/engine', { engine: 'agy-acp' } as never)
    assert.throws(() => store.stateOf(session), IncompatibleEngineHistory)
  } finally { await store.close() }
})

test('turn/start before request/header(agy-acp) recovers agy-acp instead of failing as invalid-engine-history', () => {
  const history = classifyEngineHistory([
    { type: 'turn/start', data: { turn: 1 } },
    {
      type: 'request/header',
      data: { header: { config: { provider: 'agy-acp', model: 'gemini-3-pro', reasoningEffort: 'high' } } },
    },
  ])
  assert.deepEqual(history, {
    kind: 'compatible',
    state: {
      family: 'agy-acp',
      turnStarted: true,
      provider: 'agy-acp',
      model: 'gemini-3-pro',
      reasoningEffort: 'high',
    },
  })
  // A bare turn/start with no family signal still defaults to dsh after the scan completes.
  assert.deepEqual(classifyEngineHistory([{ type: 'turn/start', data: { turn: 1 } }]), {
    kind: 'compatible',
    state: { family: 'dsh', turnStarted: true },
  })
})

test('AcpSessionStore invalidates its classified cache when new events are appended after hydrateEngine', async () => {
  const store = await openStore()
  try {
    const session = Session.create(SessionId('engine-cache-invalidation'))
    await store.hydrateEngine(session)
    assert.deepEqual(store.stateOf(session), { family: 'dsh', turnStarted: false })
    session.append('model/selection', { provider: 'agy-acp', model: 'gemini-3-pro' } as never)
    assert.deepEqual(store.stateOf(session), {
      family: 'agy-acp',
      turnStarted: false,
      provider: 'agy-acp',
      model: 'gemini-3-pro',
    })
  } finally { await store.close() }
})

test('AcpSessionStore.init preserves pre-init in-memory session mappings instead of discarding them', async () => {
  const media = new Map<string, Record<string, Record<string, unknown>>>()
  const unit = (name: string) => {
    const tables = media.get(name) ?? Object.create(null) as Record<string, Record<string, unknown>>
    media.set(name, tables)
    return {
      loadAll: async () => ({ tables: structuredClone(tables), global: null }),
      putRecord: async (table: string, key: string, value: unknown) => {
        (tables[table] ??= Object.create(null))[key] = structuredClone(value)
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
  } as never)
  const preInitRecord = {
    acpSessionId: 'acp-pre-init',
    cwd: '/repo',
    syncedMessageCount: 1,
    lastSurfaceReplaceGeneration: 0,
  }
  await store.set('pre-init-session', preInitRecord)
  await store.init()
  try {
    assert.deepEqual(store.get('pre-init-session'), preInitRecord)
  } finally { await store.close() }
})

/**
 * Real counterexample from session-87bf521c / 02811b9d: a blank session was
 * switched to AGY (pending hint), the plugin was then uninstalled, and the turn
 * that actually ran was native DSH. A pending intent may never outrank the
 * executed request/header.
 */
test('an executed DSH request/header outranks a pending AGY intent in classifier and projection', () => {
  const events = [
    {
      type: ENGINE_RECORD,
      ignorable: true as const,
      data: { family: 'agy-acp', turnStarted: false, provider: 'agy-acp', model: 'gemini-4-hydrogen', reasoningEffort: 'high' },
    },
    { type: 'turn/start', data: { turn: 1 } },
    {
      type: 'request/header',
      data: { header: { config: { provider: 'ocx-codex', model: 'gpt-6.2-sol', reasoningEffort: 'high' } } },
    },
  ]
  const history = classifyEngineHistory(events)
  assert.equal(history.kind, 'compatible', 'a pending intent contradicted by a real header is not invalid history')
  assert.deepEqual(history.state, {
    family: 'dsh',
    turnStarted: true,
    provider: 'ocx-codex',
    model: 'gpt-6.2-sol',
    reasoningEffort: 'high',
  })

  const def = createAgyRuntimeProjectionDefinition(() => false, () => false)
  let state = def.init({ id: 'session-pending-vs-fact' })
  for (const event of events) state = def.apply(state, event as never)
  const view = def.wire.view(state)
  assert.equal(view.family, 'dsh')
  assert.equal(view.locked, true)
  assert.equal(familyOfProvider(view.lockedProvider ?? undefined), 'dsh')
  assert.equal(view.lockedModel, 'gpt-6.2-sol')
})

test('hydrateEngine does not promote a pending AGY intent into a durable row', async () => {
  const store = await openStore()
  try {
    const session = Session.create(SessionId('engine-pending-hydrate'))
    publishEngineHint(session, {
      family: 'agy-acp', turnStarted: false, provider: 'agy-acp', model: 'gemini-4-hydrogen',
    })
    assert.equal(store.stateOf(session).family, 'agy-acp', 'the pre-turn choice is still visible to routing')
    await store.hydrateEngine(session)
    assert.equal(store.readEngine(session.id), undefined, 'an unexecuted choice must not become the durable authority')
  } finally { await store.close() }
})

test('stateOf reconciles a stale pending AGY row against an executed DSH turn', async () => {
  const store = await openStore()
  try {
    const session = Session.create(SessionId('engine-stale-pending'))
    await store.saveEngine(session, {
      family: 'agy-acp', turnStarted: false, provider: 'agy-acp', model: 'gemini-4-hydrogen',
    })
    session.append('turn/start', { turn: 1 } as never)
    session.append('request/header', {
      header: { config: { provider: 'opencode-go', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' } },
    } as never)
    const executed = {
      family: 'dsh',
      turnStarted: true,
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'high',
    }
    assert.deepEqual(store.stateOf(session), executed, 'the executed turn outranks the stale pending row')
    await store.hydrateEngine(session)
    assert.deepEqual(store.readEngine(session.id), executed, 'the stale pending row is repaired in place')
  } finally { await store.close() }
})

test('a verified blank AGY session keeps its pre-turn choice without a durable row', async () => {
  const store = await openStore()
  try {
    const session = Session.create(SessionId('engine-blank-agy'))
    publishEngineHint(session, {
      family: 'agy-acp', turnStarted: false, provider: 'agy-acp', model: 'gemini-4-hydrogen',
    })
    await store.hydrateEngine(session)
    assert.equal(store.readEngine(session.id), undefined)
    assert.equal(store.stateOf(session).family, 'agy-acp', 'refresh must still route the blank session to AGY')
    assert.equal(store.stateOf(session).turnStarted, false)
  } finally { await store.close() }
})

test('listAgyEngineIds advertises committed AGY rows, not unverified pending ones', async () => {
  const store = await openStore()
  try {
    await store.saveEngine(Session.create(SessionId('agy-committed')), {
      family: 'agy-acp', turnStarted: true, provider: 'agy-acp', model: 'gemini-4-hydrogen',
    })
    await store.saveEngine(Session.create(SessionId('agy-pending')), {
      family: 'agy-acp', turnStarted: false, provider: 'agy-acp', model: 'gemini-4-hydrogen',
    })
    assert.deepEqual(store.listAgyEngineIds(), ['agy-committed'])
  } finally { await store.close() }
})
