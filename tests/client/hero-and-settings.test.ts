import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate as drain } from 'node:timers/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createFixture, createNavigation, createThemesStatus, findAllElements, findElement, status, type Element } from './bundle-fixture.ts'

const code = await readFile(new URL('../../lib/client.js', import.meta.url), 'utf8')
const ALLOWED = new Set(['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis'])

function createStatefulHarness() {
  const stateSlots: unknown[] = []
  let cursor = 0
  const effects: Array<() => void | (() => void)> = []
  const cleanups: Array<() => void> = []
  const jsx = (type: unknown, props: unknown) => ({ type, props })
  function load(globals: object = {}) {
    const declarations: { id: string; factory: (load: (id: string) => unknown) => unknown }[] = []
    const extraWindow = (globals as { window?: object }).window
    runInNewContext(code, {
      AbortController,
      setInterval,
      clearInterval,
      setTimeout,
      clearTimeout,
      ...globals,
      window: {
        __ModuleLoader__: { load: (declaration: (typeof declarations)[number]) => declarations.push(declaration) },
        ...(extraWindow ?? {}),
      },
    }, { filename: 'lib/client.js', timeout: 1000 })
    const client = declarations[0].factory(id => {
      assert.ok(ALLOWED.has(id), `Unexpected runtime require: ${id}`)
      if (id === 'react') return {
        useSyncExternalStore: (_: unknown, get: () => unknown) => get(),
        useState: <T,>(init: T | (() => T)) => {
          const idx = cursor++
          if (!(idx in stateSlots)) stateSlots[idx] = typeof init === 'function' ? (init as () => T)() : init
          return [stateSlots[idx] as T, (next: T | ((prev: T) => T)) => {
            stateSlots[idx] = typeof next === 'function' ? (next as (prev: T) => T)(stateSlots[idx] as T) : next
          }] as const
        },
        useRef: <T,>(init: T) => ({ current: init }),
        useId: () => 'test-id',
        useMemo: <T,>(fn: () => T) => fn(),
        useEffect: (fn: () => void | (() => void)) => { effects.push(fn) },
      }
      if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: Symbol('Fragment') }
      return {}
    }) as { apply: (context: unknown) => void; inject: string[] }
    return client
  }
  function expand(node: unknown): unknown {
    if (Array.isArray(node)) return node.map(expand)
    if (typeof node !== 'object' || node === null || !('props' in node)) return node
    const element = node as Element
    if (typeof element.type === 'function') return expand(element.type(element.props))
    if (typeof element.type === 'symbol') return expand(element.props.children)
    return { ...element, props: { ...element.props, children: expand(element.props.children) } }
  }
  function renderTree(renderFn: () => unknown): unknown {
    cursor = 0
    return expand(renderFn())
  }
  return {
    load,
    renderTree,
    flushEffects: () => {
      while (effects.length) {
        const ret = effects.shift()?.()
        if (typeof ret === 'function') cleanups.push(ret)
      }
    },
    runCleanups: () => {
      while (cleanups.length) cleanups.shift()?.()
    },
  }
}

test('client locale dictionaries register every key from locale/en.json and locale/zh.json with Antigravity copy', async t => {
  const enJson = JSON.parse(await readFile(new URL('../../locale/en.json', import.meta.url), 'utf8')) as Record<string, unknown>
  const zhJson = JSON.parse(await readFile(new URL('../../locale/zh.json', import.meta.url), 'utf8')) as Record<string, unknown>
  const { load } = createStatefulHarness()
  const registered: Record<string, Record<string, string>> = {}
  const fixture = createFixture()
  t.after(fixture.stop)
  fixture.context.locale.register = ((ns: string, loc: string, dict: Record<string, string>) => {
    assert.equal(ns, 'agy-acp')
    registered[loc] = dict
    return () => { delete registered[loc] }
  }) as typeof fixture.context.locale.register
  load(fixture.globals).apply(fixture.context)
  for (const [loc, source] of [['en', enJson], ['zh', zhJson]] as const) {
    const expectedKeys = Object.keys(source).filter(k => k !== 'meta')
    for (const key of expectedKeys) {
      assert.equal(registered[loc][key], source[key], `Mismatch for ${loc}:${key}`)
    }
  }
  assert.equal(registered.en['settings.tabLabel'], 'Antigravity')
  assert.equal(registered.zh['settings.tabLabel'], 'Antigravity')
  assert.equal(registered.en['settings.pageTitle'], 'Antigravity')
  assert.equal(registered.en['engine.useAgy'], 'Use Antigravity for this session')
  assert.equal(registered.zh['engine.useAgy'], '此会话使用 Antigravity')
  assert.equal(registered.en['sidebar.engineAgy'], 'Engine: Antigravity')
  assert.equal(registered.zh['sidebar.engineAgy'], '引擎：Antigravity')
  assert.equal(registered.en['model.menuAgy'], 'Antigravity models')
  assert.equal(registered.zh['model.menuAgy'], 'Antigravity 模型')
})

