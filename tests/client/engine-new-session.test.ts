/** Core state machine: a New Session blank must inherit the displayed engine, once. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { setImmediate as drain } from 'node:timers/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createFixture, status } from './bundle-fixture.ts'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const requireFromRepo = createRequire(`${REPO}/package.json`)
const ts = requireFromRepo('typescript') as typeof import('typescript')
const cache = new Map<string, unknown>()

function resolveLocal(fromFile: string, specifier: string): string {
  if (!specifier.startsWith('.')) return specifier
  const raw = resolve(dirname(fromFile), specifier)
  for (const candidate of [raw, raw.replace(/\.js$/, '.ts'), raw.replace(/\.js$/, '.tsx'), `${raw}.ts`, `${raw}.tsx`]) {
    try { readFileSync(candidate, 'utf8'); return candidate } catch { /* next */ }
  }
  return raw
}

/** Load the real client module from source, resolving its `.js` specifiers to `.ts`. */
function loadModule(relPath: string): any {
  const loadFile = (absPath: string): any => {
    if (cache.has(absPath)) return cache.get(absPath)
    const output = ts.transpileModule(readFileSync(absPath, 'utf8'), {
      fileName: absPath,
      compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    }).outputText
    const mod = { exports: {} as any }
    cache.set(absPath, mod.exports)
    const localRequire = (specifier: string) => specifier.startsWith('.')
      ? loadFile(resolveLocal(absPath, specifier))
      : requireFromRepo(specifier)
    new Function('require', 'module', 'exports', output)(localRequire, mod, mod.exports)
    return mod.exports
  }
  return loadFile(resolve(REPO, relPath))
}

const { createEngineStore } = loadModule('src/client/features/engine-toggle/store.ts') as {
  createEngineStore: (ctx: unknown) => {
    getSnapshot: () => Record<string, any>
    viewOf: (sessionId: string) => {
      family: string
      model?: string
      reasoningEffort?: string
      optimistic: boolean
      source: string
    }
    switchEngine: (sessionId: string) => Promise<void>
    selectAgyModel: (sessionId: string, model: string, reasoningEffort?: string) => Promise<boolean>
    patchAuthStatus: (authStatus: Record<string, unknown>) => void
    refreshStatus: () => Promise<unknown>
    awaitSessionReady: (sessionId: string, signal?: AbortSignal) => Promise<void>
  }
}

const AGY_RUNTIME = { locked: true, family: 'agy-acp', lockedProvider: 'agy-acp', lockedModel: 'gemini', reasoningEffort: 'high', strictSingleModelLock: false, cordisEnabled: false }
const FREE_RUNTIME = { locked: false, family: null, lockedProvider: null, lockedModel: null, strictSingleModelLock: false, cordisEnabled: false }
const BASE_STATUS = { ...status, agySessionIds: [] as string[] }
const ORIGINAL_FETCH = globalThis.fetch

function observable<T>(value: T) {
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    set(next: T) { value = next; for (const listener of [...listeners]) listener() },
  }
}

function snapshot(main: string, sourceId: string, blankId: string) {
  return { byId: {
    [sourceId]: { id: sourceId, blank: false, retainedBy: { mainView: main === sourceId ? 1 : 0 } },
    [blankId]: { id: blankId, blank: true, retainedBy: { mainView: main === blankId ? 1 : 0 } },
  } }
}

interface FixtureOptions {
  sourceId?: string
  sourceProjection?: Record<string, unknown>
  blankId?: string
  blankProjection?: Record<string, unknown> | undefined
  statusResponse?: Record<string, unknown>
  modelNext?: Record<string, unknown> | null
  deferStatus?: boolean
  engineReply?: (body?: string) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }> | { ok: boolean; status: number; json: () => Promise<unknown> }
  startMain?: string
  directory?: {
    store: { getSnapshot: () => Record<string, unknown>; subscribe: (fn: () => void) => () => void }
    load?: () => Promise<unknown>
    select?: () => Promise<unknown>
  }
}

