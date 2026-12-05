import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate as drain } from 'node:timers/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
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

test('Module 2: telemetry dock & turnTail slots stay dormant when disabled and render anti-fake-100% + native delegation when enabled', async t => {
  const { load, renderTree } = createStatefulHarness()

  // 1. telemetryPluginEnabled = false -> ZERO telemetry slots registered
  const offFixture = createFixture({}, makeSubmoduleStatus({ telemetryPluginEnabled: false }))
  t.after(offFixture.stop)
  load(offFixture.globals).apply(offFixture.context)
  await drain()
  assert.equal([...offFixture.registrations].some(r => r.options.name === 'conversation.composer.dock'), false)
  assert.equal([...offFixture.registrations].some(r => r.options.name === 'conversation.chat.turnTail'), false)

  // 2. telemetryPluginEnabled = true -> registers activity, usage, context, and turnTail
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
    turnUsageByTurn: {
      '1': {
        turnId: 't1',
        turnIndex: 1,
        modelId: 'gemini-4-hydrogen-high',
        steps: 2,
        inputTokens: 5,
        cachedReadTokens: 9995,
        cachedWriteTokens: 0,
        outputTokens: 500,
        thoughtTokens: 100,
        totalTokens: 10_500,
        llmMs: 4000,
        ttftMs: 250,
        decodeMs: 2000,
        decodeOutputTokens: 500,
        contextUsed: 210_000,
        contextSize: 1_048_576,
        completedAt: Date.now(),
      },
    },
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
  const turnTailReg = [...onFixture.registrations].find(r => r.options.name === 'conversation.chat.turnTail')
  assert.ok(turnTailReg)

  const agyProps = {
    sessionId: 'source',
    t: (k: string, params?: Record<string, unknown>) => {
      if (k === 'telemetry.cacheHitLabel') return `${params?.percent}% cached`
      if (k === 'telemetry.tpsValue') return `${params?.tps} tok/s`
      if (k === 'telemetry.tokenCount') return `${params?.count} tokens`
      if (k === 'telemetry.counts') return `${params?.turns}t/${params?.steps}s`
      if (k === 'telemetry.contextShort') return `${params?.percent}%`
      if (k === 'telemetry.turnConsumed') return String(params?.total)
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

  // TurnTail badge renders for turn 1
  const tailTree = renderTree(() => turnTailReg!.render({ ...agyProps, turn: { turn: 1 } }))
  assert.match(collectText(tailTree), /10\.5K tokens/)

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
  assert.match(treeText, /workbench\.imagesCount/)
  assert.equal(findAllElements(populatedTree, el => typeof el.props.className === 'string' && el.props.className.includes('agy-wb-node-card')).length, 2)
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

  // AcpOtherCard renders invoke_subagent + image + resource_link
  const otherCard = [...fixture.registrations].find(r => r.options.name === 'tool.call.toolview' && r.options.key === 'acp_other')!
  const opened: string[] = []
  const cardTree = renderTree(() => otherCard.render({
    phase: 'result',
    toolName: 'acp_other',
    t: (k: string) => k,
    openFile: (p: string) => opened.push(p),
    loadImage: () => 'blob:mock-img',
    block: {
      args: { value: () => undefined, textPrefix: () => undefined },
      content: [
        { type: 'image', attachment: { attachmentId: 'att-1', mediaType: 'image/png' } },
      ],
      meta: {
        toolName: 'invoke_subagent',
        title: 'Run verifier',
        status: 'completed',
        kind: 'other',
        rawInput: { subagentType: 'verifier', task: 'Check build' },
        images: [{ savedPath: '/tmp/out.png', mimeType: 'image/png', name: 'out.png' }],
        resources: [{ uri: 'file:///tmp/report.md', title: 'Report', path: '/tmp/report.md' }],
      },
    },
  }))
  const cardText = collectText(cardTree)
  assert.match(cardText, /subagent · verifier/)
  assert.match(cardText, /Check build/)
  assert.match(cardText, /Report/)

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
    async (path) => {
      if (path === '/api/agy-acp/status') {
        fetchCount += 1
        return { ok: true, status: 200, json: async () => (fetchCount === 1 ? staleStatus : freshStatus) }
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

  // switchEngine MUST call refreshStatus() (fetchCount === 2) and fall back to fresh model + defaultEffort
  assert.equal(fetchCount, 2)
  assert.deepEqual(structuredClone(calls), [[
    'select',
    'source',
    { provider: 'agy-acp', model: 'gemini-4-hydrogen-high', reasoningEffort: 'medium' },
  ]])
})
