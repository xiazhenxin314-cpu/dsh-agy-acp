import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { IncompatibleEngineHistory } from '../../lib/host/acp/session-store.js'
import { changeEngine } from '../../lib/host/gate/engine-control.js'
import { FamilyDefaultTracker } from '../../lib/host/gate/family-defaults.js'

const AGY = 'agy-acp'
const SESSION = 'session-1'

type Choice = { provider: string; model: string; reasoningEffort?: string }
type State = {
  family: 'dsh' | typeof AGY
  turnStarted: boolean
  provider?: string
  model?: string
  reasoningEffort?: string
}

/**
 * Agent double: a real Session owns the event log, and the model double
 * deduplicates selections exactly as `AgentModel` does.
 */
function makeAgent(options: { live?: Choice; status?: 'idle' | 'running'; order?: string[] } = {}) {
  const selections: Choice[] = []
  const session = Session.create(SessionId(SESSION))
  let live = options.live
  const agent = {
    id: SESSION,
    status: options.status ?? 'idle',
    session,
    model: {
      current: () => live,
      select: (next: Choice) => {
        options.order?.push('select')
        const same = live !== undefined && live.provider === next.provider
          && live.model === next.model && live.reasoningEffort === next.reasoningEffort
        if (same) return
        live = next
        selections.push(next)
      },
    },
  }
  return { agent, selections, events: () => session.snapshotEvents() }
}

/** Store double: an authoritative row map plus the single-lane lock contract. */
function makeStore(options: {
  rows?: Record<string, State>
  records?: Record<string, Record<string, unknown>>
  failSave?: boolean
  busy?: boolean
  order?: string[]
} = {}) {
  const order = options.order ?? []
  const rows = new Map<string, State>(Object.entries(options.rows ?? {}))
  const records: Record<string, Record<string, unknown>> = { ...(options.records ?? {}) }
  const saves: State[] = []
  const writes: Record<string, Record<string, unknown>> = {}
  const store = {
    engineReady: true,
    get: (id: string) => records[id],
    serialize: async <T,>(_id: string, operation: () => Promise<T>): Promise<T> => {
      order.push('lane')
      return operation()
    },
    set: async (id: string, record: Record<string, unknown>) => {
      records[id] = record
      writes[id] = record
      order.push('mapping')
    },
    readEngine: (id: string) => rows.get(id),
    stateOf: () => options.rows?.[SESSION] ?? { family: 'dsh' as const, turnStarted: false },
    saveEngine: async (session: { id: string }, state: State) => {
      if (options.failSave) throw new IncompatibleEngineHistory('The session engine is locked.')
      order.push('row')
      saves.push(state)
      rows.set(session.id, state)
    },
    mutateEngine: async <T,>(id: string, operation: () => Promise<T>): Promise<T> => {
      if (options.busy) throw new IncompatibleEngineHistory('Engine change already in progress.')
      return operation()
    },
  }
  return { store, rows, records, saves, writes, order }
}

/** Context double: only the optional services a transition reads. */
function makeCtx(agent: unknown, options: {
  order?: string[]
  available?: (provider: string, model: string) => boolean
  callConfigFails?: boolean
} = {}) {
  const savedDefaults: Choice[] = []
  const ctx = {
    agents: { turnBoundaryOf: () => undefined },
    sessionController: { resolveAgent: async () => ({ agent }) },
    llm: {
      isModelInCatalog: async (provider: string, model: string) => options.available?.(provider, model) ?? true,
      resolveCallConfig: async () => {
        if (options.callConfigFails) throw new Error('route unavailable')
        options.order?.push('call-config')
      },
    },
    agentDefaultModel: {
      saveSelection: async (selection: Choice) => {
        options.order?.push('defaults')
        savedDefaults.push(selection)
      },
    },
    logger: { warn: () => {} },
  }
  return { ctx, savedDefaults }
}

/** Live ACP link double: records accepted pushes and can reject one option. */
function makeLink(options: {
  models?: readonly { id: string; efforts?: readonly { id: string }[] }[]
  reject?: (optionId: string, value: string) => boolean
  order?: string[]
  identity?: string
} = {}) {
  const pushes: Array<[string, string, string]> = []
  const link = {
    closed: false,
    identity: options.identity ?? 'link-1',
    catalog: {
      models: (options.models ?? []).map(model => ({
        id: model.id,
        name: model.id,
        contextWindow: 1,
        efforts: model.efforts ?? [],
      })),
      modelOptionId: 'model',
      thoughtOptionId: 'thought_level',
      modeOptionId: null,
    },
    setConfigOption: async (sessionId: string, optionId: string, value: string) => {
      if (options.reject?.(optionId, value)) throw new Error('session/rejected')
      pushes.push([sessionId, optionId, value])
      options.order?.push(`push:${optionId}:${value}`)
      return { configOptions: [] }
    },
  }
  return { link, pushes }
}

