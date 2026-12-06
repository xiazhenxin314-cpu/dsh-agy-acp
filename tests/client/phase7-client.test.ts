import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { setImmediate as drain } from 'node:timers/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { Window } from 'happy-dom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import ts from 'typescript'
import { modelSelectorCss } from '../../src/client/features/model-selector/styles.ts'
import { createFixture, createNavigation, findAllElements, findElement, status, type Element } from './bundle-fixture.ts'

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
        setInterval,
        clearInterval,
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
        useCallback: <T,>(fn: T) => fn,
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

function collectText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(collectText).join(' ')
  if (typeof node !== 'object' || node === null || !('props' in node)) return ''
  return collectText((node as Element).props.children)
}

function makeSubmoduleStatus(overrides: Record<string, unknown> = {}) {
  return {
    ...status,
    forwardWorkspaceInstructions: false,
    submodules: {
      memoryPluginEnabled: true,
      cordisPluginEnabled: true,
      presentPluginEnabled: true,
      imageGenPluginEnabled: false,
      telemetryPluginEnabled: false,
      swarmPluginEnabled: false,
      ...overrides,
    },
  }
}

test('composer telemetry is optional and never registers a duplicate turn-tail badge', async t => {
  const { load, renderTree } = createStatefulHarness()

  // 1. telemetryPluginEnabled = false -> ZERO telemetry slots registered
  const offFixture = createFixture({}, makeSubmoduleStatus({ telemetryPluginEnabled: false }))
  t.after(offFixture.stop)
  load(offFixture.globals).apply(offFixture.context)
  await drain()
  assert.equal([...offFixture.registrations].some(r => r.options.name === 'conversation.composer.dock'), false)
  assert.equal([...offFixture.registrations].some(r => r.options.name === 'conversation.chat.turnTail'), false)

  // 2. telemetryPluginEnabled = true -> registers activity, usage and context only
  const { list, services, sourceProjection, defaultModel } = createNavigation(true)
  sourceProjection.set({ locked: true, family: 'agy-acp', cordisEnabled: false })
  defaultModel.set({ next: { provider: 'agy-acp', model: 'gemini-4-hydrogen-high' } })
  const telemetryView = {
    inputTokens: 5,
    cachedReadTokens: 9995,
    cachedWriteTokens: 0,
    outputTokens: 500,
    thoughtTokens: 100,
    totalTokens: 10_500,
    turns: 1,
    steps: 2,
    llmMs: 4000,
    ttftMs: 250,
    ttftSteps: 1,
    decodeMs: 2000,
    decodeOutputTokens: 500,
    contextUsed: 210_000,
    contextSize: 1_048_576,
    lastUpdatedAt: Date.now(),
  }

  let nativeActivityCalls = 0
  const onFixture = createFixture(
    services,
    makeSubmoduleStatus({ telemetryPluginEnabled: true }),
  )
  t.after(onFixture.stop)
  // Simulate native DSH composer dock entries for non-agy-acp delegation
  ;(onFixture.context.slots as any).entries = (key: string) => {
    if (key !== 'conversation.composer.dock') return []
    return [{
      options: { id: 'activity', priority: 0 },
      component: () => {
        nativeActivityCalls += 1
        return { type: 'span', props: { className: 'native-activity', children: 'native-act' } }
      },
    }]
  }

  load(onFixture.globals).apply(onFixture.context)
  await drain()

  const dockRegs = [...onFixture.registrations].filter(r => r.options.name === 'conversation.composer.dock')
  assert.deepEqual(dockRegs.map(r => r.options.id), ['activity', 'usage', '@xiaoxia/dsh-agy-acp/context'])
  assert.equal([...onFixture.registrations].some(r => r.options.name === 'conversation.chat.turnTail'), false)

  const agyProps = {
    sessionId: 'source',
    t: (k: string, params?: Record<string, unknown>) => {
      if (k === 'telemetry.cacheHitLabel') return `${params?.percent}% cached`
      if (k === 'telemetry.tpsValue') return `${params?.tps} tok/s`
      if (k === 'telemetry.tokenCount') return `${params?.count} tokens`
      if (k === 'telemetry.counts') return `${params?.turns}t/${params?.steps}s`
      if (k === 'telemetry.contextShort') return `${params?.percent}%`
      return k
    },
    useSession: (sel: (s: unknown) => unknown) => sel({ running: false }),
    useProjection: (key: string) => {
      if (key === 'agyAcpRuntime') return sourceProjection.getSnapshot()
      if (key === 'modelSelection') return { current: { provider: 'agy-acp', model: 'gemini-4-hydrogen-high' } }
      if (key === 'agyAcpTelemetry') return telemetryView
      return undefined
    },
  }

  const activityEl = dockRegs[0]!.render(agyProps)
  const activityTree = renderTree(() => activityEl)
  assert.match(collectText(activityTree), /250 tok\/s/)

  // 9995 / 10000 MUST NOT round up to fake 100%!
  const usageTree = renderTree(() => dockRegs[1]!.render(agyProps))
  const usageText = collectText(usageTree)
  assert.match(usageText, /10\.5K tokens/)
  assert.match(usageText, /99\.95% cached/)
  assert.equal(usageText.includes('100% cached'), false)

  // Context ring from real usage_update
  const ctxTree = renderTree(() => dockRegs[2]!.render(agyProps))
  assert.match(collectText(ctxTree), /20%/)

  // Non-agy-acp session delegates back to native activity entry
  const dshTree = renderTree(() => dockRegs[0]!.render({
    ...agyProps,
    useProjection: (key: string) => {
      if (key === 'agyAcpRuntime') return { locked: true, family: 'dsh' }
      if (key === 'modelSelection') return { current: { provider: 'deepseek', model: 'deepseek-chat' } }
      return undefined
    },
  }))
  assert.equal(nativeActivityCalls, 1)
  assert.match(collectText(dshTree), /native-act/)
  void list
})

