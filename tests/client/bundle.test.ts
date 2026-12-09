import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate as drain } from 'node:timers/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createFixture, createNavigation, createThemesStatus, findAllElements, findElement, status } from './bundle-fixture.ts'

const code = await readFile(new URL('../../lib/client.js', import.meta.url), 'utf8')
const ALLOWED = new Set(['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis'])

/** Minimal `uiConversation` port: records the Definitions the client registers. */
function createUiConversationPort() {
  const definitions = new Set<unknown>()
  return {
    definitions,
    port: {
      events: {
        register(definition: unknown) {
          definitions.add(definition)
          return () => { definitions.delete(definition) }
        },
      },
    },
  }
}

function loadClient(globals: object = {}) {
  const declarations: { id: string; factory: (load: (id: string) => unknown) => unknown }[] = []
  const stateSlots: unknown[] = []
  let cursor = 0
  runInNewContext(code, {
    AbortController,
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    window: { __ModuleLoader__: { load: (declaration: (typeof declarations)[number]) => declarations.push(declaration) } },
    ...globals,
  }, { filename: 'lib/client.js', timeout: 1000 })
  assert.equal(declarations.length, 1)
  assert.equal(declarations[0].id, '@xiaoxia/dsh-agy-acp')
  const jsx = (type: unknown, props: unknown) => ({ type, props })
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
      useEffect: () => {},
    }
    if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: Symbol('Fragment') }
    return {}
  }) as { apply: (context: unknown) => void; inject: string[] }
  assert.equal(typeof client.apply, 'function')
  return { ...client, render: (fn: () => unknown) => { cursor = 0; return fn() } }
}

test('the built client factory loads without the DOM or any DSH runtime import', () => {
  assert.deepEqual(Array.from(loadClient().inject), ['slots', 'locale'])
})

test('a partial profile registers only the supported slots and releases all effects', async () => {
  const { definitions, port } = createUiConversationPort()
  const { context, globals, registrations, styles, styleNodes, stop, requests, dictionaries, rootAttributes } = createFixture({ uiConversation: port })
  loadClient(globals).apply(context)
  await drain()
  const names = [...new Set([...registrations].map(record => record.options.name))].sort()
  assert.deepEqual(names, [
    'conversation.chat.node',
    'conversation.hero.brand.mark',
    'conversation.hero.frame',
    'conversation.hero.options',
    'conversation.input.left',
    'conversation.input.overlay',
    'conversation.input.right',
    'conversation.session.panel.section',
    'conversation.session.panel.section.actions',
    'settings.section',
    'settings.section.icon',
    'sidebar.session.action',
    'sidebar.session.row.hover',
    'sidebar.session.row.leading',
    'sidebar.session.row.trailing',
    'tool.call.toolview',
  ])
  const tools = [...registrations].filter(record => record.options.name === 'tool.call.toolview')
  assert.deepEqual(tools.map(({ options }) => options.key), ['invoke_subagent'])
  const section = [...registrations].find(record => record.options.name === 'conversation.session.panel.section')
  assert.equal(section?.options.id, 'agy-subagents')
  assert.equal(section?.options.order, 210)
  assert.equal(typeof section?.options.label === 'function' ? section.options.label() : section?.options.label, 'panel.subagents.title')
  assert.equal(section?.options.locale, 'agy-acp')
  const sectionActions = [...registrations].find(record => record.options.name === 'conversation.session.panel.section.actions')
  assert.equal(sectionActions?.options.key, 'agy-subagents')
  const noticeNode = [...registrations].find(record => record.options.name === 'conversation.chat.node')
  assert.equal(noticeNode?.options.key, 'agy-notice')
  const noticeDefinition = [...definitions].find(definition => (definition as { kind?: unknown }).kind === 'agy-notice')
  assert.equal((noticeDefinition as { target?: unknown } | undefined)?.target, 'chat')
  assert.equal([...registrations].find(record => record.options.name === 'sidebar.session.action')?.options.order, -100)
  assert.equal([...registrations].find(record => record.options.name === 'conversation.hero.options')?.options.order, 20)
  const inputOverlay = [...registrations].find(record => record.options.name === 'conversation.input.overlay')
  assert.equal(inputOverlay?.options.id, '@xiaoxia/dsh-agy-acp/composer-state-marker')
  assert.equal(inputOverlay?.options.order, 50)
  assert.equal(inputOverlay?.render({}), null)
  const settingsTab = [...registrations].find(record => record.options.name === 'settings.section')
  assert.equal(settingsTab?.options.id, 'agy-acp')
  assert.equal(settingsTab?.options.order, 70)
  const settingsIcon = [...registrations].find(record => record.options.name === 'settings.section.icon')
  assert.equal(settingsIcon?.options.id, 'agy-acp')
  assert.deepEqual([...styles], ['@xiaoxia/dsh-agy-acp/client.css'])
  const clientStyleNode = styleNodes.get('@xiaoxia/dsh-agy-acp/client.css')
  assert.ok(clientStyleNode?.textContent.includes('[data-agy-composer-overlay-marker]'))
  assert.equal(rootAttributes.get('data-agy-engine'), 'dsh')
  assert.equal(rootAttributes.get('data-agy-hide-preset'), 'true')
  assert.equal(rootAttributes.get('data-agy-filter-sidebar'), 'false')
  assert.equal(rootAttributes.get('data-agy-static'), 'false')
  assert.equal(requests[0].path, '/api/agy-acp/status')
  stop()
  assert.equal(requests[0].signal.aborted, true)
  assert.equal(registrations.size + definitions.size + dictionaries.size + styles.size + styleNodes.size + rootAttributes.size, 0)
})