const record = {
  acpSessionId: 'acp-live',
  cwd: '/repo',
  syncedMessageCount: 2,
  lastSurfaceReplaceGeneration: 0,
  linkIdentity: 'link-1',
}

function ports(link: unknown, defaults: FamilyDefaultTracker, isActive: (agent: unknown) => boolean = () => false) {
  return { pool: { currentLink: () => link }, defaults, isActive }
}

test('a cold AGY switch admits the desired choice without claiming a live acknowledgement', async () => {
  const { agent, events } = makeAgent({ live: { provider: 'deepseek-chat', model: 'deepseek-chat' } })
  const { store, saves } = makeStore()
  const { ctx } = makeCtx(agent)
  const defaults = new FamilyDefaultTracker()
  const result = await changeEngine(ctx as never, store as never, SESSION,
    { engine: AGY, model: 'gemini-3-pro', reasoningEffort: 'medium' }, false, ports(undefined, defaults) as never)
  assert.equal(result.status, 200)
  assert.equal(result.applied, 'deferred')
  assert.deepEqual(saves, [
    { family: AGY, turnStarted: false, provider: AGY, model: 'gemini-3-pro', reasoningEffort: 'medium' },
  ])
  assert.deepEqual(defaults.getAgyDefault(), { provider: AGY, model: 'gemini-3-pro', reasoningEffort: 'medium' })
  const published = events()
  assert.deepEqual(published.map(event => event.type), ['plugin:agy-acp/engine'])
  assert.equal(published[0]?.data.turnStarted, false)
})

test('a live AGY session accepts the model and effort before the durable row is written', async () => {
  const order: string[] = []
  const { agent } = makeAgent({ live: { provider: 'deepseek-chat', model: 'deepseek-chat' } })
  const { store, saves, writes } = makeStore({ records: { [SESSION]: { ...record } }, order })
  const { link, pushes } = makeLink({
    models: [{ id: 'gemini-3-pro', efforts: [{ id: 'low' }, { id: 'medium' }] }],
    order,
  })
  const { ctx } = makeCtx(agent, { order })
  const result = await changeEngine(ctx as never, store as never, SESSION,
    { engine: AGY, model: 'gemini-3-pro', reasoningEffort: 'medium' }, false,
    ports(link, new FamilyDefaultTracker()) as never)
  assert.equal(result.status, 200)
  assert.equal(result.applied, 'live')
  assert.deepEqual(pushes, [['acp-live', 'model', 'gemini-3-pro'], ['acp-live', 'thought_level', 'medium']])
  // The mapping cache write runs inside the session lane, after the durable row.
  assert.deepEqual(order, ['push:model:gemini-3-pro', 'push:thought_level:medium', 'row', 'lane', 'mapping'])
  assert.equal(saves.length, 1)
  assert.deepEqual(writes[SESSION], { ...record, currentModel: 'gemini-3-pro', currentEffort: 'medium' })
})

test('a rejected live AGY push rolls back and commits neither the row nor the default', async () => {
  const { agent } = makeAgent({ live: { provider: AGY, model: 'claude-4.5' } })
  const { store, saves, records } = makeStore({
    rows: { [SESSION]: { family: AGY, turnStarted: false, provider: AGY, model: 'claude-4.5', reasoningEffort: 'low' } },
    records: { [SESSION]: { ...record, currentModel: 'claude-4.5', currentEffort: 'low' } },
  })
  const { link, pushes } = makeLink({
    models: [{ id: 'gemini-3-pro', efforts: [{ id: 'low' }, { id: 'high' }] }],
    reject: (optionId, value) => optionId === 'thought_level' && value === 'high',
  })
  const { ctx } = makeCtx(agent)
  const defaults = new FamilyDefaultTracker()
  const result = await changeEngine(ctx as never, store as never, SESSION,
    { engine: AGY, model: 'gemini-3-pro', reasoningEffort: 'high' }, false,
    ports(link, defaults) as never)
  assert.equal(result.status, 409)
  assert.deepEqual(pushes, [['acp-live', 'model', 'gemini-3-pro'], ['acp-live', 'model', 'claude-4.5']])
  assert.equal(saves.length, 0)
  assert.equal(defaults.getAgyDefault(), null)
  assert.deepEqual(records[SESSION], { ...record, currentModel: 'claude-4.5', currentEffort: 'low' })
})