test('Figure 1 Hero Cordis toggle hides in DSH or disabled-cordis, renders & toggles in AGY, and disables when locked', async t => {
  const { load, renderTree, flushEffects } = createStatefulHarness()
  const { list, services, sourceProjection, defaultModel } = createNavigation(false)
  let cordisServerState = true
  let failPost = false
  const fixture = createFixture(services, status, async (path, init) => {
    if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => status }
    if (path.startsWith('/api/agy-acp/session-options') && init.method !== 'POST') {
      return { ok: true, status: 200, json: async () => ({ sessionId: 'source', cordisEnabled: cordisServerState }) }
    }
    if (path === '/api/agy-acp/session-options' && init.method === 'POST') {
      if (failPost) return { ok: false, status: 500, json: async () => ({ error: 'boom' }) }
      const body = JSON.parse(init.body ?? '{}') as { cordisEnabled: boolean }
      cordisServerState = body.cordisEnabled
      return { ok: true, status: 200, json: async () => ({ sessionId: 'source', cordisEnabled: cordisServerState }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  })
  t.after(fixture.stop)
  load(fixture.globals).apply(fixture.context)
  await drain()

  const heroSlot = [...fixture.registrations].find(r => r.options.name === 'conversation.hero.options')
  assert.ok(heroSlot)
  const props = {
    sessionId: 'source',
    t: (k: string) => k,
    useSessions: (sel: (s: unknown) => unknown) => sel(list.getSnapshot()),
    useProjection: (key: string) => key === 'modelSelection' ? defaultModel.getSnapshot() : sourceProjection.getSnapshot(),
  }

  // 1. DSH mode: completely hidden (null).
  assert.equal(findElement(renderTree(() => heroSlot.render(props)), el => el.type === 'button'), undefined)
  assert.equal(fixture.rootAttributes.get('data-agy-engine'), 'dsh')

  // 2. Switch to AGY blank mode: root dataset updates + Cordis button renders + syncs via GET session-options.
  defaultModel.set({ next: { provider: 'agy-acp', model: 'gemini' } })
  assert.equal(fixture.rootAttributes.get('data-agy-engine'), 'agy-acp')
  assert.equal(fixture.rootAttributes.get('data-agy-hide-preset'), 'true')
  assert.ok(fixture.styleContents.some(css =>
    css.includes('html[data-agy-engine="agy-acp"][data-agy-hide-preset="true"] [data-slot="conversation.hero.agentPreset"]')
    && css.includes('display: none !important'),
  ))

  let btn = findElement(renderTree(() => heroSlot.render(props)), el => el.type === 'button')
  assert.ok(btn)
  assert.equal(btn.props.className, 'agy-acp-hero-cordis')
  assert.equal(btn.props['aria-checked'], false)
  flushEffects()
  await drain()

  btn = findElement(renderTree(() => heroSlot.render(props)), el => el.type === 'button')
  assert.equal(btn?.props['aria-checked'], true)

  // 3. Click toggles optimistically and POSTs to /api/agy-acp/session-options.
  if (typeof btn?.props.onClick === 'function') btn.props.onClick()
  btn = findElement(renderTree(() => heroSlot.render(props)), el => el.type === 'button')
  assert.equal(btn?.props['aria-checked'], false)
  await drain()
  btn = findElement(renderTree(() => heroSlot.render(props)), el => el.type === 'button')
  const postReq = fixture.requests.find(r => r.path === '/api/agy-acp/session-options' && r.method === 'POST')
  assert.ok(postReq)
  assert.deepEqual(JSON.parse(postReq.body ?? ''), { sessionId: 'source', cordisEnabled: false })

  // 4. Failed POST rolls back and marks data-problem="true".
  failPost = true
  if (typeof btn?.props.onClick === 'function') btn.props.onClick()
  await drain()
  btn = findElement(renderTree(() => heroSlot.render(props)), el => el.type === 'button')
  assert.equal(btn?.props['aria-checked'], false)
  assert.equal(btn?.props['data-problem'], 'true')

  // 5. Locked session disables button with locked tooltip.
  sourceProjection.set({ locked: true, family: 'agy-acp', cordisEnabled: false })
  btn = findElement(renderTree(() => heroSlot.render(props)), el => el.type === 'button')
  assert.equal(btn?.props.disabled, true)
  assert.equal(btn?.props['data-locked'], 'true')
  assert.equal(btn?.props.title, 'cordis.lockedTooltip')

  // 6. When cordis submodule disabled in Plugins, toggle disappears completely.
  const disabledFixture = createFixture(services, { ...status, submodules: { ...status.submodules, cordisPluginEnabled: false } })
  t.after(disabledFixture.stop)
  load(disabledFixture.globals).apply(disabledFixture.context)
  await drain()
  const disabledHero = [...disabledFixture.registrations].find(r => r.options.name === 'conversation.hero.options')
  assert.equal(findElement(renderTree(() => disabledHero?.render(props)), el => el.type === 'button'), undefined)
})

test('Figure 2 Settings tab renders 3 clean cards, 2-step logout, OAuth drawer, and module/runtime toggles', async t => {
  const { load, renderTree } = createStatefulHarness()
  let liveStatus = structuredClone(status)
  const fixture = createFixture(
    { theme: { overrideTokens: () => () => {} } },
    liveStatus,
    async (path, init) => {
      if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => liveStatus }
      if (path === '/api/agy-acp/config' && init.method === 'POST') {
        const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>
        liveStatus = {
          ...liveStatus,
          ...(typeof body.soulMemoryEnabled === 'boolean' ? { soulMemoryEnabled: body.soulMemoryEnabled } : {}),
          ...(typeof body.hideHeroPresetInAgy === 'boolean' ? { hideHeroPresetInAgy: body.hideHeroPresetInAgy } : {}),
          ...(typeof body.accountRemark === 'string' ? { accountRemark: body.accountRemark } : {}),
        }
        return { ok: true, status: 200, json: async () => ({
          soulMemoryEnabled: liveStatus.soulMemoryEnabled,
          cordisDefaultEnabled: liveStatus.cordisDefaultEnabled,
          presentEnabled: liveStatus.presentEnabled,
          hideHeroPresetInAgy: liveStatus.hideHeroPresetInAgy,
          accountRemark: liveStatus.accountRemark,
        }) }
      }
      if (path === '/api/agy-acp/auth/logout' && init.method === 'POST') {
        liveStatus = {
          ...liveStatus,
          authStatus: { ...liveStatus.authStatus, signedIn: false, tierName: null, quotaGroups: [], loginState: 'idle', authUrl: null, loginError: null },
        }
        return { ok: true, status: 200, json: async () => liveStatus.authStatus }
      }
      if (path === '/api/agy-acp/auth/login' && init.method === 'POST') {
        liveStatus = {
          ...liveStatus,
          authStatus: { ...liveStatus.authStatus, signedIn: false, loginState: 'pending', authUrl: 'https://accounts.google.com/o/oauth2/auth?x=1', loginError: null },
        }
        return { ok: true, status: 200, json: async () => liveStatus.authStatus }
      }
      if (path === '/api/agy-acp/auth/callback' && init.method === 'POST') {
        liveStatus = {
          ...liveStatus,
          authStatus: { ...liveStatus.authStatus, signedIn: true, tierName: 'Google AI Pro', loginState: 'idle', authUrl: null, loginError: null },
        }
        return { ok: true, status: 200, json: async () => liveStatus.authStatus }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    },
  )
  t.after(fixture.stop)
  load(fixture.globals).apply(fixture.context)
  await drain()

  const section = [...fixture.registrations].find(r => r.options.name === 'settings.section')
  const icon = [...fixture.registrations].find(r => r.options.name === 'settings.section.icon')
  assert.ok(section && icon)
  assert.equal(typeof section.options.label, 'function')
  assert.equal((section.options.label as () => string)(), 'settings.tabLabel')
  const iconTree = renderTree(() => icon.render({ size: 16, active: true })) as Element
  assert.equal(iconTree.type, 'svg')
  assert.equal(iconTree.props.width, 16)

  const renderPage = () => renderTree(() => section.render({ close: () => {}, t: (k: string, p?: Record<string, unknown>) => p?.pct !== undefined ? `${p.pct}%` : k }))
  let tree = renderPage()

  // Drawer hidden when idle, 3 cards rendered, quota bars & tier present.
  assert.equal(findElement(tree, el => el.props.className === 'agy-acp-auth-drawer'), undefined)
  const cards = findAllElements(tree, el => el.props.className === 'agy-acp-settings-card')
  assert.equal(cards.length, 3)
  assert.ok(findElement(tree, el => el.props.children === 'Google AI Pro'))
  assert.ok(findElement(tree, el => el.props.children === '72%'))

  // Toggle hideHeroPresetInAgy -> updates root dataset immediately!
  const switches = findAllElements(tree, el => el.type === 'input' && el.props.role === 'switch')
  const hidePresetSwitch = switches.find(el => el.props['aria-label'] === 'settings.runtime.hideHeroPreset')
  assert.ok(hidePresetSwitch)
  if (typeof hidePresetSwitch.props.onChange === 'function') hidePresetSwitch.props.onChange({ currentTarget: { checked: false } })
  await drain()
  assert.equal(fixture.rootAttributes.get('data-agy-hide-preset'), 'false')

  // Account remark row is removed; toggle Soul & Memory -> posts to /api/agy-acp/config.
  assert.equal(findElement(tree, el => el.type === 'input' && el.props.id === 'agy-acp-remark-input'), undefined)
  const memorySwitch = findAllElements(tree, el => el.type === 'input' && el.props.role === 'switch')
    .find(el => el.props['aria-label'] === 'settings.modules.memoryTitle')
  assert.ok(memorySwitch)
  if (typeof memorySwitch.props.onChange === 'function') memorySwitch.props.onChange({ currentTarget: { checked: false } })
  await drain()
  assert.equal(liveStatus.soulMemoryEnabled, false)
  assert.ok(findElement(tree, el => el.props.children === 'settings.runtime.strictLockOff'))
  assert.ok(findElement(tree, el => el.props['data-agy-strict-lock'] === '' && el.props['data-readonly'] === 'true'))

  // 2-step Logout: first click asks confirmation without calling /auth/logout.
  let buttons = findAllElements(tree, el => el.type === 'button')
  const logoutBtn = buttons.find(b => b.props.children === 'settings.account.logout')
  assert.ok(logoutBtn)
  if (typeof logoutBtn.props.onClick === 'function') logoutBtn.props.onClick()
  assert.equal(fixture.requests.some(r => r.path === '/api/agy-acp/auth/logout'), false)

  tree = renderPage()
  buttons = findAllElements(tree, el => el.type === 'button')
  const confirmLogoutBtn = buttons.find(b => b.props.children === 'settings.account.logoutConfirm')
  assert.ok(confirmLogoutBtn)
  if (typeof confirmLogoutBtn.props.onClick === 'function') confirmLogoutBtn.props.onClick()
  await drain()
  assert.equal(fixture.requests.some(r => r.path === '/api/agy-acp/auth/logout'), true)

  // Signed out -> click Log in with Google -> drawer appears with OAuth link & callback form!
  tree = renderPage()
  assert.ok(findElement(tree, el => el.props.children === 'settings.account.quotaEmpty'))
  buttons = findAllElements(tree, el => el.type === 'button')
  const loginBtn = buttons.find(b => b.props.children === 'settings.account.login')
  assert.ok(loginBtn)
  if (typeof loginBtn.props.onClick === 'function') loginBtn.props.onClick()
  await drain()

  tree = renderPage()
  const drawer = findElement(tree, el => el.props.className === 'agy-acp-auth-drawer')
  assert.ok(drawer)
  const link = findElement(drawer, el => el.type === 'a')
  assert.equal(link?.props.href, 'https://accounts.google.com/o/oauth2/auth?x=1')

  // Submit localhost callback URL -> signs back in and closes drawer!
  const cbInput = findElement(drawer, el => el.type === 'input' && el.props.id === 'agy-acp-callback-url')
  const cbForm = findElement(drawer, el => el.type === 'form')
  assert.ok(cbInput && cbForm)
  if (typeof cbInput.props.onChange === 'function') cbInput.props.onChange({ currentTarget: { value: 'http://127.0.0.1:43210/callback?code=ok' } })
  tree = renderPage()
  const cbFormReady = findElement(tree, el => el.type === 'form')
  if (typeof cbFormReady?.props.onSubmit === 'function') cbFormReady.props.onSubmit({ preventDefault: () => {} })
  await drain()
  tree = renderPage()
  assert.equal(findElement(tree, el => el.props.className === 'agy-acp-auth-drawer'), undefined)
  assert.ok(findElement(tree, el => Array.isArray(el.props.children) && el.props.children.includes('settings.account.signedIn')))
})

test('blank session falls back to ModelDirectory default provider when modelSelection projection is empty', async t => {
  const { load, renderTree } = createStatefulHarness()
  const { list, services, sourceProjection, defaultModel } = createNavigation(false)
  defaultModel.set({ next: null as never, lastUsed: null as never } as never)
  const dirListeners = new Set<() => void>()
  let dirState = { status: 'idle', current: null as { provider: string; model: string } | null }
  let loadCalls = 0
  const dir = {
    store: {
      getSnapshot: () => dirState,
      subscribe(fn: () => void) {
        dirListeners.add(fn)
        return () => { dirListeners.delete(fn) }
      },
    },
    async load() {
      loadCalls += 1
      dirState = { status: 'ready', current: { provider: 'agy-acp', model: 'gemini' } }
      for (const listener of dirListeners) listener()
      return dirState
    },
    async select() { return { ok: true } },
  }
  const fixture = createFixture({
    ...services,
    modelDirectories: { directoryFor: () => dir },
  })
  t.after(fixture.stop)
  load(fixture.globals).apply(fixture.context)
  await drain()

  assert.equal(loadCalls, 1)
  assert.equal(fixture.rootAttributes.get('data-agy-engine'), 'agy-acp')

  const sidebarSlot = [...fixture.registrations].find(r => r.options.name === 'sidebar.session.action')
  const sidebarTree = renderTree(() => sidebarSlot?.render({
    wide: true,
    t: (k: string) => k,
    useSessions: (sel: (s: unknown) => unknown) => sel(list.getSnapshot()),
  }))
  const switchBtn = findElement(sidebarTree, el => el.type === 'button' && el.props.className === 'agy-acp-engine-switch')
  assert.equal(switchBtn?.props['data-engine'], 'AGY')

  const heroSlot = [...fixture.registrations].find(r => r.options.name === 'conversation.hero.options')
  const heroTree = renderTree(() => heroSlot?.render({
    sessionId: 'source',
    t: (k: string) => k,
    useSessions: (sel: (s: unknown) => unknown) => sel(list.getSnapshot()),
    useProjection: (key: string) => key === 'modelSelection' ? { next: null, lastUsed: null } : sourceProjection.getSnapshot(),
  }))
  const cordisBtn = findElement(heroTree, el => el.type === 'button' && el.props.className === 'agy-acp-hero-cordis')
  assert.ok(cordisBtn)
})

test('Settings hides Resets label for epoch or past quota reset dates while showing future dates', async t => {
  const { load, renderTree } = createStatefulHarness()
  const futureIso = new Date(Date.now() + 3 * 3600_000 + 20 * 60_000).toISOString()
  const epochStatus = {
    ...status,
    authStatus: {
      ...status.authStatus,
      quotaGroups: [{
        name: 'Gemini',
        buckets: [
          { id: 'full-epoch', name: 'Gemini Full', remainingFraction: 1, resetTime: '1970-01-01T00:00:00Z' },
          { id: 'future-bucket', name: 'Gemini Active', remainingFraction: 0.6, resetTime: futureIso },
        ],
      }],
    },
  }
  const fixture = createFixture({}, epochStatus)
  t.after(fixture.stop)
  load(fixture.globals).apply(fixture.context)
  await drain()

  const section = [...fixture.registrations].find(r => r.options.name === 'settings.section')
  const tree = renderTree(() => section?.render({
    close: () => {},
    t: (k: string, p?: Record<string, unknown>) => k === 'settings.account.quotaReset' ? `Resets ${String(p?.time)}` : k,
  }))
  const resets = findAllElements(tree, el => el.props.className === 'agy-acp-quota-reset')
  assert.equal(resets.length, 1)
  assert.match(String(resets[0].props.children), /^Resets 3h 2\dm$|^Resets 3h 19m$/)
})

test('staticVisualMode syncs data-agy-static, shadows the native whale frame, and moves Hero copy into the Theme sub-panel', async t => {
  const { load, renderTree } = createStatefulHarness()
  let liveThemes = createThemesStatus()
  const fixture = createFixture(
    { theme: { overrideTokens: () => () => {} } },
    status,
    async (path, init) => {
      if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => status }
      if (path === '/api/agy-acp-themes/status') return { ok: true, status: 200, json: async () => liveThemes }
      if (path === '/api/agy-acp/config' && init.method === 'POST') {
        const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>
        liveThemes = {
          ...liveThemes,
          ...(typeof body.staticVisualMode === 'boolean' ? { staticVisualMode: body.staticVisualMode } : {}),
          ...(typeof body.heroTitle === 'string' ? { heroTitle: body.heroTitle } : {}),
          ...(typeof body.heroBadge === 'string' ? { heroBadge: body.heroBadge } : {}),
        }
        return { ok: true, status: 200, json: async () => liveThemes }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    },
  )
  t.after(fixture.stop)
  load(fixture.globals).apply(fixture.context)
  await drain()

  assert.equal(fixture.rootAttributes.get('data-agy-static'), 'false')
  assert.ok(fixture.styleContents.some(css =>
    css.includes('z-index: auto;')
    && css.includes('background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1)) !important;')
    && css.includes('html[data-agy-static="true"]')
    && css.includes('agy-star-joy-spin'),
  ))

  const section = [...fixture.registrations].find(r => r.options.name === 'settings.section' && r.options.id === 'agy-acp')
  assert.ok(section)
  const renderPage = () => renderTree(() => section.render({ close: () => {}, t: (k: string) => k }))
  let tree = renderPage()
  const themeTab = findAllElements(tree, el => el.type === 'button' && el.props.id === 'agy-acp-tab-theme')[0]
  assert.ok(themeTab, 'the theme sub-tab is reachable from the single Antigravity page')
  if (typeof themeTab.props.onClick === 'function') themeTab.props.onClick()
  tree = renderPage()

  const staticSwitch = findAllElements(tree, el => el.type === 'input' && el.props.role === 'switch')
    .find(el => el.props['aria-label'] === 'settings.runtime.staticVisualMode')
  assert.ok(staticSwitch)
  if (typeof staticSwitch.props.onChange === 'function') staticSwitch.props.onChange({ currentTarget: { checked: true } })
  await drain()
  assert.equal(fixture.rootAttributes.get('data-agy-static'), 'true')
  assert.ok([...fixture.registrations].some(r => r.options.name === 'conversation.hero.frame' && r.options.id === 'pixel-whale'),
    'static mode shadows the native whale frame HOC')

  tree = renderPage()
  const offSwitch = findAllElements(tree, el => el.type === 'input' && el.props.role === 'switch')
    .find(el => el.props['aria-label'] === 'settings.runtime.staticVisualMode')
  if (typeof offSwitch?.props.onChange === 'function') offSwitch.props.onChange({ currentTarget: { checked: false } })
  await drain()
  assert.equal(fixture.rootAttributes.get('data-agy-static'), 'false')
  assert.equal([...fixture.registrations].some(r => r.options.name === 'conversation.hero.frame' && r.options.id === 'pixel-whale'), false,
    'turning static mode off disposes the shadow so the native frame restores')

  tree = renderPage()
  const titleInput = findElement(tree, el => el.type === 'input' && el.props.id === 'agy-acp-hero-title-input')
  const badgeInput = findElement(tree, el => el.type === 'input' && el.props.id === 'agy-acp-hero-badge-input')
  assert.ok(titleInput && badgeInput)
  assert.equal(findAllElements(tree, el => el.props.children === 'settings.runtime.heroCustomHint').length, 1)
  if (typeof titleInput.props.onChange === 'function') titleInput.props.onChange({ currentTarget: { value: 'Antigravity Studio' } })
  if (typeof badgeInput.props.onChange === 'function') badgeInput.props.onChange({ currentTarget: { value: 'Alpha' } })
  tree = renderPage()
  let saveButtons = findAllElements(tree, el => el.type === 'button' && el.props.children === 'settings.runtime.heroSave')
  assert.equal(saveButtons.length, 2)
  if (typeof saveButtons[0].props.onClick === 'function') saveButtons[0].props.onClick()
  await drain()
  tree = renderPage()
  saveButtons = findAllElements(tree, el => el.type === 'button' && el.props.children === 'settings.runtime.heroSave')
  if (typeof saveButtons[1].props.onClick === 'function') saveButtons[1].props.onClick()
  await drain()
  assert.equal(liveThemes.heroTitle, 'Antigravity Studio')
  assert.equal(liveThemes.heroBadge, 'Alpha')
})

test('a disabled ./themes entry hides the theme sub-tab and all theme decoration while Main stays', async t => {
  const { load, renderTree } = createStatefulHarness()
  const fixture = createFixture(
    { theme: { overrideTokens: () => { throw new Error('overrideTokens must not run while ./themes is disabled') } } },
    status,
    async path => path === '/api/agy-acp/status'
      ? { ok: true, status: 200, json: async () => status }
      : { ok: false, status: 404, json: async () => ({}) },
  )
  t.after(fixture.stop)
  load(fixture.globals).apply(fixture.context)
  await drain()

  assert.equal(fixture.rootAttributes.has('data-agy-theme'), false)
  assert.equal(fixture.rootAttributes.has('data-agy-scheme'), false)
  assert.equal(fixture.rootAttributes.get('data-agy-static'), 'false')

  const section = [...fixture.registrations].find(r => r.options.name === 'settings.section' && r.options.id === 'agy-acp')
  assert.ok(section)
  const tree = renderTree(() => section.render({ close: () => {}, t: (k: string) => k }))
  const mainTab = findAllElements(tree, el => el.type === 'button' && el.props.id === 'agy-acp-tab-main')[0]
  assert.ok(mainTab)
  assert.equal(mainTab.props['aria-selected'], true)
  assert.equal(findAllElements(tree, el => el.type === 'button' && el.props.id === 'agy-acp-tab-theme').length, 0)
  assert.ok(findElement(tree, el => el.props['data-agy-card'] === 'account'))
})
function createHeroDomMock(nativeTitle: string, nativeBadge: string) {
  const makeEl = (text: string) => {
    const classes = new Set<string>()
    return {
      textContent: text,
      dataset: {} as Record<string, string>,
      classList: {
        add: (c: string) => classes.add(c),
        remove: (c: string) => classes.delete(c),
        has: (c: string) => classes.has(c),
      },
      closest: () => null as unknown,
      parentElement: null as unknown,
      nextElementSibling: null as unknown,
      firstElementChild: null as unknown,
      lastElementChild: null as unknown,
    }
  }
  const titleSpan = makeEl(nativeTitle)
  const badgeSpan = makeEl(nativeBadge)
  const titleGroup = { ...makeEl(''), firstElementChild: titleSpan, lastElementChild: badgeSpan }
  const hitboxEl = { ...makeEl(''), nextElementSibling: titleGroup, parentElement: { querySelector: () => titleGroup } }
  const slotEl = { ...makeEl(''), parentElement: hitboxEl }
  const markEl = { ...makeEl(''), closest: () => slotEl, parentElement: slotEl }
  return { titleSpan, badgeSpan, markEl }
}

test('rapid sequential heroTitle and heroBadge saves queue without dropping while configSaving is active', async t => {
  const { load, renderTree, flushEffects } = createStatefulHarness()
  const { services, defaultModel } = createNavigation(false)
  let liveThemes = createThemesStatus()
  const postBodies: Array<Record<string, unknown>> = []
  let releaseFirstPost!: () => void
  let postIndex = 0
  const fixture = createFixture(
    { ...services, theme: { overrideTokens: () => () => {} } },
    status,
    async (path, init) => {
      if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => status }
      if (path === '/api/agy-acp-themes/status') return { ok: true, status: 200, json: async () => liveThemes }
      if (path === '/api/agy-acp/config' && init.method === 'POST') {
        const index = ++postIndex
        const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>
        postBodies.push(body)
        if (index === 1) {
          await new Promise<void>(resolve => { releaseFirstPost = resolve })
        }
        liveThemes = {
          ...liveThemes,
          ...(typeof body.heroTitle === 'string' ? { heroTitle: body.heroTitle } : {}),
          ...(typeof body.heroBadge === 'string' ? { heroBadge: body.heroBadge } : {}),
        }
        return { ok: true, status: 200, json: async () => liveThemes }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    },
  )
  t.after(fixture.stop)
  load(fixture.globals).apply(fixture.context)
  await drain()

  const section = [...fixture.registrations].find(r => r.options.name === 'settings.section' && r.options.id === 'agy-acp')
  const renderPage = () => renderTree(() => section?.render({ close: () => {}, t: (k: string) => k }))
  let tree = renderPage()
  const themeTab = findAllElements(tree, el => el.type === 'button' && el.props.id === 'agy-acp-tab-theme')[0]
  assert.ok(themeTab)
  if (typeof themeTab.props.onClick === 'function') themeTab.props.onClick()
  tree = renderPage()
  const titleInput = findElement(tree, el => el.type === 'input' && el.props.id === 'agy-acp-hero-title-input')
  const badgeInput = findElement(tree, el => el.type === 'input' && el.props.id === 'agy-acp-hero-badge-input')
  assert.ok(titleInput && badgeInput)
  if (typeof titleInput.props.onChange === 'function') titleInput.props.onChange({ currentTarget: { value: 'Antigravity Studio' } })
  if (typeof badgeInput.props.onChange === 'function') badgeInput.props.onChange({ currentTarget: { value: 'Alpha' } })
  tree = renderPage()

  // Trigger Title Enter save while POST #1 stays in flight.
  const activeTitleInput = findElement(tree, el => el.type === 'input' && el.props.id === 'agy-acp-hero-title-input')
  if (typeof activeTitleInput?.props.onKeyDown === 'function') activeTitleInput.props.onKeyDown({ key: 'Enter', keyCode: 13 })
  await drain()
  assert.equal(postBodies.length, 1)

  // Re-render while POST #1 is still saving; Badge Save button stays enabled and queuing via Enter succeeds!
  tree = renderPage()
  const saveButtonsWhileSaving = findAllElements(tree, el => el.type === 'button' && el.props.children === 'settings.runtime.heroSave')
  assert.equal(saveButtonsWhileSaving[1]?.props.disabled, false)
  const activeBadgeInput = findElement(tree, el => el.type === 'input' && el.props.id === 'agy-acp-hero-badge-input')
  if (typeof activeBadgeInput?.props.onKeyDown === 'function') activeBadgeInput.props.onKeyDown({ key: 'Enter', keyCode: 13 })
  await drain()

  // Release POST #1; queued POST #2 automatically runs immediately without dropping or flickering!
  releaseFirstPost()
  await drain()
  await drain()
  assert.equal(postBodies.length, 2)
  assert.equal(liveThemes.heroTitle, 'Antigravity Studio')
  assert.equal(liveThemes.heroBadge, 'Alpha')

  // Verify live Hero DOM sync renders both updated headline & badge from the theme-owned config.
  const { titleSpan, badgeSpan, markEl } = createHeroDomMock('DeepSeek', 'Preview')
  defaultModel.set({ next: { provider: 'agy-acp', model: 'gemini' } })
  const brandSlot = [...fixture.registrations].find(r => r.options.name === 'conversation.hero.brand.mark')
  const brandTree = renderTree(() => brandSlot?.render({ size: 34 }))
  const mark = findElement(brandTree, el => el.props.className === 'agy-acp-hero-mark')
  assert.ok(mark)
  ;(mark.props.ref as { current: unknown }).current = markEl
  flushEffects()
  await new Promise(resolve => setTimeout(resolve, 210))
  assert.equal(titleSpan.textContent, 'Antigravity Studio')
  assert.equal(badgeSpan.textContent, 'Alpha')
})

test('modelSelectorCss isolates AGY vs DSH models on [data-model-menu] without colliding on conversation.input.model', async t => {
  const { load } = createStatefulHarness()
  const fixture = createFixture()
  t.after(fixture.stop)
  load(fixture.globals).apply(fixture.context)
  await drain()

  const registeredNames = new Set([...fixture.registrations].map(r => r.options.name))
  assert.equal(registeredNames.has('conversation.input.model'), false)
  assert.equal(registeredNames.has('conversation.input.model.label'), false)
  assert.equal(registeredNames.has('conversation.input.model.options'), false)
  assert.equal(registeredNames.has('conversation.input.model.pane'), false)

  // The stock menu is hidden by three rules only: the other engine's radio items (:has) and the stock seat (plain rule).
  assert.ok(fixture.styleContents.some(css =>
    css.includes('html[data-agy-engine="agy-acp"] [data-model-menu] [role="menuitemradio"]:has([data-provider-id]:not([data-provider-id="agy-acp"]))')
    && css.includes('html[data-agy-engine="agy-acp"] [data-model-menu] [data-slot="conversation.input.model.options"]')
    && css.includes('html:not([data-agy-engine="agy-acp"]) [data-model-menu] [role="menuitemradio"]:has([data-provider-id="agy-acp"])'),
  ))
})

test('Hero star triggers 2s spin on click and useHeroCopySync cross-fades and restores copy', async t => {
  const { load, renderTree, flushEffects, runCleanups } = createStatefulHarness()
  const { services, defaultModel } = createNavigation(false)
  const customThemes = createThemesStatus({ heroTitle: 'Custom Gemini', heroBadge: 'Lab' })
  const fixture = createFixture({ ...services, theme: { overrideTokens: () => () => {} } }, status, async path => {
    if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => status }
    if (path === '/api/agy-acp-themes/status') return { ok: true, status: 200, json: async () => customThemes }
    return { ok: false, status: 404, json: async () => ({}) }
  })
  t.after(() => { runCleanups(); fixture.stop() })
  load(fixture.globals).apply(fixture.context)
  await drain()

  const { titleSpan, badgeSpan, markEl } = createHeroDomMock('探索未至之境', '预览版')

  defaultModel.set({ next: { provider: 'agy-acp', model: 'gemini' } })
  const brandSlot = [...fixture.registrations].find(r => r.options.name === 'conversation.hero.brand.mark')
  assert.ok(brandSlot)

  let tree = renderTree(() => brandSlot.render({ size: 34 }))
  let mark = findElement(tree, el => el.props.className === 'agy-acp-hero-mark')
  assert.ok(mark)
  assert.equal(mark.props.role, 'button')
  assert.equal(mark.props['data-spinning'], undefined)
  ;(mark.props.ref as { current: unknown }).current = markEl
  flushEffects()

  // Cross-fade into custom AGY title & badge.
  assert.equal(titleSpan.classList.has('agy-acp-hero-copy-fading'), true)
  assert.equal(badgeSpan.classList.has('agy-acp-hero-copy-fading'), true)
  await new Promise(resolve => setTimeout(resolve, 210))
  assert.equal(titleSpan.textContent, 'Custom Gemini')
  assert.equal(badgeSpan.textContent, 'Lab')
  assert.equal(titleSpan.classList.has('agy-acp-hero-copy-fading'), false)
  assert.equal(badgeSpan.classList.has('agy-acp-hero-copy-fading'), false)
  assert.equal(titleSpan.dataset.agyNativeText, '探索未至之境')
  assert.equal(badgeSpan.dataset.agyNativeText, '预览版')

  // Click star -> sets data-spinning="true".
  if (typeof mark.props.onClick === 'function') mark.props.onClick()
  tree = renderTree(() => brandSlot.render({ size: 34 }))
  mark = findElement(tree, el => el.props.className === 'agy-acp-hero-mark')
  assert.equal(mark?.props['data-spinning'], 'true')

  // Switch back to DSH (dependency change re-runs sync effect, NOT unmount restore) -> smoothly cross-fades back to cached native copy.
  defaultModel.set({ next: { provider: 'deepseek', model: 'dsh-default' } })
  tree = renderTree(() => brandSlot.render({ size: 34 }))
  const whaleWrap = findElement(tree, el => el.props.className === 'agy-acp-hero-whale-wrap')
  assert.ok(whaleWrap)
  ;(whaleWrap.props.ref as { current: unknown }).current = markEl
  flushEffects()
  assert.equal(titleSpan.classList.has('agy-acp-hero-copy-fading'), true)
  assert.equal(badgeSpan.classList.has('agy-acp-hero-copy-fading'), true)
  await new Promise(resolve => setTimeout(resolve, 210))
  assert.equal(titleSpan.textContent, '探索未至之境')
  assert.equal(badgeSpan.textContent, '预览版')
})

test('sidebar overflow sync hides overflow buttons with 0 hidden matching-engine sessions', async t => {
  const { load } = createStatefulHarness()
  const renderedRows = new Set<string>(['session:s-agy-1'])
  const wsListeners = new Set<() => void>()
  let wsList = {
    items: [
      { workspaceId: 'ws-dsh-only', sessionIds: ['s-dsh-1'] },
      { workspaceId: 'ws-agy-hidden', sessionIds: ['s-agy-1', 's-agy-2'] },
      { workspaceId: 'ws-agy-visible', sessionIds: ['s-agy-1'] },
    ],
    archivedSessionIds: [] as string[],
  }
  const sessById: Record<string, { id: string; blank: boolean; retainedBy: { mainView: number }; projectionValues?: object }> = {
    's-dsh-1': { id: 's-dsh-1', blank: false, retainedBy: { mainView: 0 } },
    's-agy-1': { id: 's-agy-1', blank: false, retainedBy: { mainView: 1 } },
    's-agy-2': { id: 's-agy-2', blank: false, retainedBy: { mainView: 0 },
      projectionValues: { agyAcpRuntime: { family: 'agy-acp', locked: true } } },
  }
  const sourceProj = { getSnapshot: () => ({ locked: true, family: 'agy-acp', cordisEnabled: false }), subscribe: () => () => {} }
  const modelProj = { getSnapshot: () => ({ next: { provider: 'agy-acp', model: 'gemini' } }), subscribe: () => () => {} }
  const services = {
    workspaces: {
      list: {
        getSnapshot: () => wsList,
        subscribe(fn: () => void) { wsListeners.add(fn); return () => { wsListeners.delete(fn) } },
      },
    },
    sessions: {
      list: { getSnapshot: () => ({ byId: sessById }), subscribe: () => () => {} },
      binding: (id: string) => ({ sessionId: id, session: { projections: { faceOf: (k: string) => k === 'modelSelection' ? modelProj : sourceProj } } }),
    },
  }
  const overflowStatus = { ...status, agySessionIds: ['s-agy-1'], filterSidebarByEngine: true }
  const fixture = createFixture(services, overflowStatus)
  ;(fixture.globals.document as unknown as Record<string, unknown>).querySelector = (selector: string) => {
    const match = selector.match(/^\[data-row-key="(.+)"\]$/)
    return match && renderedRows.has(match[1]) ? {} : null
  }
  t.after(fixture.stop)
  load(fixture.globals).apply(fixture.context)
  await drain()

  const overflowNode = fixture.styleNodes.get('@xiaoxia/dsh-agy-acp/sidebar-overflow.css')
  assert.ok(overflowNode)
  assert.ok(overflowNode.textContent.includes('[data-row-key="overflow:ws-dsh-only"]'))
  assert.ok(overflowNode.textContent.includes('[data-row-key="overflow:ws-agy-visible"]'))
  assert.equal(overflowNode.textContent.includes('[data-row-key="overflow:ws-agy-hidden"]'), false)

  // Once s-agy-2 is also rendered in DOM and workspace list notifies, ws-agy-hidden overflow button hides too.
  renderedRows.add('session:s-agy-2')
  wsList = { ...wsList, items: [...wsList.items] }
  for (const fn of wsListeners) fn()
  await drain()
  assert.ok(overflowNode.textContent.includes('[data-row-key="overflow:ws-agy-hidden"]'))

  fixture.stop()
  assert.equal(fixture.styleNodes.size, 0)
})
