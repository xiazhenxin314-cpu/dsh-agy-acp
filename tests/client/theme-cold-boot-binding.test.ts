/** Cold-boot theme state machine: `themes/status` may resolve before the retained engine binds. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { setImmediate as drain } from 'node:timers/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createFixture, createThemesStatus } from './bundle-fixture.ts'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const requireFromRepo = createRequire(`${REPO}/package.json`)
const ts = requireFromRepo('typescript') as typeof import('typescript')
const cache = new Map<string, unknown>()

function resolveLocal(fromFile: string, specifier: string): string {
  const raw = resolve(dirname(fromFile), specifier)
  for (const candidate of [raw, raw.replace(/\.js$/, '.ts'), raw.replace(/\.js$/, '.tsx'), `${raw}.ts`, `${raw}.tsx`]) {
    try { readFileSync(candidate, 'utf8'); return candidate } catch { /* next candidate */ }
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

const { createThemeController } = loadModule('src/client/features/theme-engine/controller.ts')
const { THEME_BOOT_HINT_KEY, readThemeBootHint } = loadModule('src/client/features/theme-engine/boot-hint.ts')

type Row = Record<string, unknown>

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value) },
    removeItem: (key: string) => { map.delete(key) },
  }
}

function createEngine(initial: Row) {
  let snapshot = initial
  const listeners = new Set<() => void>()
  return {
    store: {
      getSnapshot: () => snapshot,
      subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    },
    bind(next: Row) {
      snapshot = { ...snapshot, ...next }
      for (const listener of [...listeners]) listener()
    },
  }
}

const BASE_ENGINE: Row = {
  family: 'dsh', switching: false, cordisSaving: false, cordisError: false,
  configSaving: false, configError: false, agySessionIds: new Set<string>(),
}

type StatusFetch = (path: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>

function boot(t: { after: (fn: () => void) => void }, engine: Row, statusFetch: StatusFetch) {
  const hintStore = memoryStorage()
  hintStore.setItem(THEME_BOOT_HINT_KEY, JSON.stringify({
    schemaVersion: 1, active: 'gemini-optical', family: 'agy-acp', staticVisualMode: true,
  }))
  const applied: string[] = []
  const fixture = createFixture(
    { theme: { overrideTokens: (id: string) => { applied.push(id); return () => {} } } },
    createThemesStatus(),
    (path: string, init: { method?: string; signal: AbortSignal; body?: string }) => statusFetch(path, init),
  )
  const prior = {
    fetch: globalThis.fetch,
    document: (globalThis as unknown as Record<string, unknown>).document,
    window: (globalThis as unknown as Record<string, unknown>).window,
  }
  ;(globalThis as unknown as Record<string, unknown>).document = fixture.globals.document
  ;(globalThis as unknown as Record<string, unknown>).window = {
    sessionStorage: hintStore,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  }
  globalThis.fetch = fixture.globals.fetch as unknown as typeof fetch
  const themes = createThemeController(fixture.context, engine as never)
  t.after(() => {
    fixture.stop()
    globalThis.fetch = prior.fetch
    ;(globalThis as unknown as Record<string, unknown>).document = prior.document
    ;(globalThis as unknown as Record<string, unknown>).window = prior.window
  })
  return { fixture, themes, hintStore, applied }
}

function hangingStatus(): StatusFetch {
  return (_path, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
  })
}

test('status before the retained engine keeps the provisional family instead of falling back', async (t) => {
  const engine = createEngine({ ...BASE_ENGINE })
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const h = boot(t, engine.store, async (path) => {
    if (path !== '/api/agy-acp-themes/status') return { ok: false, status: 404, json: async () => ({}) }
    await gate
    return { ok: true, status: 200, json: async () => createThemesStatus() }
  })
  await drain()
  assert.equal(h.themes.getSnapshot().available, false, 'React never sees provisional availability')
  assert.equal(h.themes.getSnapshot().config, undefined, 'provisional config stays internal')
  assert.equal(h.fixture.rootAttributes.get('data-agy-theme'), 'gemini-optical', 'hinted tokens still paint')
  assert.equal(h.fixture.rootAttributes.get('data-agy-static'), 'true', 'the static hint is honoured')
  assert.equal(h.fixture.rootAttributes.get('data-agy-theme-boot-pending'), 'true', 'fallback Hero withheld')

  release()
  await drain()
  await drain()
  assert.equal(h.themes.getSnapshot().active, 'gemini-optical')
  assert.equal(h.themes.getSnapshot().available, false, 'a status reply alone is not authoritative')
  assert.equal(h.fixture.rootAttributes.get('data-agy-theme'), 'gemini-optical', 'status-first must not fall back to dsh-native')
  assert.equal(h.fixture.rootAttributes.get('data-agy-theme-boot-pending'), 'true')

  engine.bind({
    sessionId: 'agy-1',
    family: 'agy-acp',
    runtime: { locked: true, family: 'agy-acp', lockedProvider: 'agy-acp', lockedModel: 'gemini', strictSingleModelLock: false, cordisEnabled: false },
  })
  await drain()
  assert.equal(h.themes.getSnapshot().available, true, 'the retained engine settles the theme')
  assert.equal(h.themes.getSnapshot().active, 'gemini-optical')
  assert.equal(h.themes.getSnapshot().config?.agyTheme, 'gemini-optical')
  assert.equal(h.fixture.rootAttributes.get('data-agy-theme'), 'gemini-optical')
  assert.equal(h.fixture.rootAttributes.get('data-agy-static'), 'false', 'authoritative config now owns static mode')
  assert.equal(h.fixture.rootAttributes.get('data-agy-theme-boot-pending'), undefined, 'marker removed on binding')
  const hint = readThemeBootHint(h.hintStore)
  assert.equal(hint?.active, 'gemini-optical')
  assert.equal(hint?.family, 'agy-acp')
})

test('an explicit DSH binding ends the provisional window before status resolves', async (t) => {
  const engine = createEngine({ ...BASE_ENGINE })
  const h = boot(t, engine.store, hangingStatus())
  await drain()
  assert.equal(h.fixture.rootAttributes.get('data-agy-theme-boot-pending'), 'true')

  engine.bind({ sessionId: 'dsh-1', family: 'dsh' })
  await drain()
  assert.equal(h.themes.getSnapshot().available, false)
  assert.equal(h.themes.getSnapshot().active, 'dsh-native', 'the provisional AGY theme is dropped')
  assert.equal(h.fixture.rootAttributes.get('data-agy-theme'), undefined)
  assert.equal(h.fixture.rootAttributes.get('data-agy-static'), 'false')
  assert.equal(h.fixture.rootAttributes.get('data-agy-theme-boot-pending'), undefined, 'no stale Hero hiding')
  assert.equal(readThemeBootHint(h.hintStore), undefined, 'the stale hint fails closed')
})

test('an authoritative status failure during the provisional window fails closed', async (t) => {
  const engine = createEngine({ ...BASE_ENGINE })
  const h = boot(t, engine.store, async () => ({ ok: false, status: 500, json: async () => ({}) }))
  await drain()
  await drain()
  assert.equal(h.themes.getSnapshot().available, false)
  assert.equal(h.themes.getSnapshot().active, 'dsh-native')
  assert.equal(h.fixture.rootAttributes.get('data-agy-theme'), undefined)
  assert.equal(h.fixture.rootAttributes.get('data-agy-theme-boot-pending'), undefined)
  assert.equal(readThemeBootHint(h.hintStore), undefined)
})