test('an AGY choice outside the advertised catalog is rejected before anything is written', async () => {
  const { agent } = makeAgent()
  const { store, saves } = makeStore({ records: { [SESSION]: { ...record } } })
  const { link } = makeLink({ models: [{ id: 'gemini-3-pro', efforts: [{ id: 'low' }] }] })
  const { ctx } = makeCtx(agent)
  const defaults = new FamilyDefaultTracker()
  const refusedEffort = await changeEngine(ctx as never, store as never, SESSION,
    { engine: AGY, model: 'gemini-3-pro', reasoningEffort: 'max' }, false, ports(link, defaults) as never)
  assert.equal(refusedEffort.status, 400)
  const refusedModel = await changeEngine(ctx as never, store as never, SESSION,
    { engine: AGY, model: 'ghost-model' }, false, ports(link, defaults) as never)
  assert.equal(refusedModel.status, 400)
  assert.equal(saves.length, 0)
  assert.equal(defaults.getAgyDefault(), null)
})

test('a running turn, a competing change, and first-turn locks are all refused', async () => {
  const defaults = new FamilyDefaultTracker()
  const running = makeAgent({ status: 'running' })
  const runningStore = makeStore().store
  const runningCtx = makeCtx(running.agent)
  const busyTurn = await changeEngine(runningCtx.ctx as never, runningStore as never, SESSION,
    { engine: AGY }, false, ports(undefined, defaults) as never)
  assert.equal(busyTurn.status, 409)

  const competing = makeAgent()
  const competingStore = makeStore({ busy: true }).store
  const competingCtx = makeCtx(competing.agent)
  const inFlight = await changeEngine(competingCtx.ctx as never, competingStore as never, SESSION,
    { engine: AGY }, false, ports(undefined, defaults) as never)
  assert.equal(inFlight.status, 409)

  const active = makeAgent()
  const activeStore = makeStore().store
  const activeCtx = makeCtx(active.agent)
  const activeTurn = await changeEngine(activeCtx.ctx as never, activeStore as never, SESSION,
    { engine: AGY }, false, ports(undefined, defaults, () => true) as never)
  assert.equal(activeTurn.status, 409)

  const locked = makeAgent()
  const lockedStore = makeStore({
    rows: { [SESSION]: { family: AGY, turnStarted: true, provider: AGY, model: 'gemini-3-pro' } },
  }).store
  const lockedCtx = makeCtx(locked.agent)
  const familySwitch = await changeEngine(lockedCtx.ctx as never, lockedStore as never, SESSION,
    { engine: 'dsh', provider: 'deepseek', model: 'deepseek-chat' }, false, ports(undefined, defaults) as never)
  assert.equal(familySwitch.status, 409)
  const strictSwitch = await changeEngine(lockedCtx.ctx as never, lockedStore as never, SESSION,
    { engine: AGY, model: 'claude-4.5' }, true, ports(undefined, defaults) as never)
  assert.equal(strictSwitch.status, 409)
})