function createEngineFixture(options: FixtureOptions = {}) {
  const sourceId = options.sourceId ?? 'agy-old'
  const blankId = options.blankId ?? 'blank-old'
  const statusResponse = options.statusResponse ?? BASE_STATUS
  const sourceProjection = observable<any>(options.sourceProjection ?? AGY_RUNTIME)
  const blankProjection = observable<any>(options.blankProjection)
  const model = observable<any>({ next: options.modelNext ?? null })
  const list = observable<any>(snapshot(sourceId, sourceId, blankId))
  const services = {
    sessions: {
      list,
      binding: (id: string) => ({
        sessionId: id,
        session: { projections: { faceOf: (key: string) =>
          key === 'modelSelection' ? model : id === sourceId ? sourceProjection : blankProjection } },
      }),
    },
    modelDirectories: { directoryFor: () => options.directory ?? ({
      store: { getSnapshot: () => ({}), subscribe: () => () => {} },
      select: async () => ({}),
    }) },
    workspaces: { list: { getSnapshot: () => ({ items: [{ workspaceId: 'ws', sessionIds: [sourceId, blankId] }] }) } },
    uiWorkspace: {
      startSession: () => { if (options.startMain) list.set(snapshot(options.startMain, sourceId, blankId)) },
      connectWorkspace: async () => options.startMain ?? blankId,
    },
  }
  let releaseStatus: (() => void) | undefined
  const statusGate = options.deferStatus ? new Promise<void>((resolve) => { releaseStatus = resolve }) : undefined
  const fixture = createFixture(services, statusResponse, async (path: string, init) => {
    if (path === '/api/agy-acp/status') {
      if (statusGate) await statusGate
      return { ok: true, status: 200, json: async () => statusResponse }
    }
    if (path === '/api/agy-acp/session-engine') {
      return options.engineReply?.(init.body) ?? { ok: true, status: 200, json: async () => ({ ok: true, model: 'gemini' }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  })
  globalThis.fetch = fixture.globals.fetch as unknown as typeof fetch
  const priorDocument = (globalThis as Record<string, unknown>).document
  ;(globalThis as Record<string, unknown>).document = (fixture.globals as { document: unknown }).document
  const engine = createEngineStore(fixture.context)
  const posts = () => fixture.requests.filter((request) => request.path === '/api/agy-acp/session-engine')
  return {
    fixture, engine, list, sourceProjection, blankProjection, posts,
    releaseStatus: () => releaseStatus?.(),
    restore: () => {
      globalThis.fetch = ORIGINAL_FETCH
      ;(globalThis as Record<string, unknown>).document = priorDocument
    },
    ready: async () => { await drain(); await drain() },
    navigate: async () => { list.set(snapshot(blankId, sourceId, blankId)); await drain(); await drain() },
  }
}

test('an untouched blank navigated to from AGY carries AGY exactly once', async (t) => {
  const h = createEngineFixture({ blankProjection: FREE_RUNTIME })
  t.after(() => { h.fixture.stop(); h.restore() })
  await h.ready()
  assert.equal(h.engine.viewOf('agy-old').family, 'agy-acp', 'precondition: top-left is AGY')
  await h.navigate()
  assert.equal(h.engine.viewOf('blank-old').family, 'agy-acp')
  assert.equal(h.posts().length, 1)
  assert.deepEqual(JSON.parse(h.posts()[0]!.body ?? '{}'), {
    sessionId: 'blank-old', engine: 'agy-acp', provider: 'agy-acp', model: 'gemini',
  })
  assert.equal(h.engine.getSnapshot().error, undefined)
  await drain(); await drain()
  assert.equal(h.posts().length, 1, 'a settled carry is not retried')
})

test('an explicit AGY blank keeps its own engine and is not re-posted', async (t) => {
  const h = createEngineFixture({ blankProjection: { ...FREE_RUNTIME, family: 'agy-acp', lockedProvider: 'agy-acp', lockedModel: 'gemini' } })
  t.after(() => { h.fixture.stop(); h.restore() })
  await h.ready()
  await h.navigate()
  assert.equal(h.engine.viewOf('blank-old').family, 'agy-acp')
  assert.equal(h.posts().length, 0)
})

test('an explicit DSH blank is never converted by an AGY navigation', async (t) => {
  const h = createEngineFixture({ blankProjection: { ...FREE_RUNTIME, family: 'dsh' } })
  t.after(() => { h.fixture.stop(); h.restore() })
  await h.ready()
  await h.navigate()
  assert.equal(h.engine.viewOf('blank-old').family, 'dsh')
  assert.equal(h.posts().length, 0)
})

test('a projection that arrives after the binding switch is awaited, then carried once', async (t) => {
  const h = createEngineFixture({ blankProjection: undefined })
  t.after(() => { h.fixture.stop(); h.restore() })
  await h.ready()
  await h.navigate()
  assert.equal(h.posts().length, 0, 'no write before the first projection snapshot')
  h.blankProjection.set(FREE_RUNTIME)
  await drain(); await drain()
  assert.equal(h.posts().length, 1)
  assert.equal(h.engine.viewOf('blank-old').family, 'agy-acp')
})

test('a refused carry reports once and is never retried', async (t) => {
  const h = createEngineFixture({ blankProjection: FREE_RUNTIME, engineReply: () => ({ ok: false, status: 409, json: async () => ({}) }) })
  t.after(() => { h.fixture.stop(); h.restore() })
  await h.ready()
  await h.navigate()
  assert.equal(h.posts().length, 1)
  assert.equal(h.engine.getSnapshot().error, 'engine.switchFailed')
  await drain(); await drain()
  assert.equal(h.posts().length, 1, 'a failed carry is not retried')
})

test('a DSH navigation to an untouched blank does not carry', async (t) => {
  const h = createEngineFixture({ sourceProjection: { ...FREE_RUNTIME, family: 'dsh' }, blankProjection: FREE_RUNTIME })
  t.after(() => { h.fixture.stop(); h.restore() })
  await h.ready()
  assert.equal(h.engine.viewOf('agy-old').family, 'dsh')
  await h.navigate()
  assert.equal(h.engine.viewOf('blank-old').family, 'dsh')
  assert.equal(h.posts().length, 0)
})

test('carry checks the AGY side only: a missing DSH default does not block it', async (t) => {
  const h = createEngineFixture({ blankProjection: FREE_RUNTIME, statusResponse: { ...BASE_STATUS, defaultDshSelection: null } })
  t.after(() => { h.fixture.stop(); h.restore() })
  await h.ready()
  await h.navigate()
  assert.equal(h.posts().length, 1, 'AGY availability does not depend on the DSH catalog')
  assert.equal(h.engine.viewOf('blank-old').family, 'agy-acp')
})

test('an unavailable AGY engine declines the carry without an error', async (t) => {
  const h = createEngineFixture({ blankProjection: FREE_RUNTIME, statusResponse: { ...BASE_STATUS, agyInstalled: false } })
  t.after(() => { h.fixture.stop(); h.restore() })
  await h.ready()
  await h.navigate()
  assert.equal(h.posts().length, 0)
  assert.equal(h.engine.viewOf('blank-old').family, 'dsh')
  assert.equal(h.engine.getSnapshot().error, undefined)
})

test('the locked-session switch keeps owning its blank and is not overridden', async (t) => {
  const h = createEngineFixture({ blankProjection: FREE_RUNTIME, startMain: 'blank-old' })
  t.after(() => { h.fixture.stop(); h.restore() })
  await h.ready()
  assert.equal(h.engine.viewOf('agy-old').family, 'agy-acp')
  await h.engine.switchEngine('agy-old')
  await drain(); await drain()
  assert.equal(h.posts().length, 1)
  const body = JSON.parse(h.posts()[0]!.body ?? '{}')
  assert.equal(body.sessionId, 'blank-old')
  assert.equal(body.engine, 'dsh', 'the locked AGY switch targets DSH')
  assert.equal(h.engine.viewOf('blank-old').family, 'dsh')
  await drain(); await drain()
  assert.equal(h.posts().length, 1, 'no second AGY carry after the switch settles')
})

test('a disposed store performs no carry when the projection lands later', async () => {
  const h = createEngineFixture({ blankProjection: undefined })
  await h.ready()
  await h.navigate()
  assert.equal(h.posts().length, 0)
  h.fixture.stop()
  h.blankProjection.set(FREE_RUNTIME)
  await drain(); await drain()
  assert.equal(h.posts().length, 0)
  h.restore()
})

test('a cold status carries once it lands, without a model or navigation tick', async (t) => {
  const h = createEngineFixture({ blankProjection: FREE_RUNTIME, deferStatus: true })
  t.after(() => { h.fixture.stop(); h.restore() })
  await h.ready()
  await h.navigate()
  assert.equal(h.posts().length, 0, 'no carry while status is cold')
  h.releaseStatus()
  await drain(); await drain(); await drain()
  assert.equal(h.posts().length, 1, 'the status load itself wakes the carry')
  assert.equal(h.engine.viewOf('blank-old').family, 'agy-acp')
  await drain(); await drain()
  assert.equal(h.posts().length, 1, 'a settled cold-status carry is not retried')
})

test('a blank whose model already resolves to AGY is not reverse-posted to DSH', async (t) => {
  const h = createEngineFixture({
    blankProjection: FREE_RUNTIME,
    modelNext: { provider: 'agy-acp', model: 'gemini' },
  })
  t.after(() => { h.fixture.stop(); h.restore() })
  await h.ready()
  await h.navigate()
  assert.equal(h.engine.viewOf('blank-old').family, 'agy-acp')
  assert.equal(h.posts().length, 0, 'an AGY-looking blank is authoritative')
  await drain(); await drain()
  assert.equal(h.posts().length, 0)
})

test('an empty AGY model list declines the carry without an error', async (t) => {
  const h = createEngineFixture({
    blankProjection: FREE_RUNTIME,
    statusResponse: { ...BASE_STATUS, availableAgyModels: [] },
  })
  t.after(() => { h.fixture.stop(); h.restore() })
  await h.ready()
  await h.navigate()
  await drain(); await drain()
  assert.equal(h.posts().length, 0)
  assert.equal(h.engine.viewOf('blank-old').family, 'dsh')
  assert.equal(h.engine.getSnapshot().error, undefined)
})

test('switching from AGY to DSH triggers directory.load() when groups is undefined', async (t) => {
  let loadCalls = 0
  let dirSnap: Record<string, unknown> = { status: 'loading' }
  const h = createEngineFixture({
    sourceProjection: { ...FREE_RUNTIME, family: 'agy-acp', lockedProvider: 'agy-acp', lockedModel: 'gemini' },
    statusResponse: { ...BASE_STATUS, defaultDshSelection: null },
    directory: {
      store: { getSnapshot: () => dirSnap, subscribe: () => () => {} },
      load: async () => {
        loadCalls += 1
        dirSnap = {
          status: 'ready',
          groups: [{ id: 'deepseek', models: [{ id: 'deepseek-chat' }] }],
        }
      },
    },
    engineReply: () => ({ ok: true, status: 200, json: async () => ({ ok: true, model: 'deepseek-chat' }) }),
  })
  t.after(() => { h.fixture.stop(); h.restore() })
  await h.ready()
  await h.engine.switchEngine('agy-old')
  assert.equal(loadCalls, 1, 'undefined groups triggers directory.load()')
  assert.equal(h.posts().length, 1)
  assert.deepEqual(JSON.parse(h.posts()[0]!.body ?? '{}'), {
    sessionId: 'agy-old', engine: 'dsh', provider: 'deepseek', model: 'deepseek-chat',
  })
})

test('optimisticSession releases on normalized POST reply and projection change, and survives a deferred apply', async (t) => {
  let replyPayload: Record<string, unknown> = { ok: true, model: 'gemini', reasoningEffort: 'high' }
  const h = createEngineFixture({
    sourceProjection: { ...FREE_RUNTIME, family: 'agy-acp', lockedProvider: 'agy-acp', lockedModel: 'gemini', reasoningEffort: 'high' },
    engineReply: () => ({ ok: true, status: 200, json: async () => replyPayload }),
  })
  t.after(() => { h.fixture.stop(); h.restore() })
  await h.ready()

  // 1. Host normalizes back to current projection -> optimisticSession clears immediately.
  const ok1 = await h.engine.selectAgyModel('agy-old', 'gemini-alias', 'xhigh')
  assert.equal(ok1, true)
  assert.equal(h.engine.getSnapshot().optimistic, undefined)
  assert.equal(h.engine.viewOf('agy-old').optimistic, false)
  assert.equal(h.engine.viewOf('agy-old').model, 'gemini')
  assert.equal(h.engine.viewOf('agy-old').reasoningEffort, 'high')

  // 2. Host returns applied: 'deferred' -> the choice is durable and enforced at turn
  //    admission, so the overlay stays until the projection catches up.
  replyPayload = { ok: true, model: 'claude-opus', reasoningEffort: 'medium', applied: 'deferred' }
  const ok2 = await h.engine.selectAgyModel('agy-old', 'claude-opus', 'medium')
  assert.equal(ok2, true)
  assert.equal(h.engine.getSnapshot().optimistic?.family, 'agy-acp')
  assert.equal(h.engine.getSnapshot().optimistic?.model, 'claude-opus')
  assert.equal(h.engine.getSnapshot().optimistic?.reasoningEffort, 'medium')
  assert.equal(h.engine.viewOf('agy-old').optimistic, true)
  assert.equal(h.engine.viewOf('agy-old').model, 'claude-opus')
  assert.equal(h.engine.viewOf('agy-old').reasoningEffort, 'medium')

  // 3. Host returns normalized model/effort, then pushes a new projection with different values -> overlay releases.
  replyPayload = { ok: true, model: 'claude-opus', reasoningEffort: 'medium' }
  const ok3 = await h.engine.selectAgyModel('agy-old', 'claude-alias', 'xhigh')
  assert.equal(ok3, true)
  assert.equal(h.engine.viewOf('agy-old').optimistic, true)
  assert.equal(h.engine.viewOf('agy-old').model, 'claude-opus')
  assert.equal(h.engine.viewOf('agy-old').reasoningEffort, 'medium')

  h.sourceProjection.set({
    ...FREE_RUNTIME, family: 'agy-acp', lockedProvider: 'agy-acp',
    lockedModel: 'claude-opus-live', reasoningEffort: 'low',
  })
  await drain()
  assert.equal(h.engine.getSnapshot().optimistic, undefined)
  assert.equal(h.engine.viewOf('agy-old').optimistic, false)
  assert.equal(h.engine.viewOf('agy-old').model, 'claude-opus-live')
  assert.equal(h.engine.viewOf('agy-old').reasoningEffort, 'low')
})

test('selecting a 0-effort AGY model clears stale reasoningEffort in optimistic runtime and view', async (t) => {
  let releasePost: (() => void) | undefined
  const postGate = new Promise<void>((resolve) => { releasePost = resolve })
  const h = createEngineFixture({
    sourceProjection: { ...FREE_RUNTIME, family: 'agy-acp', lockedProvider: 'agy-acp', lockedModel: 'gemini-4-hydrogen', reasoningEffort: 'high' },
    statusResponse: {
      ...BASE_STATUS,
      defaultAgySelection: { provider: 'agy-acp', model: 'gemini-4-hydrogen', reasoningEffort: 'high' },
    },
    engineReply: async () => {
      await postGate
      return { ok: true, status: 200, json: async () => ({ ok: true, model: 'gemini-pro-orchestrator' }) }
    },
  })
  t.after(() => { releasePost?.(); h.fixture.stop(); h.restore() })
  await h.ready()
  assert.equal(h.engine.viewOf('agy-old').reasoningEffort, 'high')

  const pending = h.engine.selectAgyModel('agy-old', 'gemini-pro-orchestrator', undefined)
  await drain()
  assert.equal(h.engine.getSnapshot().runtime.lockedModel, 'gemini-pro-orchestrator')
  assert.equal(h.engine.getSnapshot().runtime.reasoningEffort, null, 'optimistic runtime explicitly clears old effort')
  assert.equal(h.engine.viewOf('agy-old').model, 'gemini-pro-orchestrator')
  assert.equal(h.engine.viewOf('agy-old').reasoningEffort, undefined, 'optimistic view omits cleared effort')

  h.sourceProjection.set({
    ...FREE_RUNTIME, family: 'agy-acp', lockedProvider: 'agy-acp', lockedModel: 'gemini-4-hydrogen', reasoningEffort: 'high',
  })
  await drain()
  assert.equal(h.engine.viewOf('agy-old').model, 'gemini-pro-orchestrator', 'stale same-family projection cannot undo an in-flight pick')

  releasePost?.()
  const ok = await pending
  assert.equal(ok, true)
  assert.equal(h.engine.viewOf('agy-old').reasoningEffort, undefined)
})

test('rollbackOverlay preserves concurrent committedStatus updates from patchAuthStatus', async (t) => {
  let releasePost: (() => void) | undefined
  const postGate = new Promise<void>((resolve) => { releasePost = resolve })
  const h = createEngineFixture({
    sourceProjection: { ...FREE_RUNTIME, family: 'agy-acp', lockedProvider: 'agy-acp', lockedModel: 'gemini', reasoningEffort: 'high' },
    statusResponse: {
      ...BASE_STATUS,
      defaultAgySelection: { provider: 'agy-acp', model: 'gemini', reasoningEffort: 'high' },
    },
    engineReply: async () => {
      await postGate
      return { ok: false, status: 500, json: async () => ({}) }
    },
  })
  t.after(() => { releasePost?.(); h.fixture.stop(); h.restore() })
  await h.ready()

  const pending = h.engine.selectAgyModel('agy-old', 'claude-opus', 'medium')
  await drain()
  h.engine.patchAuthStatus({
    ...BASE_STATUS.authStatus,
    accountEmail: 'concurrent@example.com',
    remark: 'concurrent-remark',
  })
  releasePost?.()
  const ok = await pending
  assert.equal(ok, false)
  const snap = h.engine.getSnapshot()
  assert.equal(snap.error, 'engine.switchFailed')
  assert.equal(snap.errorSource, 'model')
  assert.equal(snap.status.defaultAgySelection.model, 'gemini', 'failed model pick rolls back defaultAgySelection')
  assert.equal(snap.status.accountRemark, 'concurrent-remark', 'concurrent committedStatus remark is preserved')
  assert.equal(snap.status.authStatus.accountEmail, 'concurrent@example.com', 'concurrent authStatus is preserved')
})

test('carry remains usable after sessions service is torn down and re-injected', async (t) => {
  let sessionsSetup: ((scope: unknown) => void) | undefined
  let sessionsCleanup: (() => void) | undefined
  const rootCleanups: Array<() => void> = []
  const requests: Array<{ path: string; body?: string }> = []

  const makeSessions = (sourceId: string, blankId: string) => {
    const sourceProj = observable<any>(AGY_RUNTIME)
    const blankProj = observable<any>(FREE_RUNTIME)
    const model = observable<any>({ next: null })
    const list = observable<any>(snapshot(sourceId, sourceId, blankId))
    return {
      list,
      service: {
        list,
        binding: (id: string) => ({
          sessionId: id,
          session: { projections: { faceOf: (key: string) =>
            key === 'modelSelection' ? model : id === sourceId ? sourceProj : blankProj } },
        }),
      },
    }
  }

  const first = makeSessions('agy-1', 'blank-1')
  const second = makeSessions('agy-2', 'blank-2')
  const context = {
    effect(setup: () => (() => void)) { rootCleanups.push(setup()) },
    inject(names: string[], setup: (scope: unknown) => void) {
      if (names.includes('sessions')) {
        sessionsSetup = setup
        setup({
          sessions: first.service,
          effect(fn: () => (() => void)) { sessionsCleanup = fn() },
        })
      }
    },
  }
  globalThis.fetch = (async (path: string, init?: { body?: string }) => {
    requests.push({ path, body: init?.body })
    if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => BASE_STATUS }
    if (path === '/api/agy-acp/session-engine') return { ok: true, status: 200, json: async () => ({ ok: true, model: 'gemini' }) }
    return { ok: false, status: 404, json: async () => ({}) }
  }) as unknown as typeof fetch
  t.after(() => {
    sessionsCleanup?.()
    for (const fn of rootCleanups.reverse()) fn()
    globalThis.fetch = ORIGINAL_FETCH
  })

  const engine = createEngineStore(context)
  await drain(); await drain()
  assert.equal(engine.viewOf('agy-1').family, 'agy-acp')

  // Simulate sessions disconnect + reconnect (re-inject).
  sessionsCleanup?.()
  sessionsCleanup = undefined
  sessionsSetup?.({
    sessions: second.service,
    effect(fn: () => (() => void)) { sessionsCleanup = fn() },
  })
  await drain(); await drain()
  assert.equal(engine.viewOf('agy-2').family, 'agy-acp')

  second.list.set(snapshot('blank-2', 'agy-2', 'blank-2'))
  await drain(); await drain()
  const posts = requests.filter((r) => r.path === '/api/agy-acp/session-engine')
  assert.equal(posts.length, 1, 're-injected sessions scope still carries AGY to new blank')
  assert.equal(JSON.parse(posts[0]!.body ?? '{}').sessionId, 'blank-2')
  assert.equal(engine.viewOf('blank-2').family, 'agy-acp')
})

test('rapid consecutive blank sessions preserve AGY carry while first blank carry is in flight', async (t) => {
  let releaseFirst: (() => void) | undefined
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
  const sourceProj = observable<any>(AGY_RUNTIME)
  const blank1Proj = observable<any>(FREE_RUNTIME)
  const blank2Proj = observable<any>(FREE_RUNTIME)
  const model = observable<any>({ next: null })
  const makeList = (main: string) => ({
    byId: {
      'agy-old': { id: 'agy-old', blank: false, retainedBy: { mainView: main === 'agy-old' ? 1 : 0 } },
      'blank-1': { id: 'blank-1', blank: true, retainedBy: { mainView: main === 'blank-1' ? 1 : 0 } },
      'blank-2': { id: 'blank-2', blank: true, retainedBy: { mainView: main === 'blank-2' ? 1 : 0 } },
    },
  })
  const list = observable<any>(makeList('agy-old'))
  const services = {
    sessions: {
      list,
      binding: (id: string) => ({
        sessionId: id,
        session: {
          projections: {
            faceOf: (key: string) => key === 'modelSelection'
              ? model
              : id === 'agy-old' ? sourceProj : id === 'blank-1' ? blank1Proj : blank2Proj,
          },
        },
      }),
    },
    modelDirectories: { directoryFor: () => ({ store: { getSnapshot: () => ({}), subscribe: () => () => {} } }) },
  }
  const fixture = createFixture(services, BASE_STATUS, async (path: string, init) => {
    if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => BASE_STATUS }
    if (path === '/api/agy-acp/session-engine') {
      const parsed = JSON.parse(init.body ?? '{}')
      if (parsed.sessionId === 'blank-1') await firstGate
      return { ok: true, status: 200, json: async () => ({ ok: true, model: 'gemini' }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  })
  globalThis.fetch = fixture.globals.fetch as unknown as typeof fetch
  t.after(() => { releaseFirst?.(); fixture.stop(); globalThis.fetch = ORIGINAL_FETCH })

  const engine = createEngineStore(fixture.context)
  await drain(); await drain()

  // Navigate to blank-1 (starts carry POST, held in flight), then immediately navigate to blank-2.
  list.set(makeList('blank-1'))
  await drain()
  list.set(makeList('blank-2'))
  await drain()

  releaseFirst?.()
  await drain(); await drain(); await drain()
  const posts = fixture.requests.filter((r) => r.path === '/api/agy-acp/session-engine')
  assert.deepEqual(posts.map((p) => JSON.parse(p.body ?? '{}').sessionId), ['blank-1', 'blank-2'])
  assert.equal(engine.viewOf('blank-2').family, 'agy-acp')
})
test('awaitSessionReady holds through deferred blank carry and in-flight /session-engine POST', async (t) => {
  let releasePost: (() => void) | undefined
  const postGate = new Promise<void>((resolve) => { releasePost = resolve })
  const h = createEngineFixture({
    blankProjection: undefined,
    engineReply: async () => {
      await postGate
      return { ok: true, status: 200, json: async () => ({ ok: true, model: 'gemini' }) }
    },
  })
  t.after(() => { releasePost?.(); h.fixture.stop(); h.restore() })
  await h.ready()
  await h.navigate()

  let ready = false
  const waiting = h.engine.awaitSessionReady('blank-old').then(() => { ready = true })
  await drain()
  assert.equal(ready, false, 'waits while blank carry is undecided')

  h.blankProjection.set(FREE_RUNTIME)
  await drain(); await drain()
  assert.equal(h.posts().length, 1)
  assert.equal(ready, false, 'continues waiting while carry POST /session-engine is in flight')

  releasePost?.()
  await waiting
  assert.equal(ready, true)
  assert.equal(h.engine.viewOf('blank-old').family, 'agy-acp')
})

test('a main-view handoff resets the shared engine attribute instead of leaking the last family', async (t) => {
  const h = createEngineFixture()
  t.after(() => { h.fixture.stop(); h.restore() })
  await h.ready()
  assert.equal(h.engine.getSnapshot().family, 'agy-acp', 'precondition: the bound session runs AGY')
  assert.equal(h.fixture.rootAttributes.get('data-agy-engine'), 'agy-acp')

  // Navigation holds the old and the new main-view retain at once: the store is
  // between sessions and must not keep painting the composer for the old one.
  h.list.set({
    byId: {
      'agy-old': { id: 'agy-old', blank: false, retainedBy: { mainView: 1 } },
      'blank-old': { id: 'blank-old', blank: true, retainedBy: { mainView: 1 } },
    },
  })
  await h.ready()

  assert.equal(h.engine.getSnapshot().family, 'dsh')
  assert.equal(h.engine.getSnapshot().sessionId, undefined)
  assert.equal(h.fixture.rootAttributes.get('data-agy-engine'), 'dsh')
})