for (const { locked, main, expectedCalls, expectedSessionEngine } of [
  {
    locked: false,
    main: 'blank',
    expectedCalls: [],
    expectedSessionEngine: { sessionId: 'source', engine: 'agy-acp', provider: 'agy-acp', model: status.defaultAgySelection.model },
  },
  {
    locked: true,
    main: 'blank',
    expectedCalls: [['start', 'project'], ['connect', 'project']],
    expectedSessionEngine: { sessionId: 'blank', engine: 'agy-acp', provider: 'agy-acp', model: status.defaultAgySelection.model },
  },
  {
    locked: true,
    main: 'unrelated',
    expectedCalls: [['start', 'project'], ['connect', 'project']],
    expectedSessionEngine: null,
  },
]) {
  test(`engine switch handles ${locked ? `locked navigation to ${main}` : 'the current blank session'}`, async t => {
    const { calls, list, services } = createNavigation(locked, main)
    const fixture = createFixture(services, status, async (path, init) => {
      if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => status }
      if (path === '/api/agy-acp/session-engine' && init.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    })
    t.after(fixture.stop)
    loadClient(fixture.globals).apply(fixture.context)
    await drain()
    const action = [...fixture.registrations].find(record => record.options.name === 'sidebar.session.action')
    assert.ok(action)
    const tree = action.render({ wide: false, t: (key: string) => key, useSessions: (select: (s: unknown) => unknown) => select(list.getSnapshot()) })
    const button = findElement(tree, element => element.type === 'button')
    assert.equal(button?.props['aria-disabled'], false)
    const click = button?.props.onClick
    assert.equal(typeof click, 'function')
    if (typeof click === 'function') click()
    await drain()
    assert.deepEqual(structuredClone(calls), expectedCalls)
    const enginePost = fixture.requests.find(r => r.path === '/api/agy-acp/session-engine' && r.method === 'POST')
    if (expectedSessionEngine) {
      assert.ok(enginePost)
      assert.deepEqual(JSON.parse(enginePost.body ?? '{}'), expectedSessionEngine)
    } else {
      assert.equal(enginePost, undefined)
    }
  })
}