test('a native DSH transition validates, records the selection, then saves the official default', async () => {
  const order: string[] = []
  const { agent, selections } = makeAgent({ live: { provider: 'deepseek', model: 'deepseek-chat' }, order })
  const { store, saves } = makeStore({ order })
  const { ctx, savedDefaults } = makeCtx(agent, { order })
  const defaults = new FamilyDefaultTracker()
  const result = await changeEngine(ctx as never, store as never, SESSION,
    { engine: 'dsh', provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' },
    false, ports(undefined, defaults) as never)
  assert.equal(result.status, 200)
  assert.equal(result.applied, 'live')
  assert.deepEqual(order, ['call-config', 'select', 'row', 'defaults'])
  assert.deepEqual(saves, [{
    family: 'dsh', turnStarted: false, provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high',
  }])
  assert.deepEqual(selections, [{ provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' }])
  assert.deepEqual(savedDefaults, [{ provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' }])
  assert.deepEqual(defaults.getDshDefault(), {
    provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high',
  })
})

test('a refused durable row compensates the native selection and saves no default', async () => {
  const order: string[] = []
  const { agent, selections } = makeAgent({ live: { provider: 'deepseek', model: 'deepseek-chat' }, order })
  const { store } = makeStore({ failSave: true, order })
  const { ctx, savedDefaults } = makeCtx(agent, { order })
  const result = await changeEngine(ctx as never, store as never, SESSION,
    { engine: 'dsh', provider: 'deepseek', model: 'deepseek-reasoner' }, false,
    ports(undefined, new FamilyDefaultTracker()) as never)
  assert.equal(result.status, 409)
  assert.deepEqual(selections, [
    { provider: 'deepseek', model: 'deepseek-reasoner' },
    { provider: 'deepseek', model: 'deepseek-chat' },
  ])
  assert.deepEqual(savedDefaults, [])
  assert.deepEqual(order, ['call-config', 'select', 'select'])
})

test('a native DSH choice the catalog or adapter cannot serve is rejected before any write', async () => {
  const { agent, selections } = makeAgent({ live: { provider: 'deepseek', model: 'deepseek-chat' } })
  const { store, saves } = makeStore()
  const unavailable = makeCtx(agent, { available: () => false })
  const unknownModel = await changeEngine(unavailable.ctx as never, store as never, SESSION,
    { engine: 'dsh', provider: 'deepseek', model: 'ghost-model' }, false,
    ports(undefined, new FamilyDefaultTracker()) as never)
  assert.equal(unknownModel.status, 400)
  const unroutable = makeCtx(agent, { callConfigFails: true })
  const badEffort = await changeEngine(unroutable.ctx as never, store as never, SESSION,
    { engine: 'dsh', provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'extreme' },
    false, ports(undefined, new FamilyDefaultTracker()) as never)
  assert.equal(badEffort.status, 400)
  assert.equal(saves.length, 0)
  assert.deepEqual(selections, [])
})

test('a live model change preserves the mapping link identity', async () => {
  const { agent } = makeAgent({ live: { provider: 'deepseek-chat', model: 'deepseek-chat' } })
  const { store, writes } = makeStore({ records: { [SESSION]: { ...record, linkIdentity: 'link-7' } } })
  const { link } = makeLink({ identity: 'link-7', models: [{ id: 'gemini-3-pro', efforts: [] }] })
  const { ctx } = makeCtx(agent)
  const result = await changeEngine(ctx as never, store as never, SESSION,
    { engine: AGY, model: 'gemini-3-pro' }, false,
    ports(link, new FamilyDefaultTracker()) as never)
  assert.equal(result.status, 200)
  assert.equal(result.applied, 'live')
  assert.equal(writes[SESSION]?.linkIdentity, 'link-7')
  assert.equal(writes[SESSION]?.acpSessionId, 'acp-live')
  assert.equal(writes[SESSION]?.currentModel, 'gemini-3-pro')
})

test('a replaced ACP link identity defers the choice instead of pushing it', async () => {
  const { agent } = makeAgent({ live: { provider: AGY, model: 'claude-4.5' } })
  const saved = { ...record, linkIdentity: 'link-3', currentModel: 'claude-4.5' }
  const { store, records, saves, writes } = makeStore({
    rows: { [SESSION]: { family: AGY, turnStarted: false, provider: AGY, model: 'claude-4.5' } },
    records: { [SESSION]: saved },
  })
  // A new process (a different identity) owns the live link: the saved id is not
  // addressable there, so the choice is stored as desired, never pushed.
  const { link, pushes } = makeLink({ identity: 'link-4', models: [{ id: 'gemini-3-pro', efforts: [] }] })
  const { ctx } = makeCtx(agent)
  const result = await changeEngine(ctx as never, store as never, SESSION,
    { engine: AGY, model: 'gemini-3-pro' }, false,
    ports(link, new FamilyDefaultTracker()) as never)
  assert.equal(result.status, 200)
  assert.equal(result.applied, 'deferred')
  assert.deepEqual(pushes, [])
  assert.deepEqual(saves, [
    { family: AGY, turnStarted: false, provider: AGY, model: 'gemini-3-pro' },
  ])
  assert.equal(writes[SESSION], undefined)
  assert.deepEqual(records[SESSION], saved)
})

test('CE-8: an identical live re-selection re-acknowledges without touching the peer again', async () => {
  const { agent, selections } = makeAgent({ live: { provider: AGY, model: 'claude-4.5', reasoningEffort: 'high' } })
  const { store, saves, writes } = makeStore({
    rows: { [SESSION]: { family: AGY, turnStarted: false, provider: AGY, model: 'claude-4.5', reasoningEffort: 'high' } },
    records: { [SESSION]: { ...record, currentModel: 'claude-4.5', currentEffort: 'high' } },
  })
  const { link, pushes } = makeLink({ models: [{ id: 'claude-4.5', efforts: [{ id: 'high' }] }] })
  const { ctx } = makeCtx(agent)
  const result = await changeEngine(ctx as never, store as never, SESSION,
    { engine: AGY, model: 'claude-4.5', reasoningEffort: 'high' }, false,
    ports(link, new FamilyDefaultTracker()) as never)
  assert.equal(result.status, 200)
  assert.equal(result.applied, 'live')
  assert.deepEqual(pushes, [])
  assert.equal(writes[SESSION], undefined)
  assert.equal(selections.length, 0)
  assert.equal(saves.length, 1)
})

test('CE-8: clearing the effort on a live link wipes the cached effort (current behaviour: reports deferred)', async () => {
  const { agent } = makeAgent({ live: { provider: AGY, model: 'claude-4.5', reasoningEffort: 'high' } })
  const { store, writes, records } = makeStore({
    rows: { [SESSION]: { family: AGY, turnStarted: false, provider: AGY, model: 'claude-4.5', reasoningEffort: 'high' } },
    records: { [SESSION]: { ...record, currentModel: 'claude-4.5', currentEffort: 'high' } },
  })
  const { link, pushes } = makeLink({ models: [{ id: 'claude-4.5', efforts: [{ id: 'high' }, { id: 'low' }] }] })
  const { ctx } = makeCtx(agent)
  const result = await changeEngine(ctx as never, store as never, SESSION,
    { engine: AGY, model: 'claude-4.5', reasoningEffort: null }, false,
    ports(link, new FamilyDefaultTracker()) as never)
  assert.equal(result.status, 200)
  // Current behaviour: an explicit effort clear is not claimed as a live acknowledgement.
  assert.equal(result.applied, 'deferred')
  assert.deepEqual(pushes, [])
  assert.equal(writes[SESSION]?.currentModel, 'claude-4.5')
  assert.equal('currentEffort' in (writes[SESSION] ?? {}), false)
  assert.equal(records[SESSION]?.currentEffort, undefined)
})

test('CE-8: a replaced link keeps a cold mapping untouched when the effort is cleared (current contract)', async () => {
  const { agent } = makeAgent({ live: { provider: AGY, model: 'claude-4.5' } })
  const saved = { ...record, linkIdentity: 'link-3', currentModel: 'claude-4.5', currentEffort: 'high' }
  const { store, records, writes } = makeStore({
    rows: { [SESSION]: { family: AGY, turnStarted: false, provider: AGY, model: 'claude-4.5' } },
    records: { [SESSION]: saved },
  })
  const { link, pushes } = makeLink({ identity: 'link-4', models: [{ id: 'claude-4.5', efforts: [] }] })
  const { ctx } = makeCtx(agent)
  const result = await changeEngine(ctx as never, store as never, SESSION,
    { engine: AGY, reasoningEffort: null }, false,
    ports(link, new FamilyDefaultTracker()) as never)
  assert.equal(result.status, 200)
  assert.equal(result.applied, 'deferred')
  assert.deepEqual(pushes, [])
  assert.equal(writes[SESSION], undefined)
  assert.deepEqual(records[SESSION], saved)
})

test('switching an AGY session back to DSH with no explicit model falls back to getDshDefault() instead of 400', async () => {
  const { agent, selections } = makeAgent({ live: { provider: AGY, model: 'gemini-3-pro' } })
  const { store, saves } = makeStore({
    rows: { [SESSION]: { family: AGY, turnStarted: false, provider: AGY, model: 'gemini-3-pro' } },
  })
  const { ctx, savedDefaults } = makeCtx(agent)
  const defaults = new FamilyDefaultTracker()
  defaults.record({ provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'medium' })
  const result = await changeEngine(ctx as never, store as never, SESSION,
    { engine: 'dsh' }, false, ports(undefined, defaults) as never)
  assert.equal(result.status, 200)
  assert.equal(result.applied, 'live')
  assert.deepEqual(saves, [{
    family: 'dsh', turnStarted: false, provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'medium',
  }])
  assert.deepEqual(selections, [{ provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'medium' }])
  assert.deepEqual(savedDefaults, [{ provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'medium' }])
})