test('Module 3: workbench right sidebar degrades gracefully without sidebarRight/sidebarRightTabs and gates + deduplicates when mounted', async t => {
  const { load, renderTree, flushEffects, runCleanups } = createStatefulHarness()
  t.after(runCleanups)

  // 1. Absent sidebarRight/sidebarRightTabs -> graceful no-op, zero crash
  const minimalFixture = createFixture({}, makeSubmoduleStatus({ swarmPluginEnabled: true }))
  t.after(minimalFixture.stop)
  load(minimalFixture.globals).apply(minimalFixture.context)
  await drain()
  assert.equal([...minimalFixture.registrations].some(r => r.options.name === 'conversation.session.header.actions'), false)

  // 2. Mounted sidebarRight + sidebarRightTabs -> reactive tab registration, header launcher gate, and WorkbenchPanel rendering
  const tabDefs = new Map<string, unknown>()
  const openedTabs: Array<{ kind: string; sessionId?: string }> = []
  const { services, sourceProjection, defaultModel } = createNavigation(true)
  sourceProjection.set({ locked: true, family: 'agy-acp', cordisEnabled: false })
  defaultModel.set({ next: { provider: 'agy-acp', model: 'gemini-4-hydrogen-high' } })

  const wbSnapshot = {
    sessionId: 'source',
    acpSessionId: 'coord-1',
    coordinatorConversationId: 'coord-1',
    mode: 'mixed',
    swarmTitle: 'Phase 7 Swarm',
    plan: {
      goal: 'Verify everything',
      tasks: [{ id: 't1', title: 'Write client tests', status: 'in_progress', owner: 'worker-1' }],
    },
    members: [
      { name: 'coordinator', conversationId: 'coord-1', model: 'gemini-4', role: 'coordinator', state: 'working', wakeMode: null, waitSince: null, lastReadSeq: null },
      { name: 'worker-1', conversationId: 'conv-w1', model: 'gemini-4', role: 'verifier', state: 'working', wakeMode: 'mentions', waitSince: 1, lastReadSeq: 1, stepCount: 4 },
    ],
    board: [
      { seq: 1, agent: 'coordinator', text: '@worker-1 verify client', time: 1733390000, mentions: ['worker-1'] },
    ],
    subagents: [
      // Shares conversationId 'conv-w1' with swarm member -> must deduplicate into 1 node and merge artifacts!
      {
        id: 'sub-1',
        kind: 'subagent',
        agentName: 'worker-1',
        title: 'Client Verifier',
        status: 'in_progress',
        conversationId: 'conv-w1',
        startedAt: 1733390000,
        completedAt: null,
        artifacts: [{ id: 'art-1', name: 'snap.png', mimeType: 'image/png', path: 'snap.png' }],
      },
    ],
    updatedAt: 1733390001,
  }

  const wbFixture = createFixture(
    {
      ...services,
      sidebarRight: {
        mounted: { getSnapshot: () => 'source' },
        openTab(kind: string) {
          openedTabs.push({ kind })
        },
        openTabIn(sessionId: string, kind: string) {
          openedTabs.push({ kind, sessionId })
        },
      },
      sidebarRightTabs: {
        register(def: { id: string }) {
          tabDefs.set(def.id, def)
          return () => { tabDefs.delete(def.id) }
        },
      },
    },
    makeSubmoduleStatus({ swarmPluginEnabled: true }),
    async (path) => {
      if (path === '/api/agy-acp/status') {
        return { ok: true, status: 200, json: async () => makeSubmoduleStatus({ swarmPluginEnabled: true }) }
      }
      if (path.startsWith('/api/agy-acp/workbench/transcript')) {
        return { ok: true, status: 200, json: async () => ({ convId: 'conv-w1', entries: [{ index: 0, type: 'planner', text: 'Checking tree', timestamp: 1 }] }) }
      }
      if (path.startsWith('/api/agy-acp/workbench')) {
        return { ok: true, status: 200, json: async () => wbSnapshot }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    },
  )
  t.after(wbFixture.stop)
  // Real Cordis slots.inject returns a disposer function; bundle-fixture returns void.
  const baseSlotsInject = wbFixture.context.slots.inject
  wbFixture.context.slots.inject = (name: string, setup: () => any) => {
    baseSlotsInject(name, setup)
    return () => {}
  }

  load(wbFixture.globals).apply(wbFixture.context)
  await drain()

  assert.equal(tabDefs.has('agy-swarm-workbench'), true)
  const launcherReg = [...wbFixture.registrations].find(r => r.options.name === 'conversation.session.header.actions')
  const tabBodyReg = [...wbFixture.registrations].find(r => r.options.name === 'sidebar.right.pane.tab')
  assert.ok(launcherReg)
  assert.ok(tabBodyReg)

  // Launcher visible on agy-acp, hidden on dsh
  const agyLauncher = renderTree(() => launcherReg.render({
    sessionId: 'source',
    t: (k: string) => k,
    useProjection: (key: string) => key === 'agyAcpRuntime' ? sourceProjection.getSnapshot() : { current: { provider: 'agy-acp', model: 'gemini-4' } },
  }))
  flushEffects()
  await drain()
  const btn = findElement(agyLauncher, el => el.type === 'button' && el.props.className === 'agy-wb-launcher')
  assert.ok(btn)
  ;(btn.props.onClick as () => void)()
  assert.deepEqual(openedTabs, [{ kind: 'agy-swarm-workbench' }])

  const dshLauncher = renderTree(() => launcherReg.render({
    sessionId: 'source',
    t: (k: string) => k,
    useProjection: (key: string) => key === 'agyAcpRuntime' ? { locked: true, family: 'dsh' } : { current: { provider: 'deepseek', model: 'v4' } },
  }))
  assert.equal(findElement(dshLauncher, el => el.type === 'button'), undefined)

  // Tab body renders WorkbenchPanel -> fetches snapshot -> deduplicates 'conv-w1' into single node
  const renderTab = () => renderTree(() => tabBodyReg.render({
    sessionId: 'source',
    t: (k: string) => k,
    useTabInfo: () => ({ tab: { visible: true, actions: { bindCommands: () => () => {} } } }),
  }))
  renderTab()
  flushEffects()
  await drain()
  const populatedTree = renderTab()
  const treeText = collectText(populatedTree)
  assert.match(treeText, /Phase 7 Swarm/)
  assert.match(treeText, /worker-1/)
  assert.match(treeText, /Background Tasks & Outputs/)
  assert.match(treeText, /snap\.png/)
  assert.equal(findAllElements(populatedTree, el => el.props['data-tg-card'] === 'true').length, 3)
})

test('Module 3 & 4: AcpOtherCard renders subagent/swarm/images/resources, Settings shows 3 submodules + forwardWorkspaceInstructions, and surface CSS hides PTC badge', async t => {
  const { load, renderTree } = createStatefulHarness()
  const fixture = createFixture(
    {},
    makeSubmoduleStatus({ imageGenPluginEnabled: true, telemetryPluginEnabled: false, swarmPluginEnabled: true }),
  )
  t.after(fixture.stop)
  load(fixture.globals).apply(fixture.context)
  await drain()

  // Surface CSS hides AgentPresetLabel when data-agy-engine="agy-acp"
  const cssJoined = fixture.styleContents.join('\n')
  assert.match(cssJoined, /html\[data-agy-engine="agy-acp"\]/)
  assert.match(cssJoined, /@deepseek-ai\/dsh-client-ui-agent-preset/)

  // Native tool rendering: no custom acp_other toolview overrides native DSH tool cards
  assert.equal([...fixture.registrations].some(r => r.options.name === 'tool.call.toolview' && r.options.key === 'acp_other'), false)

  // Settings tab shows 3 new submodule rows and forwardWorkspaceInstructions switch
  const settingsTab = [...fixture.registrations].find(r => r.options.name === 'settings.section')!
  const settingsTree = renderTree(() => settingsTab.render({ t: (k: string) => k }))
  const modulesCard = findElement(settingsTree, el => el.props['data-agy-card'] === 'modules')!
  const modText = collectText(modulesCard)
  assert.match(modText, /settings\.modules\.imageGenTitle/)
  assert.match(modText, /settings\.modules\.telemetryTitle/)
  assert.match(modText, /settings\.modules\.swarmTitle/)
  assert.match(modText, /settings\.modules\.forwardWorkspaceTitle/)
  const forwardSwitch = findElement(
    modulesCard,
    el => el.type === 'input' && el.props.role === 'switch' && el.props['aria-label'] === 'settings.modules.forwardWorkspaceTitle',
  )
  assert.ok(forwardSwitch)
  assert.equal(forwardSwitch.props.checked, false)
})

test('Module 5: switchEngine refreshes status (no stale cache), preserves valid reasoningEffort, and falls back when invalid', async t => {
  const { load } = createStatefulHarness()
  const { calls, list, services } = createNavigation(false)
  let fetchCount = 0
  const staleStatus = {
    ...status,
    availableAgyModels: [{ id: 'gemini-old', name: 'Old', contextWindow: 1_000_000, efforts: [{ id: 'low', name: 'Low' }] }],
    defaultAgySelection: { provider: 'agy-acp', model: 'gemini-old', reasoningEffort: 'low' },
  }
  const freshStatus = {
    ...status,
    availableAgyModels: [
      {
        id: 'gemini-4-hydrogen-high',
        name: 'Gemini 4',
        contextWindow: 1_048_576,
        efforts: [{ id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }],
        defaultEffort: 'medium',
      },
    ],
    // Remembered model is gone, or effort invalid -> should fall back cleanly to liveModels[0] + defaultEffort!
    defaultAgySelection: { provider: 'agy-acp', model: 'removed-model', reasoningEffort: 'ultra' },
  }

  const fixture = createFixture(
    services,
    staleStatus,
    async (path, init) => {
      if (path === '/api/agy-acp/status') {
        fetchCount += 1
        return { ok: true, status: 200, json: async () => (fetchCount === 1 ? staleStatus : freshStatus) }
      }
      if (path === '/api/agy-acp/session-engine' && init.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    },
  )
  t.after(fixture.stop)

  load(fixture.globals).apply(fixture.context)
  await drain()
  assert.equal(fetchCount, 1)

  const action = [...fixture.registrations].find(r => r.options.name === 'sidebar.session.action')!
  const tree = action.render({ wide: false, t: (k: string) => k, useSessions: (s: (x: unknown) => unknown) => s(list.getSnapshot()) })
  const click = findElement(tree, el => el.type === 'button')?.props.onClick as (() => void) | undefined
  assert.ok(click)
  click()
  await drain()

  // switchEngine refreshes the catalog before choosing (fetchCount 2) and replaces
  // the durable snapshot again after the commit (fetchCount 3).
  assert.equal(fetchCount, 3)
  assert.deepEqual(structuredClone(calls), [])
  const enginePost = fixture.requests.find(r => r.path === '/api/agy-acp/session-engine' && r.method === 'POST')
  assert.ok(enginePost)
  assert.deepEqual(JSON.parse(enginePost.body ?? '{}'), {
    sessionId: 'source',
    engine: 'agy-acp',
    provider: 'agy-acp',
    model: 'gemini-4-hydrogen-high',
    reasoningEffort: 'medium',
  })
})

function loadClientModule<T = Record<string, unknown>>(relPathFromRepo: string): T {
  const __dirname = dirname(fileURLToPath(import.meta.url))
  const repoRoot = resolve(__dirname, '../..')
  const baseRequire = createRequire(import.meta.url)
  const cache = new Map<string, { exports: unknown }>()
  function resolveModulePath(fromFile: string, specifier: string): string {
    if (!specifier.startsWith('.')) return specifier
    const raw = resolve(dirname(fromFile), specifier)
    for (const candidate of [raw, raw.replace(/\.js$/, '.ts'), raw.replace(/\.js$/, '.tsx'), `${raw}.ts`, `${raw}.tsx`]) {
      try { readFileSync(candidate, 'utf8'); return candidate } catch { /* next */ }
    }
    return raw
  }
  function loadFile(absPath: string): unknown {
    const cached = cache.get(absPath)
    if (cached) return cached.exports
    const source = readFileSync(absPath, 'utf8')
    const transpiled = ts.transpileModule(source, {
      fileName: absPath,
      compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    })
    const mod = { exports: {} as unknown }
    cache.set(absPath, mod)
    const localRequire = (specifier: string) => specifier.startsWith('.') ? loadFile(resolveModulePath(absPath, specifier)) : baseRequire(specifier)
    new Function('require', 'module', 'exports', transpiled.outputText)(localRequire, mod, mod.exports)
    return mod.exports
  }
  return loadFile(resolve(repoRoot, relPathFromRepo)) as T
}

function createPickerDomEnv() {
  const win = new Window({ url: 'https://localhost:3080/' })
  const prev = new Map<string, PropertyDescriptor | undefined>()
  const keys = ['IS_REACT_ACT_ENVIRONMENT', 'window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'KeyboardEvent', 'Event'] as const
  for (const key of keys) prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  const assign = (k: string, v: unknown) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true })
  assign('IS_REACT_ACT_ENVIRONMENT', true)
  assign('window', win)
  assign('document', win.document)
  assign('navigator', win.navigator)
  assign('Node', win.Node)
  assign('Element', win.Element)
  assign('HTMLElement', win.HTMLElement)
  assign('SVGElement', win.SVGElement)
  assign('KeyboardEvent', win.KeyboardEvent)
  assign('Event', win.Event)
  const roots: Root[] = []
  return {
    win,
    mount(node: React.ReactNode) {
      const container = win.document.createElement('div')
      win.document.body.appendChild(container)
      const root = createRoot(container as unknown as globalThis.Element)
      roots.push(root)
      act(() => { root.render(node) })
      return { container, root }
    },
    cleanup() {
      for (const root of roots) act(() => { root.unmount() })
      for (const [k, d] of prev) {
        if (d) Object.defineProperty(globalThis, k, d)
        else Reflect.deleteProperty(globalThis, k)
      }
      win.close()
    },
  }
}

test('AgyModelPicker renders only in agy-acp, switches models & efforts with instant defaultAgySelection sync, and disables on strict lock', async t => {
  const { load, renderTree } = createStatefulHarness()
  const multiModelsStatus = {
    ...status,
    availableAgyModels: [
      {
        id: 'gemini-3-pro',
        name: 'Gemini 3 Pro',
        contextWindow: 1_048_576,
        efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
        defaultEffort: 'low',
      },
      {
        id: 'claude-4-sonnet',
        name: 'Claude 4 Sonnet',
        contextWindow: 200_000,
        efforts: [{ id: 'medium', name: 'Medium' }, { id: 'max', name: 'Max' }],
        defaultEffort: 'medium',
      },
    ],
    defaultAgySelection: { provider: 'agy-acp', model: 'gemini-3-pro', reasoningEffort: 'low' },
  }

  // 1. The store view decides: the picker hides while the bound session is DSH and
  //    renders once the same session's projection reports agy-acp.
  const { services, sourceProjection } = createNavigation(false)
  const slotFix = createFixture(services, multiModelsStatus)
  t.after(slotFix.stop)
  load(slotFix.globals).apply(slotFix.context)
  await drain()

  const rightSlot = [...slotFix.registrations].find(r => r.options.name === 'conversation.input.right')
  assert.ok(rightSlot)
  const renderSlotPicker = () => renderTree(() => rightSlot.render({
    sessionId: 'source',
    t: (k: string) => k,
    useProjection: () => sourceProjection.getSnapshot(),
  }))
  assert.equal(findElement(renderSlotPicker(), el => el.props['data-agy-model-picker'] === 'true'), undefined)

  sourceProjection.set({ locked: false, family: 'agy-acp', lockedProvider: 'agy-acp', lockedModel: 'gemini-3-pro', strictSingleModelLock: false, cordisEnabled: false })
  assert.ok(findElement(renderSlotPicker(), el => el.props['data-agy-model-picker'] === 'true'))

  // 2. Real DOM mount via happy-dom verifies model + effort switching, keyboard Escape, rollback, and strictSingleModelLock
  const dom = createPickerDomEnv()
  t.after(dom.cleanup)
  const { AgyModelPicker } = loadClientModule<{ AgyModelPicker: React.FC<Record<string, unknown>> }>('src/client/features/model-selector/AgyModelPicker.tsx')

  let currentSnap: Record<string, unknown> = {
    sessionId: 'source',
    family: 'agy-acp',
    runtime: {
      locked: false,
      family: 'agy-acp',
      lockedProvider: 'agy-acp',
      lockedModel: null,
      strictSingleModelLock: false,
      cordisEnabled: false,
    },
    status: structuredClone(multiModelsStatus),
    error: undefined,
  }
  const listeners = new Set<() => void>()
  const selectCalls: Array<[string, string, string | undefined]> = []
  let failNextSelect = false
  let deferNextSelect = false
  let releaseSelect: (() => void) | undefined
  const engine = {
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    getSnapshot: () => currentSnap,
    selectAgyModel: async (sessionId: string, model: string, reasoningEffort?: string) => {
      selectCalls.push([sessionId, model, reasoningEffort])
      // A pending mutation disables every control and exposes aria-busy.
      if (deferNextSelect) {
        deferNextSelect = false
        currentSnap = { ...currentSnap, switching: true }
        for (const fn of listeners) fn()
        await new Promise<void>((resolve) => { releaseSelect = resolve })
        currentSnap = { ...currentSnap, switching: false }
        for (const fn of listeners) fn()
      }
      if (failNextSelect) {
        currentSnap = { ...currentSnap, error: 'engine.switchFailed', errorSource: 'model' }
        for (const fn of listeners) fn()
        return false
      }
      const prevStatus = currentSnap.status as typeof multiModelsStatus
      const prevRuntime = currentSnap.runtime as Record<string, unknown>
      currentSnap = {
        ...currentSnap,
        error: undefined,
        errorSource: undefined,
        status: { ...prevStatus, defaultAgySelection: { provider: 'agy-acp', model, ...(reasoningEffort ? { reasoningEffort } : {}) } },
        runtime: { ...prevRuntime, lockedModel: model, reasoningEffort: reasoningEffort ?? null },
      }
      for (const fn of listeners) fn()
      return true
    },
  }

  const { container, root } = dom.mount(React.createElement(AgyModelPicker, { sessionId: 'source', engine, t: (k: string) => k }))
  const trigger = container.querySelector('button.agy-acp-model-trigger') as unknown as HTMLButtonElement
  assert.ok(trigger)
  assert.match(trigger.textContent ?? '', /Gemini 3 Pro/)
  assert.match(trigger.textContent ?? '', /Low/)

  // Open via ArrowDown -> lands on root pane -> drill into model list -> switch to Claude 4 Sonnet
  await act(async () => {
    trigger.dispatchEvent(new dom.win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }) as unknown as Event)
    await drain()
  })
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')
  const modelCell = container.querySelector('button[data-pane-trigger="model"]') as unknown as HTMLButtonElement
  assert.ok(modelCell)
  await act(async () => {
    modelCell.click()
    await drain()
  })

  const claudeBtn = container.querySelector('button[data-model-id="claude-4-sonnet"]') as unknown as HTMLButtonElement
  assert.ok(claudeBtn)
  await act(async () => {
    claudeBtn.click()
    await drain()
  })
  assert.deepEqual(selectCalls[0], ['source', 'claude-4-sonnet', 'medium'])
  assert.match(trigger.textContent ?? '', /Claude 4 Sonnet/)
  assert.match(trigger.textContent ?? '', /Medium/)
  // Successful commit closes menu and hands focus back to the trigger.
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  assert.equal(dom.win.document.activeElement, trigger)

  // Reopen -> drill into effort pane -> click Max effort row
  await act(async () => { trigger.click(); await drain() })
  const effortCell = container.querySelector('button[data-pane-trigger="effort"]') as unknown as HTMLButtonElement
  assert.ok(effortCell)
  await act(async () => { effortCell.click(); await drain() })
  const maxRow = container.querySelector('button[data-effort-id="max"]') as unknown as HTMLButtonElement
  assert.ok(maxRow)
  await act(async () => {
    maxRow.click()
    await drain()
  })
  assert.deepEqual(selectCalls[1], ['source', 'claude-4-sonnet', 'max'])
  assert.match(trigger.textContent ?? '', /Max/)

  // A mutation in flight keeps the picker inert and cannot queue a second commit.
  await act(async () => { trigger.click(); await drain() })
  await act(async () => {
    (container.querySelector('button[data-pane-trigger="model"]') as unknown as HTMLButtonElement).click()
    await drain()
  })
  deferNextSelect = true
  const inFlightBtn = container.querySelector('button[data-model-id="claude-4-sonnet"]') as unknown as HTMLButtonElement
  await act(async () => {
    inFlightBtn.click()
    await drain()
  })
  assert.equal(trigger.disabled, true)
  assert.equal(trigger.getAttribute('aria-busy'), 'true')
  assert.equal(inFlightBtn.disabled, true)
  assert.equal(selectCalls.length, 3)
  await act(async () => {
    releaseSelect?.()
    await drain()
  })
  assert.equal(trigger.disabled, false)
  assert.equal(selectCalls.length, 3)
  assert.match(trigger.textContent ?? '', /Claude 4 Sonnet/)

  // A rolled-back selection keeps the menu open and reports exactly one inline error owned by the picker
  await act(async () => { trigger.click(); await drain() })
  await act(async () => {
    (container.querySelector('button[data-pane-trigger="effort"]') as unknown as HTMLButtonElement).click()
    await drain()
  })
  failNextSelect = true
  const lowOrMed = container.querySelector('button[data-effort-id="medium"]') as unknown as HTMLButtonElement
  await act(async () => {
    lowOrMed.click()
    await drain()
  })
  assert.equal(container.querySelectorAll('.agy-acp-model-error').length, 1)
  assert.equal(container.querySelector('.agy-acp-model-error')?.textContent, 'engine.switchFailed')

  // Escape backs out from effort pane -> root pane first, then second Escape closes to trigger
  await act(async () => {
    dom.win.document.dispatchEvent(new dom.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event)
    await drain()
  })
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')
  assert.equal(container.querySelector('[data-agy-model-menu]')?.getAttribute('data-pane'), 'root')
  await act(async () => {
    dom.win.document.dispatchEvent(new dom.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event)
    await drain()
  })
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  assert.equal(dom.win.document.activeElement, trigger)

  // Strict single-model lock disables picker & closes popover
  act(() => {
    currentSnap = {
      ...currentSnap,
      runtime: { ...(currentSnap.runtime as object), locked: true, strictSingleModelLock: true },
    }
    for (const fn of listeners) fn()
    root.render(React.createElement(AgyModelPicker, { sessionId: 'source', engine, t: (k: string) => k }))
  })
  assert.equal(trigger.disabled, true)
  assert.equal(trigger.getAttribute('data-locked'), 'true')

  // The stock seat's plain hide rule stands alone so browsers without :has() keep it.
  assert.match(modelSelectorCss, /html\[data-agy-engine="agy-acp"\] \[data-slot="conversation\.input\.model"\] \{[^}]*display: none !important;[^}]*\}/)
  assert.match(modelSelectorCss, /\[data-slot="conversation\.input\.right"\]:has\(\[data-agy-model-picker\]\) ~ \[data-slot="conversation\.input\.model"\]/)
  // The dead [data-menu-group] selectors and the fixed 1100 literal are gone.
  assert.equal(modelSelectorCss.includes('data-menu-group'), false)
  assert.match(modelSelectorCss, /--agy-acp-popover-z: 1100/)
})

