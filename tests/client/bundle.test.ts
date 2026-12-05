import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate as drain } from 'node:timers/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createFixture, createNavigation, findElement, status } from './bundle-fixture.ts'

const code = await readFile(new URL('../../lib/client.js', import.meta.url), 'utf8')
const ALLOWED = new Set(['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis'])

function loadClient(globals: object = {}) {
  const declarations: { id: string; factory: (load: (id: string) => unknown) => unknown }[] = []
  runInNewContext(code, {
    AbortController,
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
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
      useState: <T,>(init: T) => [init, () => {}] as const,
      useRef: <T,>(init: T) => ({ current: init }),
      useId: () => 'test-id',
      useMemo: <T,>(fn: () => T) => fn(),
      useEffect: () => {},
    }
    if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: Symbol('Fragment') }
    return {}
  }) as { apply: (context: unknown) => void; inject: string[] }
  assert.equal(typeof client.apply, 'function')
  return client
}

test('the built client factory loads without the DOM or any DSH runtime import', () => {
  assert.deepEqual(Array.from(loadClient().inject), ['slots', 'locale'])
})

test('a partial profile registers only the supported slots and releases all effects', async () => {
  const { context, globals, registrations, styles, styleNodes, stop, requests, dictionaries, rootAttributes } = createFixture()
  loadClient(globals).apply(context)
  await drain()
  const names = [...new Set([...registrations].map(record => record.options.name))].sort()
  assert.deepEqual(names, [
    'conversation.hero.brand.mark',
    'conversation.hero.frame',
    'conversation.hero.options',
    'conversation.input.left',
    'conversation.input.overlay',
    'settings.general.group.display.item',
    'settings.section',
    'settings.section.icon',
    'sidebar.session.action',
    'sidebar.session.row.hover',
    'sidebar.session.row.leading',
    'sidebar.session.row.trailing',
    'tool.call.toolview',
  ])
  const tools = [...registrations].filter(record => record.options.name === 'tool.call.toolview')
  assert.deepEqual(tools.map(({ options }) => options.key), [
    'acp_read', 'acp_edit', 'acp_execute', 'acp_search', 'acp_fetch', 'acp_think', 'acp_other',
  ])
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
  assert.equal(rootAttributes.get('data-agy-filter-sidebar'), 'true')
  assert.equal(rootAttributes.get('data-agy-static'), 'false')
  assert.equal(requests[0].path, '/api/agy-acp/status')
  stop()
  assert.equal(requests[0].signal.aborted, true)
  assert.equal(registrations.size + dictionaries.size + styles.size + styleNodes.size + rootAttributes.size, 0)
})

for (const { locked, main, expected } of [
  { locked: false, main: 'blank', expected: [['select', 'source', status.defaultAgySelection]] },
  { locked: true, main: 'blank', expected: [['start', 'project'], ['connect', 'project'], ['select', 'blank', status.defaultAgySelection]] },
  { locked: true, main: 'unrelated', expected: [['start', 'project'], ['connect', 'project']] },
]) {
  test(`engine switch handles ${locked ? `locked navigation to ${main}` : 'the current blank session'}`, async t => {
    const { calls, list, services } = createNavigation(locked, main)
    const fixture = createFixture(services)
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
    assert.deepEqual(structuredClone(calls), expected)
  })
}

