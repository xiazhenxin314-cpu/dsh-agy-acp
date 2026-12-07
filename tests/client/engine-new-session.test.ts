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
    viewOf: (sessionId: string) => { family: string }
    switchEngine: (sessionId: string) => Promise<void>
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
  engineReply?: () => { ok: boolean; status: number; json: () => Promise<unknown> }
  startMain?: string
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
    modelDirectories: { directoryFor: () => ({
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
  const fixture = createFixture(services, statusResponse, async (path: string) => {
    if (path === '/api/agy-acp/status') {
      if (statusGate) await statusGate
      return { ok: true, status: 200, json: async () => statusResponse }
    }
    if (path === '/api/agy-acp/session-engine') {
      return options.engineReply?.() ?? { ok: true, status: 200, json: async () => ({ ok: true, model: 'gemini' }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  })
  globalThis.fetch = fixture.globals.fetch as unknown as typeof fetch
  const engine = createEngineStore(fixture.context)
  const posts = () => fixture.requests.filter((request) => request.path === '/api/agy-acp/session-engine')
  return {
    fixture, engine, list, sourceProjection, blankProjection, posts,
    releaseStatus: () => releaseStatus?.(),
    restore: () => { globalThis.fetch = ORIGINAL_FETCH },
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