test('a manual native choice removes the hybrid override immediately and rolls back on POST failure', async () => {
  const layers = new Set<object>()
  const themes = createThemesStatus({ dshTheme: 'editorial-warm', activeTheme: 'editorial-warm' })
  const fixture = createFixture({ theme: { overrideTokens: (_: string, tokens: object) => {
    layers.add(tokens)
    return () => { layers.delete(tokens) }
  } } }, status, async path => {
    if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => status }
    if (path === '/api/agy-acp-themes/status') return { ok: true, status: 200, json: async () => themes }
    return { ok: false, status: 500, json: async () => ({}) }
  })
  const client = loadClient(fixture.globals)
  client.apply(fixture.context)
  await drain()
  const root = fixture.rootAttributes
  assert.equal(root.get('data-agy-theme'), 'editorial-warm')
  assert.equal(layers.size, 1)
  const settings = [...fixture.registrations].find(record => record.options.name === 'settings.section' && record.options.id === 'agy-acp')
  const renderTree = () => client.render(() => settings?.render({ close: () => {}, t: (key: string) => key }))
  const themeTab = findElement(renderTree(), element => element.type === 'button' && element.props.id === 'agy-acp-tab-theme')
  assert.ok(themeTab)
  if (typeof themeTab.props.onClick === 'function') themeTab.props.onClick()
  const picker = findElement(renderTree(), element => element.type === 'select' && element.props['aria-label'] === 'theme.dshSkin')
  const change = picker?.props.onChange
  assert.equal(typeof change, 'function')
  if (typeof change === 'function') change({ target: { value: 'dsh-native' } })
  assert.equal(root.has('data-agy-theme'), false)
  assert.equal(layers.size, 0)
  assert.equal(fixture.requests[3].path, '/api/agy-acp/config')
  assert.deepEqual(JSON.parse(fixture.requests[3].body ?? ''), { dshTheme: 'dsh-native' })
  await drain()
  assert.equal(root.get('data-agy-theme'), 'editorial-warm')
  assert.equal(layers.size, 1)
  fixture.stop()
  assert.equal(fixture.requests[3].signal.aborted, true)
  assert.equal(layers.size, 0)
  assert.equal(root.has('data-agy-theme'), false)
})