test('a manual native choice removes the hybrid override immediately and rolls back on POST failure', async () => {
  const layers = new Set<object>()
  const fixture = createFixture({ theme: { overrideTokens: (_: string, tokens: object) => {
    layers.add(tokens)
    return () => { layers.delete(tokens) }
  } } }, { ...status, themeConfig: { ...status.themeConfig, dshTheme: 'editorial-warm', activeTheme: 'editorial-warm' } })
  loadClient(fixture.globals).apply(fixture.context)
  await drain()
  const root = fixture.rootAttributes
  assert.equal(root.get('data-agy-theme'), 'editorial-warm')
  assert.equal(layers.size, 1)
  const settings = [...fixture.registrations].find(record => record.options.name === 'settings.general.group.display.item')
  const picker = findElement(settings?.render({ t: (key: string) => key }), element => element.type === 'select')
  const change = picker?.props.onChange
  assert.equal(typeof change, 'function')
  if (typeof change === 'function') change({ target: { value: 'dsh-native' } })
  assert.equal(root.has('data-agy-theme'), false)
  assert.equal(layers.size, 0)
  assert.equal(fixture.requests[1].path, '/api/agy-acp/config')
  assert.deepEqual(JSON.parse(fixture.requests[1].body ?? ''), { dshTheme: 'dsh-native' })
  await drain()
  assert.equal(root.get('data-agy-theme'), 'editorial-warm')
  assert.equal(layers.size, 1)
  fixture.stop()
  assert.equal(fixture.requests[1].signal.aborted, true)
  assert.equal(layers.size, 0)
  assert.equal(root.has('data-agy-theme'), false)
})

test('a blank switch refreshes the AGY catalog if startup discovery had not completed', async t => {
  const { calls, list, services } = createNavigation(false)
  const fixture = createFixture(services)
  t.after(fixture.stop)
  const originalFetch = fixture.globals.fetch
  fixture.globals.fetch = async (path, init) => {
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
  assert.deepEqual(structuredClone(calls), [['select', 'source', status.defaultAgySelection]])
  assert.deepEqual(fixture.requests.map(request => request.path), ['/api/agy-acp/status', '/api/agy-acp/status'])
})

test('an overlapping main-view retain does not flash the native theme during navigation', async t => {
  const { list, services, sourceProjection } = createNavigation(true)
  sourceProjection.set({ locked: true, family: 'agy-acp', cordisEnabled: false })
  const fixture = createFixture({ ...services, theme: { overrideTokens: () => () => {} } })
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

test('the edit tool card opens the ACP location and previews a late-file change', t => {
  const fixture = createFixture()
  t.after(fixture.stop)
  loadClient(fixture.globals).apply(fixture.context)
  const row = [...fixture.registrations].find(({ options }) => options.key === 'acp_edit')
  assert.ok(row)
  const prefix = 'unchanged\n'.repeat(200)
  const opened: Array<{ path: string; line: number | undefined }> = []
  const tree = row.render({
    phase: 'result', toolName: 'acp_edit', t: (key: string) => key,
    openFile: (path: string, options?: { line?: number }) => opened.push({ path, line: options?.line }),
    block: { args: { value: () => undefined }, content: [], meta: {
      title: 'Update documentation', status: 'completed', kind: 'edit',
      locations: [{ path: 'guide.md', line: 201 }],
      diff: { path: 'guide.md', oldText: `${prefix}before`, newText: `${prefix}after` },
    } },
  })
  const open = findElement(tree, element => element.type === 'button')?.props.onClick
  assert.equal(typeof open, 'function')
  if (typeof open === 'function') open()
  assert.deepEqual(opened, [{ path: 'guide.md', line: 201 }])
  assert.ok(findElement(tree, element => element.props.children === '- before'))
  assert.ok(findElement(tree, element => element.props.children === '+ after'))
})

test('locked toggle with useDocumentPortal exposes confirm dialog instead of navigating immediately', async t => {
  const { calls, list, services } = createNavigation(true, 'blank')
  const fixture = createFixture(services)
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
  assert.equal(switchBtn.props['data-locked'], 'true')
  const confirmBtn = findElement(tree, element => element.type === 'button' && element.props.className === 'agy-acp-lock-confirm')
  assert.ok(confirmBtn)
  assert.equal(calls.length, 0)
  if (typeof confirmBtn.props.onClick === 'function') confirmBtn.props.onClick()
  await drain()
  assert.deepEqual(structuredClone(calls), [['start', 'project'], ['connect', 'project'], ['select', 'blank', status.defaultAgySelection]])
})
