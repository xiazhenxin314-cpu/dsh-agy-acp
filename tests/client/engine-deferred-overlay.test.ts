/** Deferred engine switches must keep the optimistic overlay until the projection agrees. */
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
const { reconcileOptimisticAfterReply } = loadModule('src/client/features/engine-toggle/store-helpers.ts') as {
  reconcileOptimisticAfterReply: (...args: any[]) => { nextOptimistic?: Record<string, any> }
}

/** A blank Session: no turn yet, so the projection still reports no family. */
const PARTIAL = { locked: false, family: null, lockedProvider: null, lockedModel: null, strictSingleModelLock: false, cordisEnabled: false }
/** The same Session after the projection finally reports the AGY family. */
const CAUGHT_UP = { locked: true, family: 'agy-acp', lockedProvider: 'agy-acp', lockedModel: 'gemini', strictSingleModelLock: false, cordisEnabled: false }
const ORIGINAL_FETCH = globalThis.fetch

function observable<T>(value: T) {
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    set(next: T) { value = next; for (const listener of [...listeners]) listener() },
  }
}

type Reply = { ok: boolean; status: number; json: () => Promise<unknown> }

function createEngineFixture(reply: Reply | ((body?: string) => Reply)) {
  const runtime = observable<Record<string, unknown>>(PARTIAL)
  const model = observable<Record<string, unknown>>({ next: status.defaultDshSelection })
  const list = observable({ byId: { blank: { id: 'blank', blank: true, retainedBy: { mainView: 1 } } } })
  const services = {
    sessions: {
      list,
      binding: (id: string) => ({ sessionId: id, session: { projections: { faceOf: (key: string) =>
        key === 'modelSelection' ? model : runtime } } }),
    },
    modelDirectories: { directoryFor: () => ({
      store: { getSnapshot: () => ({}), subscribe: () => () => {} },
      select: async () => ({}),
    }) },
    workspaces: { list: { getSnapshot: () => ({ items: [{ workspaceId: 'ws', sessionIds: ['blank'] }] }) } },
    uiWorkspace: { startSession: () => {}, connectWorkspace: async () => 'blank' },
  }
  const fixture = createFixture(services, { ...status, agySessionIds: [] }, async (path: string, init: { body?: string }) => {
    if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => ({ ...status, agySessionIds: [] }) }
    if (path === '/api/agy-acp/session-engine') return typeof reply === 'function' ? reply(init.body) : reply
    return { ok: false, status: 404, json: async () => ({}) }
  })
  globalThis.fetch = fixture.globals.fetch as unknown as typeof fetch
  const priorDocument = (globalThis as Record<string, unknown>).document
  ;(globalThis as Record<string, unknown>).document = (fixture.globals as { document: unknown }).document
  const engine = createEngineStore(fixture.context)
  return {
    engine, runtime,
    rootEngine: () => fixture.rootAttributes.get('data-agy-engine'),
    restore: () => {
      fixture.stop()
      globalThis.fetch = ORIGINAL_FETCH
      ;(globalThis as Record<string, unknown>).document = priorDocument
    },
  }
}

const DEFERRED: Reply = { ok: true, status: 200, json: async () => ({ ok: true, model: 'gemini', applied: 'deferred' }) }

test('a deferred switch keeps the overlay instead of falling back to the old family', async () => {
  const fixture = createEngineFixture(DEFERRED)
  try {
    await fixture.engine.switchEngine('blank')
    await drain()
    assert.equal(fixture.engine.getSnapshot().optimistic?.family, 'agy-acp')
    assert.equal(fixture.engine.viewOf('blank').family, 'agy-acp')
    assert.equal(fixture.rootEngine(), 'agy-acp')
  } finally { fixture.restore() }
})

test('the overlay clears once the projection catches up to the deferred choice', async () => {
  const fixture = createEngineFixture(DEFERRED)
  try {
    await fixture.engine.switchEngine('blank')
    await drain()
    fixture.runtime.set({ ...CAUGHT_UP })
    await drain()
    assert.equal(fixture.engine.getSnapshot().optimistic, undefined)
    assert.equal(fixture.engine.viewOf('blank').family, 'agy-acp')
  } finally { fixture.restore() }
})

test('a rejected switch still rolls the overlay back', async () => {
  const fixture = createEngineFixture({ ok: false, status: 409, json: async () => ({ error: 'locked' }) })
  try {
    await fixture.engine.switchEngine('blank')
    await drain()
    const snapshot = fixture.engine.getSnapshot()
    assert.equal(snapshot.optimistic, undefined)
    assert.equal(snapshot.error, 'engine.switchFailed')
    assert.equal(fixture.engine.viewOf('blank').family, 'dsh')
  } finally { fixture.restore() }
})

test('a held deferred overlay still converges when the user switches back to DSH', async () => {
  const fixture = createEngineFixture((body) => {
    const engine = JSON.parse(body ?? '{}').engine
    return engine === 'agy-acp'
      ? { ok: true, status: 200, json: async () => ({ ok: true, model: 'gemini', applied: 'deferred' }) }
      : { ok: true, status: 200, json: async () => ({ ok: true, model: 'dsh-default' }) }
  })
  try {
    await fixture.engine.switchEngine('blank')
    await drain()
    assert.equal(fixture.engine.viewOf('blank').family, 'agy-acp')
    assert.equal(fixture.engine.getSnapshot().optimistic?.family, 'agy-acp')
    await fixture.engine.switchEngine('blank')
    await drain()
    assert.equal(fixture.engine.viewOf('blank').family, 'dsh')
    assert.equal(fixture.rootEngine(), 'dsh')
  } finally { fixture.restore() }
})

test('reconcile keeps deferred and drops only an agreeing projection', () => {
  const requested = { provider: 'agy-acp', model: 'gemini' }
  const optimistic = { sessionId: 'blank', family: 'agy-acp', awaitingReply: true }
  const kept = reconcileOptimisticAfterReply(
    optimistic, 'blank', 'agy-acp', { ok: true, status: 200, model: 'gemini', applied: 'deferred' }, requested, PARTIAL,
  )
  assert.equal(kept.nextOptimistic?.awaitingReply, false)
  assert.equal(kept.nextOptimistic?.family, 'agy-acp')
  const dropped = reconcileOptimisticAfterReply(
    optimistic, 'blank', 'agy-acp', { ok: true, status: 200, model: 'gemini', applied: 'live' }, requested, CAUGHT_UP,
  )
  assert.equal(dropped.nextOptimistic, undefined)
})