test('a blank switch refreshes the AGY catalog if startup discovery had not completed', async t => {
  const { calls, list, services } = createNavigation(false)
  const fixture = createFixture(services)
  t.after(fixture.stop)
  const originalFetch = fixture.globals.fetch
  fixture.globals.fetch = async (path, init) => {
    if (path === '/api/agy-acp/session-engine' && init.method === 'POST') {
      fixture.requests.push({ method: init.method, path, signal: init.signal, body: init.body })
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    const response = await originalFetch(path, init)
    return fixture.requests.length === 1 ? { ...response, json: async () => ({
      ...status, defaultAgySelection: null, availableAgyModels: [],
    }) } : response
  }
  loadClient(fixture.globals).apply(fixture.context)
  await drain()
  const action = [...fixture.registrations].find(record => record.options.name === 'sidebar.session.action')
  const tree = action?.render({ wide: false, t: (key: string) => key, useSessions: (select: (s: unknown) => unknown) => select(list.getSnapshot()) })
  const click = findElement(tree, element => element.type === 'button')?.props.onClick
  assert.equal(typeof click, 'function')
  if (typeof click === 'function') click()
  await drain()
  assert.deepEqual(structuredClone(calls), [])
  // pre-flight catalog refresh, the transition, then the authoritative snapshot replace
  assert.deepEqual(fixture.requests.map(request => request.path), [
    '/api/agy-acp/status', '/api/agy-acp-themes/status', '/api/agy-acp-provider/status', '/api/agy-acp/status', '/api/agy-acp/session-engine', '/api/agy-acp/status',
  ])
  assert.deepEqual(JSON.parse(fixture.requests[4].body ?? '{}'), {
    sessionId: 'source',
    engine: 'agy-acp',
    provider: 'agy-acp',
    model: status.defaultAgySelection.model,
  })
})

test('an overlapping main-view retain does not flash the native theme during navigation', async t => {
  const { list, services, sourceProjection } = createNavigation(true)
  sourceProjection.set({ locked: true, family: 'agy-acp', cordisEnabled: false })
  const themes = createThemesStatus({ agyTheme: 'gemini-optical', agyAutoTheme: 'gemini-optical' })
  const fixture = createFixture({ ...services, theme: { overrideTokens: () => () => {} } }, status, async path => path === '/api/agy-acp/status'
    ? { ok: true, status: 200, json: async () => status }
    : path === '/api/agy-acp-themes/status'
      ? { ok: true, status: 200, json: async () => themes }
      : { ok: false, status: 404, json: async () => ({}) })
  t.after(fixture.stop)
  loadClient(fixture.globals).apply(fixture.context)
  await drain()
  const { byId } = list.getSnapshot()
  const next = { ...byId.blank, retainedBy: { mainView: 1 } }
  assert.equal(fixture.rootAttributes.get('data-agy-theme'), 'gemini-optical')
  list.set({ byId: { ...byId, blank: next } })
  assert.equal(fixture.rootAttributes.get('data-agy-theme'), 'gemini-optical')
  list.set({ byId: { ...byId, blank: next, source: { ...byId.source, retainedBy: { mainView: 0 } } } })
  assert.equal(fixture.rootAttributes.has('data-agy-theme'), false)
})

test('a fork pushed through the session list keeps its engine while a different blank session is selected', async t => {
  const { list, services } = createNavigation(false)
  const fixture = createFixture(services, { ...status, agySessionIds: ['stale-dsh'] })
  t.after(fixture.stop)
  loadClient(fixture.globals).apply(fixture.context)
  await drain()
  const marker = [...fixture.registrations].find(record => record.options.name === 'sidebar.session.row.trailing')!
  const familyOf = (sessionId: string) => findElement(marker.render({ sessionId }),
    node => node.props['data-session-engine'] !== undefined)?.props['data-session-engine']
  const before = list.getSnapshot()
  assert.equal(before.byId.source.blank, true)
  assert.equal(before.byId.source.retainedBy.mainView, 1)
  const requests = fixture.requests.length
  const child = { id: 'fork', blank: false, retainedBy: { mainView: 0 },
    projectionValues: { agyAcpRuntime: { family: 'agy-acp', locked: true } } }
  const stale = { ...child, id: 'stale-dsh', projectionValues: { agyAcpRuntime: { family: 'dsh', locked: true } } }
  const added = { byId: { ...before.byId, fork: child, 'stale-dsh': stale } }
  list.set(added)
  assert.equal(familyOf('fork'), 'agy-acp')
  assert.equal(familyOf('stale-dsh'), 'dsh', 'explicit DSH wins over stale HTTP membership')
  const withRetainedProjection = { ...added, projectionsBySession: { fork: { values: { agyAcpRuntime: { family: 'dsh' } } } } }
  list.set(withRetainedProjection)
  assert.equal(familyOf('fork'), 'dsh', 'the retained projection wins over the copied summary')
  assert.equal(fixture.requests.length, requests, 'no status refresh was needed')
})

test('only invoke_subagent claims an own tool card; every other AGY tool stays native or generic', t => {
  const fixture = createFixture()
  t.after(fixture.stop)
  loadClient(fixture.globals).apply(fixture.context)
  const customToolViews = [...fixture.registrations].filter(({ options }) => options.name === 'tool.call.toolview')
  assert.deepEqual(customToolViews.map(({ options }) => options.key), ['invoke_subagent'])
})

test('one locked Ungrouped toggle click switches a fresh session in the first workspace without confirmation', async t => {
  const { calls, list, services, sourceProjection } = createNavigation(true, 'blank')
  services.workspaces.list.getSnapshot = () => ({ items: [
    { workspaceId: 'fallback', sessionIds: ['unrelated'] }, { workspaceId: 'other', sessionIds: [] },
  ] })
  const fixture = createFixture(services, status, async (path, init) => {
    if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => status }
    if (path === '/api/agy-acp/session-engine' && init.method === 'POST') {
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  })
  t.after(fixture.stop)
  loadClient(fixture.globals).apply(fixture.context)
  await drain()
  const action = [...fixture.registrations].find(record => record.options.name === 'sidebar.session.action')
  assert.ok(action)
  const Portal = ({ children }: { children: unknown }) => children
  const tree = action.render({
    wide: true,
    t: (key: string) => key,
    useDocumentPortal: () => Portal,
    useSessions: (select: (s: unknown) => unknown) => select(list.getSnapshot()),
  })
  const switchBtn = findElement(tree, element => element.type === 'button' && element.props.className === 'agy-acp-engine-switch')
  assert.ok(switchBtn)
  assert.equal(switchBtn.props['data-locked'], true)
  assert.equal(switchBtn.props.popoverTarget, undefined)
  assert.equal(calls.length, 0)
  assert.equal(typeof switchBtn.props.onClick, 'function')
  ;(switchBtn.props.onClick as () => void)()
  await drain()
  assert.deepEqual(structuredClone(calls), [['start', 'fallback'], ['connect', 'fallback']])
  assert.equal(sourceProjection.getSnapshot().locked, true)
  assert.equal(sourceProjection.getSnapshot().family, 'dsh')
  const enginePost = fixture.requests.find(r => r.path === '/api/agy-acp/session-engine' && r.method === 'POST')
  assert.ok(enginePost)
  assert.deepEqual(JSON.parse(enginePost.body ?? '{}'), {
    sessionId: 'blank',
    engine: 'agy-acp',
    provider: 'agy-acp',
    model: status.defaultAgySelection.model,
  })
})

test('switching from agy-acp to dsh posts one atomic session-engine change and HTTP 409 sets switchFailed', async t => {
  const { calls, list, services, sourceProjection, defaultModel } = createNavigation(false)
  sourceProjection.set({ locked: false, family: 'agy-acp', cordisEnabled: false })
  defaultModel.set({ next: { provider: 'agy-acp', model: 'gemini' } })
  let rejectEnginePost = false
  const fixture = createFixture(services, status, async (path, init) => {
    if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => status }
    if (path === '/api/agy-acp/session-engine' && init.method === 'POST') {
      if (rejectEnginePost) return { ok: false, status: 409, json: async () => ({ error: 'locked' }) }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  })
  t.after(fixture.stop)
  loadClient(fixture.globals).apply(fixture.context)
  await drain()

  const action = [...fixture.registrations].find(record => record.options.name === 'sidebar.session.action')!
  const renderAction = () => action.render({
    wide: false,
    t: (key: string) => key,
    useSessions: (select: (s: unknown) => unknown) => select(list.getSnapshot()),
  })

  // 1. HTTP 409 rolls the optimistic overlay back and exposes engine.switchFailed once
  rejectEnginePost = true
  let tree = renderAction()
  const clickFail = findElement(tree, el => el.type === 'button')?.props.onClick as (() => void) | undefined
  assert.ok(clickFail)
  clickFail()
  await drain()
  assert.equal(calls.length, 0)
  tree = renderAction()
  assert.ok(findAllElements(tree, el => el.props.role === 'status' && el.props.children === 'engine.switchFailed').length === 1)

  // 2. A successful switch is one host transition: provider + model + effort travel
  //    together and the client never runs a second directory.select for this leg.
  rejectEnginePost = false
  const clickOk = findElement(tree, el => el.type === 'button')?.props.onClick as (() => void) | undefined
  assert.ok(clickOk)
  clickOk()
  await drain()
  const enginePosts = fixture.requests.filter(r => r.path === '/api/agy-acp/session-engine' && r.method === 'POST')
  assert.equal(enginePosts.length, 2)
  assert.deepEqual(JSON.parse(enginePosts[1].body ?? '{}'), {
    sessionId: 'source',
    engine: 'dsh',
    provider: status.defaultDshSelection.provider,
    model: status.defaultDshSelection.model,
  })
  assert.deepEqual(structuredClone(calls), [])
  assert.equal(fixture.rootAttributes.get('data-agy-engine'), 'dsh')
})

test('conversation.input.right AgyModelPicker invokes EngineStore.selectAgyModel via /api/agy-acp/session-engine and rolls back on 409', async t => {
  const { list, services, sourceProjection } = createNavigation(false)
  sourceProjection.set({ locked: false, family: 'agy-acp', lockedProvider: 'agy-acp', lockedModel: 'gemini-a', strictSingleModelLock: false, cordisEnabled: false } as never)
  const pickerStatus = {
    ...status,
    availableAgyModels: [
      { id: 'gemini-a', name: 'Gemini A', contextWindow: 1_000_000, efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' },
      { id: 'claude-b', name: 'Claude B', contextWindow: 200_000, efforts: [{ id: 'medium', name: 'Medium' }], defaultEffort: 'medium' },
    ],
    defaultAgySelection: { provider: 'agy-acp', model: 'gemini-a', reasoningEffort: 'low' },
  }
  let rejectSelect = false
  const fixture = createFixture(services, pickerStatus, async (path, init) => {
    if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => pickerStatus }
    if (path === '/api/agy-acp/session-engine' && init.method === 'POST') {
      if (rejectSelect) return { ok: false, status: 409, json: async () => ({ error: 'locked' }) }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  })
  t.after(fixture.stop)
  // Custom stateful useState harness to inspect open two-level menu in built bundle
  let openState = false
  let paneState: string = 'root'
  const declarations: { id: string; factory: (load: (id: string) => unknown) => unknown }[] = []
  runInNewContext(code, {
    AbortController, setInterval, clearInterval, setTimeout, clearTimeout, queueMicrotask,
    window: { __ModuleLoader__: { load: (d: (typeof declarations)[number]) => declarations.push(d) } },
    ...fixture.globals,
  }, { filename: 'lib/client.js', timeout: 1000 })
  const jsx = (type: unknown, props: unknown) => ({ type, props })
  let stateCursor = 0
  const client = declarations[0].factory(id => {
    if (id === 'react') return {
      Component: class { props: unknown; state: unknown; constructor(p: unknown) { this.props = p } setState(s: unknown) { this.state = s } },
      useSyncExternalStore: (_: unknown, get: () => unknown) => get(),
      useState: <T,>(init: T) => {
        const idx = stateCursor++
        if (idx === 0) return [openState as unknown as T, (v: unknown) => { openState = Boolean(v) }] as const
        if (idx === 1) return [paneState as unknown as T, (v: unknown) => { paneState = String(v) }] as const
        return [init, () => {}] as const
      },
      useRef: <T,>(init: T) => ({ current: init }),
      useId: () => 'picker-id',
      useMemo: <T,>(fn: () => T) => fn(),
      useEffect: () => {},
    }
    if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: Symbol('Fragment') }
    return {}
  }) as { apply: (c: unknown) => void }
  client.apply(fixture.context)
  await drain()

  const expand = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(expand)
    if (typeof node !== 'object' || node === null || !('props' in node)) return node
    const el = node as { type: unknown; props: Record<string, unknown> }
    if (typeof el.type === 'function') return expand((el.type as (p: unknown) => unknown)(el.props))
    if (typeof el.type === 'symbol') return expand(el.props.children)
    return { ...el, props: { ...el.props, children: expand(el.props.children) } }
  }
  const textOf = (node: unknown): string => {
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    if (typeof node === 'object' && node !== null && 'props' in node) {
      return textOf((node as { props: { children?: unknown } }).props.children)
    }
    return ''
  }
  const rightSlot = [...fixture.registrations].find(r => r.options.name === 'conversation.input.right')!
  const renderPicker = () => {
    stateCursor = 0
    return expand(rightSlot.render({
      sessionId: 'source',
      t: (k: string) => k,
      useProjection: () => sourceProjection.getSnapshot(),
      useSessions: (sel: (s: unknown) => unknown) => sel(list.getSnapshot()),
    }))
  }

  let tree = renderPicker()
  const trigger = findElement(tree, el => el.type === 'button' && el.props.className === 'agy-acp-model-trigger')!
  assert.ok(trigger)
  ;(trigger.props.onClick as () => void)()
  tree = renderPicker()

  // Root pane opens first; drill into the model list pane
  const modelCell = findElement(tree, el => el.type === 'button' && el.props['data-pane-trigger'] === 'model')!
  assert.ok(modelCell)
  ;(modelCell.props.onClick as () => void)()
  tree = renderPicker()

  // Click claude-b option -> POSTs /api/agy-acp/session-engine and updates trigger text immediately
  const claudeBtn = findElement(tree, el => el.type === 'button' && el.props['data-model-id'] === 'claude-b')!
  assert.ok(claudeBtn)
  ;(claudeBtn.props.onClick as () => void)()
  // The queued mutation starts in a microtask, after the click handler has returned.
  await drain()
  tree = renderPicker()
  const triggerName = findElement(tree, el => el.props.className === 'agy-acp-model-trigger-name')
  assert.equal(textOf(triggerName), 'Claude B')
  const posts = fixture.requests.filter(r => r.path === '/api/agy-acp/session-engine' && r.method === 'POST')
  assert.equal(posts.length, 1)
  assert.deepEqual(JSON.parse(posts[0].body ?? '{}'), {
    sessionId: 'source',
    engine: 'agy-acp',
    provider: 'agy-acp',
    model: 'claude-b',
    reasoningEffort: 'medium',
  })

  // HTTP 409 rolls back optimistic selection to Claude B and keeps the error visible
  openState = true
  paneState = 'model'
  tree = renderPicker()
  rejectSelect = true
  const geminiBtn = findElement(tree, el => el.type === 'button' && el.props['data-model-id'] === 'gemini-a')!
  ;(geminiBtn.props.onClick as () => void)()
  await drain()
  tree = renderPicker()
  assert.equal(textOf(findElement(tree, el => el.props.className === 'agy-acp-model-trigger-name')), 'Claude B')
  assert.ok(findElement(tree, el => el.props.className === 'agy-acp-model-error' && el.props.children === 'engine.switchFailed'))
})