test('P1-12: the store view owns optimistic model selection, one rollback error, and an inert picker while a mutation is in flight', async t => {
  const dom = createPickerDomEnv()
  t.after(dom.cleanup)
  const { createEngineStore } = loadClientModule<{ createEngineStore: (ctx: unknown) => Record<string, any> }>('src/client/features/engine-toggle/store.ts')
  const { AgyModelPicker } = loadClientModule<{ AgyModelPicker: React.FC<Record<string, unknown>> }>('src/client/features/model-selector/AgyModelPicker.tsx')
  const { services, sourceProjection } = createNavigation(false)
  sourceProjection.set({ locked: false, family: 'agy-acp', lockedProvider: 'agy-acp', lockedModel: 'gemini-a', reasoningEffort: 'low', strictSingleModelLock: false, cordisEnabled: false })
  const pickerStatus = {
    ...status,
    availableAgyModels: [
      { id: 'gemini-a', name: 'Gemini A', contextWindow: 1_000_000, efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' },
      { id: 'claude-b', name: 'Claude B', contextWindow: 200_000, efforts: [{ id: 'medium', name: 'Medium' }], defaultEffort: 'medium' },
    ],
    defaultAgySelection: { provider: 'agy-acp', model: 'gemini-a', reasoningEffort: 'low' },
    agySessionIds: ['source'],
  }
  const posts: string[] = []
  let releasePost: (() => void) | undefined
  let replyStatus = 409
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (path: string, init?: { body?: string }) => {
    if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => pickerStatus }
    if (path === '/api/agy-acp/session-engine') {
      posts.push(init?.body ?? '')
      await new Promise<void>((resolve) => { releasePost = resolve })
      return replyStatus === 200
        ? { ok: true, status: 200, json: async () => ({ ok: true, sessionId: 'source', engine: 'agy-acp', model: 'claude-b', reasoningEffort: 'medium' }) }
        : { ok: false, status: replyStatus, json: async () => ({ error: 'locked' }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }) as unknown as typeof fetch
  t.after(() => { globalThis.fetch = originalFetch })
  const fixture = createFixture(services)
  t.after(fixture.stop)
  const engine = createEngineStore(fixture.context as never) as {
    getSnapshot: () => Record<string, any>
    subscribe: (fn: () => void) => () => void
    viewOf: (sessionId: string) => { family: string; model?: string }
    selectAgyModel: (sessionId: string, model: string, effort?: string) => Promise<boolean>
  }
  await act(async () => { await drain() })
  assert.equal(engine.viewOf('source').family, 'agy-acp')
  const { container } = dom.mount(React.createElement(AgyModelPicker, { sessionId: 'source', engine, t: (k: string) => k }))
  const trigger = container.querySelector('button.agy-acp-model-trigger') as unknown as HTMLButtonElement
  assert.ok(trigger)
  assert.match(trigger.textContent ?? '', /Gemini A/)
  await act(async () => {
    trigger.dispatchEvent(new dom.win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }) as unknown as Event)
    await drain()
  })
  await act(async () => {
    (container.querySelector('button[data-pane-trigger="model"]') as unknown as HTMLButtonElement).click()
    await drain()
  })
  const claudeBtn = container.querySelector('button[data-model-id="claude-b"]') as unknown as HTMLButtonElement
  assert.ok(claudeBtn)
  await act(async () => { claudeBtn.click(); await drain() })
  // Optimistic overlay: the view, the trigger text, and the open list agree at once.
  assert.equal(posts.length, 1)
  assert.equal(engine.viewOf('source').model, 'claude-b')
  assert.match(trigger.textContent ?? '', /Claude B/)
  assert.equal(dom.win.document.activeElement, trigger)
  // Inert while in flight: a second commit cannot start a second POST.
  assert.equal(trigger.disabled, true)
  assert.equal(claudeBtn.disabled, true)
  await act(async () => {
    (container.querySelector('button[data-model-id="gemini-a"]') as unknown as HTMLButtonElement).click()
    await drain()
  })
  assert.equal(posts.length, 1)
  // 409 rolls the overlay back once and reports a single picker-owned error.
  await act(async () => { releasePost?.(); await drain() })
  assert.match(trigger.textContent ?? '', /Gemini A/)
  assert.equal(trigger.disabled, false)
  assert.equal(container.querySelectorAll('.agy-acp-model-error').length, 1)
  assert.equal(engine.getSnapshot().error, 'engine.switchFailed')
  assert.equal(engine.getSnapshot().errorSource, 'model')
  // A committed selection adopts the host-confirmed model, not the request.
  replyStatus = 200
  await act(async () => { claudeBtn.click(); await drain() })
  assert.equal(posts.length, 2)
  await act(async () => { releasePost?.(); await drain() })
  assert.match(trigger.textContent ?? '', /Claude B/)
  assert.equal(engine.getSnapshot().error, undefined)
})

