/**
 * Ownership and admission tests for the `./themes` subpath plugin's HTTP surface
 * (`GET /api/agy-acp-themes/status`, `POST /api/agy-acp-themes/config`): the theme
 * entry owns the keys, their validation, and the row every write lands on.
 * Fixtures are synthetic; no live Host, profile, or config file is touched.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { registerThemesWebRoutes } from '../../lib/host/routes/themes-api.js'
import { Config, apply as applyThemes, name as themesName } from '../../lib/host/themes.js'
import { isThemesPluginEnabled, registerThemesActivation, writeThemesConfig } from '../../lib/host/theme-state.js'
import { createThemesWriter } from '../../lib/host/themes-config.js'

type Peer = { principal?: { kind?: string } }

function createVolatile<T>(initial: T) {
  let value = initial
  return {
    get: () => value,
    set: (next: T) => {
      value = next
    },
  }
}

function createThemesConfig(overrides: Record<string, unknown> = {}) {
  return {
    dshTheme: createVolatile('dsh-native'),
    agyTheme: createVolatile('gemini-optical'),
    activeTheme: createVolatile('dsh-native'),
    agyAutoLink: createVolatile(true),
    agyAutoTheme: createVolatile('gemini-optical'),
    manualOverride: createVolatile(false),
    staticVisualMode: createVolatile(false),
    heroAsciiEnabled: createVolatile(true),
    heroAsciiLayout: createVolatile('twins-diagonal'),
    heroAsciiColorMode: createVolatile('mono-tint'),
    heroAsciiCellSize: createVolatile(10),
    heroTitle: createVolatile(''),
    heroBadge: createVolatile(''),
    ...overrides,
  }
}

const THEMES_ENTRY = { id: 'agy-acp-themes', options: { name: '@xiaoxia/dsh-agy-acp/themes' } }

function makeRequest(method: string, url: string, body?: unknown): Record<string, unknown> {
  const payload = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')]
  return {
    method,
    url,
    async *[Symbol.asyncIterator]() {
      for (const chunk of payload) yield chunk
    },
  }
}

function makeResponse() {
  const headers: Record<string, string> = {}
  let statusCode = 200
  let raw: Buffer = Buffer.alloc(0)
  let headersSent = false
  const res = {
    get statusCode() { return statusCode },
    set statusCode(value: number) { statusCode = value },
    get headersSent() { return headersSent },
    get writableEnded() { return false },
    setHeader(name: string, value: string) { headers[name.toLowerCase()] = value },
    end(value: unknown = '') {
      headersSent = true
      raw = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8')
    },
    destroy() {},
  }
  return {
    res,
    get status() { return statusCode },
    get headers() { return headers },
    json(): Record<string, any> { return JSON.parse(raw.toString('utf8')) as Record<string, any> },
  }
}

/** Shared profile rows plus the edit calls they recorded. */
function createEditor(store: Record<string, Record<string, unknown>>) {
  const edits: Array<{ entryId: string; row: Record<string, unknown> }> = []
  return {
    edits,
    async edit(entry: unknown, change: (c: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>) {
      const id = (entry as { id?: string } | undefined)?.id ?? ''
      const next = change({ ...(store[id] ?? {}) }, {})
      store[id] = { ...next }
      edits.push({ entryId: id, row: { ...next } })
    },
    configuration() {
      return Object.keys(store).map((id) => ({
        entry: id === 'agy-acp-themes' ? { ...THEMES_ENTRY } : { id, options: { name: '@xiaoxia/dsh-agy-acp' } },
        override: { ...(store[id] ?? {}) },
      }))
    },
  }
}

function createHarness(options: { store?: Record<string, Record<string, unknown>>; config?: Record<string, unknown>; persist?: boolean } = {}) {
  const store = options.store ?? {}
  const editor = createEditor(store)
  const config = (options.config ?? createThemesConfig()) as ReturnType<typeof createThemesConfig>
  const writer = createThemesWriter({
    config: config as never,
    getEntry: () => THEMES_ENTRY,
    getEditor: () => (options.persist === false ? undefined : (editor as never)),
  })
  let handler: ((req: unknown, res: unknown, peer?: Peer) => Promise<void>) | undefined
  const webServer = {
    register(opts: { handler: typeof handler }) {
      handler = opts.handler
      return () => {}
    },
  }
  const ctx = {
    get(name: string) {
      return name === 'webServer' ? webServer : undefined
    },
    logger: { warn() {} },
  }
  const unregister = registerThemesWebRoutes({ ctx: ctx as never, writer })
  assert.equal(typeof handler, 'function')
  return {
    config,
    editor,
    store,
    writer,
    unregister,
    async invoke(method: string, url: string, peer?: Peer, body?: unknown) {
      const captured = makeResponse()
      await handler!(makeRequest(method, url, body), captured.res, peer)
      return captured
    },
  }
}

const OWNER: Peer = { principal: { kind: 'owner' } }
const VIEWER: Peer = { principal: { kind: 'viewer' } }

test('theme status is one flat snapshot and admits only the local owner', async () => {
  const h = createHarness()
  const status = await h.invoke('GET', '/api/agy-acp-themes/status', OWNER)
  assert.equal(status.status, 200)
  const body = status.json()
  assert.equal(body.enabled, true)
  assert.equal('themeConfig' in body, false)
  assert.equal(body.dshTheme, 'dsh-native')
  assert.equal(body.agyTheme, 'gemini-optical')
  assert.equal(body.activeTheme, 'dsh-native')
  assert.equal(body.agyAutoTheme, 'gemini-optical')
  assert.equal(body.staticVisualMode, false)
  assert.equal(body.heroAsciiEnabled, true)
  assert.equal(body.heroAsciiLayout, 'twins-diagonal')
  assert.equal(body.heroAsciiColorMode, 'mono-tint')
  assert.equal(body.heroAsciiCellSize, 10)
  assert.equal(body.heroTitle, '')
  assert.equal(body.heroBadge, '')

  for (const peer of [undefined, VIEWER, { principal: { kind: 'remote-access' } } as Peer]) {
    const denied = await h.invoke('GET', '/api/agy-acp-themes/status', peer)
    assert.equal(denied.status, 403)
    assert.deepEqual(denied.json(), { error: 'Forbidden' })
    const refused = await h.invoke('POST', '/api/agy-acp-themes/config', peer, { staticVisualMode: true })
    assert.equal(refused.status, 403)
    assert.equal(h.config.staticVisualMode.get(), false)
  }

  assert.equal((await h.invoke('GET', '/api/agy-acp-themes/other', OWNER)).status, 404)
  assert.equal((await h.invoke('POST', '/api/agy-acp-themes/status', OWNER, {})).status, 404)
  h.unregister()
})

test('invalid theme values are refused before anything is persisted', async () => {
  const h = createHarness()
  const cases: Array<Record<string, unknown>> = [
    { dshTheme: 'neon-skin' },
    { agyTheme: 'neon-skin' },
    { heroAsciiLayout: 'twins-spiral' },
    { heroAsciiColorMode: 'rainbow' },
    { heroAsciiCellSize: 9 },
    { heroAsciiCellSize: '10' },
    { staticVisualMode: 'yes' },
    { heroAsciiEnabled: 1 },
    { heroTitle: 'x'.repeat(81) },
    { heroBadge: 'x'.repeat(33) },
    { heroTitle: 123 },
  ]
  for (const payload of cases) {
    const refused = await h.invoke('POST', '/api/agy-acp-themes/config', OWNER, payload)
    assert.equal(refused.status, 400, JSON.stringify(payload))
    assert.match(refused.json().error, /^Invalid /)
  }
  assert.equal(h.editor.edits.length, 0)
  assert.equal(h.config.staticVisualMode.get(), false)
  assert.equal(h.config.heroTitle.get(), '')
  // A body of foreign fields is not a theme save and never echoes as one.
  const foreign = await h.invoke('POST', '/api/agy-acp-themes/config', OWNER, { soulMemoryEnabled: true })
  assert.equal(foreign.status, 400)
  assert.deepEqual(foreign.json(), { error: 'No theme settings in request' })
  assert.equal(h.editor.edits.length, 0)
  h.unregister()
})

test('a valid write lands on the theme entry row, applies, and echoes the snapshot', async () => {
  const h = createHarness()
  const saved = await h.invoke('POST', '/api/agy-acp-themes/config', OWNER, {
    dshTheme: 'editorial-warm',
    agyTheme: 'prism-titanium',
    agyAutoLink: false,
    manualOverride: true,
    staticVisualMode: true,
    heroAsciiColorMode: 'aurora',
    heroAsciiCellSize: 8,
    heroTitle: '  Antigravity Studio  ',
    heroBadge: '  PRO  ',
  })
  assert.equal(saved.status, 200)
  const body = saved.json()
  assert.equal(body.dshTheme, 'editorial-warm')
  assert.equal(body.activeTheme, 'editorial-warm')
  assert.equal(body.agyTheme, 'prism-titanium')
  assert.equal(body.agyAutoTheme, 'prism-titanium')
  assert.equal(body.agyAutoLink, false)
  assert.equal(body.manualOverride, true)
  assert.equal(body.staticVisualMode, true)
  assert.equal(body.heroAsciiColorMode, 'aurora')
  assert.equal(body.heroAsciiCellSize, 8)
  assert.equal(body.heroTitle, 'Antigravity Studio')
  assert.equal(body.heroBadge, 'PRO')
  // A config reply is the flat snapshot; `enabled` marks only the status route.
  assert.equal('enabled' in body, false)

  // The write is recorded on the theme entry's own row, legacy aliases included.
  assert.equal(h.editor.edits.length, 1)
  assert.equal(h.editor.edits[0]!.entryId, 'agy-acp-themes')
  const row = h.store['agy-acp-themes']!
  assert.equal(row.dshTheme, 'editorial-warm')
  assert.equal(row.activeTheme, 'editorial-warm')
  assert.equal(row.agyTheme, 'prism-titanium')
  assert.equal(row.agyAutoTheme, 'prism-titanium')
  assert.equal(row.heroTitle, 'Antigravity Studio')
  // The live volatile fields carry the same values, without a reload.
  assert.equal(h.config.staticVisualMode.get(), true)
  assert.equal(h.config.heroTitle.get(), 'Antigravity Studio')

  const refreshed = await h.invoke('GET', '/api/agy-acp-themes/status', OWNER)
  assert.equal(refreshed.status, 200)
  assert.equal(refreshed.json().agyAutoLink, false)
  assert.equal(refreshed.json().manualOverride, true)
  assert.equal(refreshed.json().heroTitle, 'Antigravity Studio')
  assert.equal(refreshed.json().staticVisualMode, true)
  h.unregister()
})

test('the writer never reports a theme change it could not persist', async () => {
  const h = createHarness({ persist: false })
  const refused = await h.invoke('POST', '/api/agy-acp-themes/config', OWNER, { staticVisualMode: true })
  assert.equal(refused.status, 503)
  assert.deepEqual(refused.json(), { error: 'Theme config persistence is unavailable' })
  assert.equal(h.config.staticVisualMode.get(), false)
  const status = await h.invoke('GET', '/api/agy-acp-themes/status', OWNER)
  assert.equal(status.json().staticVisualMode, false)
  h.unregister()
})

test('pre-split profile settings are read back, and explicit theme values still win', async () => {
  const store: Record<string, Record<string, unknown>> = {
    'agy-acp': { dshTheme: 'editorial-warm', heroTitle: 'Legacy Studio', staticVisualMode: true, heroAsciiCellSize: 8 },
    'agy-acp-themes': {},
  }
  const h = createHarness({ store })
  let body = (await h.invoke('GET', '/api/agy-acp-themes/status', OWNER)).json()
  assert.equal(body.dshTheme, 'editorial-warm')
  assert.equal(body.activeTheme, 'editorial-warm')
  assert.equal(body.heroTitle, 'Legacy Studio')
  assert.equal(body.staticVisualMode, true)
  assert.equal(body.heroAsciiCellSize, 8)

  // A value chosen here is written on this row and outranks the legacy layer.
  const saved = await h.invoke('POST', '/api/agy-acp-themes/config', OWNER, { dshTheme: 'prism-titanium', heroTitle: 'Own Studio' })
  assert.equal(saved.status, 200)
  body = saved.json()
  assert.equal(body.dshTheme, 'prism-titanium')
  assert.equal(body.heroTitle, 'Own Studio')
  // Untouched legacy keys keep their old values instead of resetting to defaults.
  assert.equal(body.staticVisualMode, true)
  assert.equal(body.heroAsciiCellSize, 8)
  // The legacy row keeps its content: the migration is read-only.
  assert.equal(store['agy-acp']!.dshTheme, 'editorial-warm')
  h.unregister()
})

test('a corrupt legacy layer falls back to defaults instead of leaking', async () => {
  const store: Record<string, Record<string, unknown>> = {
    'agy-acp': { dshTheme: 'neon-skin', heroAsciiCellSize: 11, heroAsciiLayout: 'twins-spiral', staticVisualMode: 'yes' },
    'agy-acp-themes': {},
  }
  const h = createHarness({ store })
  const body = (await h.invoke('GET', '/api/agy-acp-themes/status', OWNER)).json()
  assert.equal(body.dshTheme, 'dsh-native')
  assert.equal(body.heroAsciiCellSize, 10)
  assert.equal(body.heroAsciiLayout, 'twins-diagonal')
  assert.equal(body.staticVisualMode, false)
  h.unregister()
})

test('the theme entry wires its routes and activation, then unwires both', async () => {
  const store: Record<string, Record<string, unknown>> = { 'agy-acp-themes': {} }
  const editor = createEditor(store)
  const config = createThemesConfig()
  let handler: ((req: unknown, res: unknown, peer?: Peer) => Promise<void>) | undefined
  let routeDisposed = false
  const webServer = {
    register(opts: { handler: typeof handler }) {
      handler = opts.handler
      return () => {
        routeDisposed = true
        handler = undefined
      }
    },
  }
  const effects: Array<() => void> = []
  const rootCtx: any = {
    fiber: { entry: { ...THEMES_ENTRY } },
    effect(fn: () => (() => void) | void) {
      const dispose = fn()
      if (typeof dispose === 'function') effects.push(dispose)
      return () => dispose?.()
    },
    inject(_deps: string[], fn: (scoped: any) => void) {
      const scopedEffects: Array<() => void> = []
      const scoped = {
        effect(f: () => (() => void) | void) {
          const dispose = f()
          if (typeof dispose === 'function') scopedEffects.push(dispose)
          return () => dispose?.()
        },
        get: (name: string) => rootCtx.get(name),
        logger: { warn() {} },
      }
      fn(scoped)
      return {
        dispose() {
          for (const dispose of scopedEffects.splice(0).reverse()) dispose()
        },
      }
    },
    get(name: string) {
      return name === 'webServer' ? webServer : name === 'configEditor' ? editor : undefined
    },
    logger: { warn() {} },
  }

  applyThemes(rootCtx, config as never)
  assert.equal(themesName, 'agy-acp-themes')
  assert.equal(isThemesPluginEnabled(), true)
  assert.equal(typeof handler, 'function')

  const invoke = async (method: string, url: string, body?: unknown) => {
    const captured = makeResponse()
    await handler!(makeRequest(method, url, body), captured.res, OWNER)
    return captured
  }
  const status = await invoke('GET', '/api/agy-acp-themes/status')
  assert.equal(status.status, 200)
  assert.equal(status.json().enabled, true)
  assert.equal(status.json().heroAsciiLayout, 'twins-diagonal')

  const saved = await invoke('POST', '/api/agy-acp-themes/config', { heroAsciiLayout: 'twins-orbit', heroAsciiCellSize: 12 })
  assert.equal(saved.status, 200)
  assert.equal(saved.json().heroAsciiLayout, 'twins-orbit')
  assert.equal(store['agy-acp-themes']!.heroAsciiLayout, 'twins-orbit')
  assert.equal(config.heroAsciiLayout.get(), 'twins-orbit')

  for (const dispose of effects.splice(0).reverse()) dispose()
  assert.equal(isThemesPluginEnabled(), false)
  assert.equal(routeDisposed, true)
  assert.equal(handler, undefined)
})

test('the entry exports its own Config, which the loader can validate rows against', () => {
  const defaults = Config({})
  // Volatile fields keep the get/set shape the plugin receives from the loader.
  assert.equal(defaults.dshTheme.get(), 'dsh-native')
  assert.equal(defaults.agyTheme.get(), 'gemini-optical')
  assert.equal(defaults.staticVisualMode.get(), false)
  assert.equal(defaults.heroAsciiEnabled.get(), true)
  assert.equal(defaults.heroAsciiLayout.get(), 'twins-diagonal')
  assert.equal(defaults.heroAsciiColorMode.get(), 'mono-tint')
  assert.equal(defaults.heroAsciiCellSize.get(), 10)
  assert.equal(defaults.heroTitle.get(), '')
  assert.equal(defaults.heroBadge.get(), '')

  const stored = Config({ dshTheme: 'editorial-warm', staticVisualMode: true, heroAsciiCellSize: 8, heroTitle: 'Studio' })
  assert.equal(stored.dshTheme.get(), 'editorial-warm')
  assert.equal(stored.staticVisualMode.get(), true)
  assert.equal(stored.heroAsciiCellSize.get(), 8)
  assert.equal(stored.heroTitle.get(), 'Studio')

  assert.throws(() => Config({ dshTheme: 'neon-skin' }))
  assert.throws(() => Config({ heroAsciiCellSize: 9 }))
})

test('themes activation disposers are idempotent and survive overlapping hot reloads cleanly', async () => {
  const calls: string[] = []
  const makeWriter = (tag: string) => ({
    snapshot: () => ({} as never),
    write: async () => {
      calls.push(tag)
      return { status: 200 as const, snapshot: {} as never }
    },
  })

  const dispose1 = registerThemesActivation(makeWriter('w1'))
  const dispose2 = registerThemesActivation(makeWriter('w2'))
  assert.equal(isThemesPluginEnabled(), true)

  // Latest registration owns writes.
  assert.equal((await writeThemesConfig({ staticVisualMode: true })).status, 200)
  assert.deepEqual(calls, ['w2'])

  // Disposing the older registration twice must not affect the newer registration.
  dispose1()
  dispose1()
  assert.equal(isThemesPluginEnabled(), true)
  assert.equal((await writeThemesConfig({ staticVisualMode: false })).status, 200)
  assert.deepEqual(calls, ['w2', 'w2'])

  // Re-registering a third writer and disposing it must fall back to remaining w2, not leak w3.
  const dispose3 = registerThemesActivation(makeWriter('w3'))
  assert.equal((await writeThemesConfig({})).status, 200)
  assert.deepEqual(calls, ['w2', 'w2', 'w3'])
  dispose3()
  assert.equal(isThemesPluginEnabled(), true)
  assert.equal((await writeThemesConfig({})).status, 200)
  assert.deepEqual(calls, ['w2', 'w2', 'w3', 'w2'])

  // Disposing the last remaining registration disables writes completely.
  dispose2()
  dispose2()
  assert.equal(isThemesPluginEnabled(), false)
  const refused = await writeThemesConfig({})
  assert.equal(refused.status, 409)
})