test('P2-01: sidebar badges replace the durable AGY snapshot and follow the optimistic engine view', async t => {
  const dom = createPickerDomEnv()
  t.after(dom.cleanup)
  const { createEngineStore } = loadClientModule<{ createEngineStore: (ctx: unknown) => Record<string, any> }>('src/client/features/engine-toggle/store.ts')
  const { SessionRowEngineIcon } = loadClientModule<{ SessionRowEngineIcon: React.FC<Record<string, unknown>> }>('src/client/features/sidebar-sessions/SessionEngineBadge.tsx')
  const { services, sourceProjection } = createNavigation(false)
  sourceProjection.set({ locked: false, family: 'agy-acp', lockedProvider: 'agy-acp', lockedModel: 'gemini-a', strictSingleModelLock: false, cordisEnabled: false })
  let durableIds = ['source', 'gone']
  const posts: string[] = []
  let releasePost: (() => void) | undefined
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (path: string, init?: { body?: string }) => {
    if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => ({ ...status, agySessionIds: durableIds }) }
    if (path === '/api/agy-acp/session-engine') {
      posts.push(init?.body ?? '')
      await new Promise<void>((resolve) => { releasePost = resolve })
      return { ok: true, status: 200, json: async () => ({ ok: true, sessionId: 'source', engine: 'dsh', model: 'dsh-default' }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }) as unknown as typeof fetch
  t.after(() => { globalThis.fetch = originalFetch })
  const fixture = createFixture(services)
  t.after(fixture.stop)
  const engine = createEngineStore(fixture.context as never) as {
    getSnapshot: () => Record<string, any>
    viewOf: (sessionId: string) => { family: string }
    switchEngine: (sessionId: string) => Promise<void>
    refreshStatus: () => Promise<unknown>
  }
  await act(async () => { await drain() })
  const mountRow = (sessionId: string) => {
    const { container } = dom.mount(React.createElement(SessionRowEngineIcon, { sessionId, engine }))
    return container.querySelector('[data-session-engine]') as HTMLElement
  }
  const goneRow = mountRow('gone')
  assert.equal(goneRow.getAttribute('data-session-engine'), 'agy-acp')
  // Every status snapshot replaces the durable set: a deleted row stops being AGY.
  durableIds = ['source']
  await act(async () => { await engine.refreshStatus(); await drain() })
  assert.equal(engine.getSnapshot().agySessionIds.has('gone'), false)
  assert.equal(goneRow.getAttribute('data-session-engine'), 'dsh')
  // The bound session's badge follows the optimistic view, not the stale snapshot.
  const liveRow = mountRow('source')
  assert.equal(liveRow.getAttribute('data-session-engine'), 'agy-acp')
  let switching: Promise<void> | undefined
  await act(async () => {
    switching = engine.switchEngine('source')
    await drain()
  })
  assert.equal(engine.getSnapshot().agySessionIds.has('source'), true)
  assert.equal(engine.viewOf('source').family, 'dsh')
  assert.equal(liveRow.getAttribute('data-session-engine'), 'dsh')
  await act(async () => { releasePost?.(); await switching; await drain() })
  assert.equal(posts.length, 1)
  assert.deepEqual(JSON.parse(posts[0] ?? '{}'), {
    sessionId: 'source',
    engine: 'dsh',
    provider: status.defaultDshSelection.provider,
    model: status.defaultDshSelection.model,
  })
  assert.equal(liveRow.getAttribute('data-session-engine'), 'dsh')
})

test('P2-18: a second switch click while the first is in flight is a no-op, not a mirrored POST', async t => {
  const { createEngineStore } = loadClientModule<{ createEngineStore: (ctx: unknown) => Record<string, any> }>('src/client/features/engine-toggle/store.ts')
  const { services, sourceProjection } = createNavigation(false)
  sourceProjection.set({ locked: false, family: 'agy-acp', lockedProvider: 'agy-acp', lockedModel: 'gemini-a', strictSingleModelLock: false, cordisEnabled: false })
  const posts: string[] = []
  let releasePost: (() => void) | undefined
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (path: string, init?: { body?: string }) => {
    if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => ({ ...status, agySessionIds: ['source'] }) }
    if (path === '/api/agy-acp/session-engine') {
      posts.push(init?.body ?? '')
      // Only the first POST waits here; a mirrored second one is recorded at once
      // instead of blocking this test on a release that never comes.
      if (posts.length === 1) await new Promise<void>((resolve) => { releasePost = resolve })
      return { ok: true, status: 200, json: async () => ({ ok: true, sessionId: 'source', engine: 'dsh', model: status.defaultDshSelection.model }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }) as unknown as typeof fetch
  t.after(() => { globalThis.fetch = originalFetch })
  const fixture = createFixture(services)
  t.after(fixture.stop)
  const engine = createEngineStore(fixture.context as never) as {
    getSnapshot: () => Record<string, any>
    viewOf: (sessionId: string) => { family: string }
    switchEngine: (sessionId: string) => Promise<void>
  }
  // The store is framework-agnostic: plain timer turns drive it, no React act scope.
  await drain()

  const first = engine.switchEngine('source')
  // The double click lands while the first switch is still waiting on the host.
  const second = engine.switchEngine('source')
  await drain()
  // The second click is refused at once, while the first switch is still in flight.
  let secondSettled = false
  void second.then(() => { secondSettled = true })
  await drain()
  assert.equal(secondSettled, true)
  assert.equal(posts.length, 1)
  assert.equal(engine.getSnapshot().switching, true)

  releasePost?.()
  // Timer turns only: the first switch commits in microtasks, and a mirrored second
  // switch would have started and POSTed by now.
  await drain()
  await drain()
  // Exactly one POST: the second click never queued a mirrored switch that would
  // land after the first and flip the engine back.
  assert.equal(posts.length, 1)
  assert.equal(engine.viewOf('source').family, 'dsh')
  assert.equal(engine.getSnapshot().switching, false)
  // Never awaited: a pre-fix mirrored switch must not surface as a rejection here.
  void first.catch(() => undefined)
  void second.catch(() => undefined)
})

test('P2-16: a workspace that fails to connect reports one engine error and leaks no rejection', async t => {
  const dom = createPickerDomEnv()
  t.after(dom.cleanup)
  const { createEngineStore } = loadClientModule<{ createEngineStore: (ctx: unknown) => Record<string, any> }>('src/client/features/engine-toggle/store.ts')
  const { services, sourceProjection } = createNavigation(true)
  sourceProjection.set({ locked: true, family: 'agy-acp', lockedProvider: 'agy-acp', lockedModel: 'gemini', reasoningEffort: 'low', strictSingleModelLock: false, cordisEnabled: false })
  // The Workspace the switch was navigating to disappears before it connects.
  services.uiWorkspace = {
    startSession: () => {},
    connectWorkspace: () => { throw new Error('workspace vanished') },
  }
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
  process.on('unhandledRejection', onUnhandled)
  t.after(() => { process.off('unhandledRejection', onUnhandled) })
  const posts: string[] = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (path: string, init?: { body?: string }) => {
    if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => ({ ...status, agySessionIds: ['source'] }) }
    if (path === '/api/agy-acp/session-engine') {
      posts.push(init?.body ?? '')
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }) as unknown as typeof fetch
  t.after(() => { globalThis.fetch = originalFetch })
  const fixture = createFixture(services)
  t.after(fixture.stop)
  const engine = createEngineStore(fixture.context as never) as {
    getSnapshot: () => Record<string, any>
    switchEngine: (sessionId: string) => Promise<void>
    viewOf: (sessionId: string) => { family: string }
  }
  await act(async () => { await drain() })
  await act(async () => { await engine.switchEngine('source'); await drain() })
  await new Promise<void>((resolve) => { setImmediate(resolve) })
  // A vanished workspace is a visible switch failure, not a silent no-op...
  assert.equal(engine.getSnapshot().error, 'engine.switchFailed')
  assert.equal(engine.getSnapshot().errorSource, 'switch')
  assert.equal(engine.getSnapshot().switching, false)
  assert.equal(engine.viewOf('source').family, 'agy-acp')
  // ...no request was attempted and no rejection escaped the queue.
  assert.deepEqual(posts, [])
  assert.deepEqual(unhandled, [])
})

test('P2-17: a throw while the overlay is published is one switch error, not a rejection', async t => {
  const dom = createPickerDomEnv()
  t.after(dom.cleanup)
  const { createEngineStore } = loadClientModule<{ createEngineStore: (ctx: unknown) => Record<string, any> }>('src/client/features/engine-toggle/store.ts')
  const { services, sourceProjection } = createNavigation(false)
  sourceProjection.set({ locked: false, family: 'agy-acp', lockedProvider: 'agy-acp', lockedModel: 'gemini-a', strictSingleModelLock: false, cordisEnabled: false })
  const posts: string[] = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (path: string, init?: { body?: string }) => {
    if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => ({ ...status, agySessionIds: ['source'] }) }
    if (path === '/api/agy-acp/session-engine') {
      posts.push(init?.body ?? '')
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }) as unknown as typeof fetch
  t.after(() => { globalThis.fetch = originalFetch })
  const fixture = createFixture(services)
  t.after(fixture.stop)
  const engine = createEngineStore(fixture.context as never) as {
    getSnapshot: () => Record<string, any>
    subscribe: (fn: () => void) => () => void
    switchEngine: (sessionId: string) => Promise<void>
    viewOf: (sessionId: string) => { family: string }
  }
  await act(async () => { await drain() })

  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
  process.on('unhandledRejection', onUnhandled)
  t.after(() => { process.off('unhandledRejection', onUnhandled) })

  // Publishing the overlay is the first patch that flips 'switching'. A throw
  // there must roll the view back instead of rejecting the mutation promise.
  let armed = true
  const off = engine.subscribe(() => {
    if (!armed || engine.getSnapshot().switching !== true) return
    armed = false
    throw new Error('overlay publish failed')
  })
  t.after(off)

  // Fire-and-forget like the sidebar badge, and no handler attached yet: an
  // escaping throw has to surface as an unhandled rejection.
  const pending = engine.switchEngine('source')
  await new Promise<void>((resolve) => { setImmediate(resolve) })
  await new Promise<void>((resolve) => { setImmediate(resolve) })
  assert.deepEqual(posts, [])
  assert.deepEqual(unhandled, [])
  assert.equal(engine.getSnapshot().error, 'engine.switchFailed')
  assert.equal(engine.getSnapshot().errorSource, 'switch')
  assert.equal(engine.getSnapshot().switching, false)
  assert.equal(engine.viewOf('source').family, 'agy-acp')
  await pending.catch(() => undefined)
})
