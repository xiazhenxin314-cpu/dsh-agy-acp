import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Window } from 'happy-dom'
import React, { act } from 'react'
import type { Root } from 'react-dom/client'
import ts from 'typescript'
import type { BridgeStateResponse, UpdateBridgeConfigRequest } from '../../src/shared/bridge-contracts.ts'
import type { AgyBridgedModelRef, AgyDshCatalogModel } from '../../src/shared/contracts.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '../..')

function loadClientModule<T = Record<string, unknown>>(relPathFromRepo: string): T {
  const baseRequire = createRequire(import.meta.url)
  const cache = new Map<string, { exports: unknown }>()

  function resolveModulePath(fromFile: string, specifier: string): string {
    if (!specifier.startsWith('.')) return specifier
    const raw = resolve(dirname(fromFile), specifier)
    const candidates = [
      raw,
      raw.replace(/\.js$/, '.ts'),
      raw.replace(/\.js$/, '.tsx'),
      `${raw}.ts`,
      `${raw}.tsx`,
    ]
    for (const candidate of candidates) {
      try {
        readFileSync(candidate, 'utf8')
        return candidate
      } catch {
        // try next
      }
    }
    return raw
  }

  function loadFile(absPath: string): unknown {
    const cached = cache.get(absPath)
    if (cached) return cached.exports
    const source = readFileSync(absPath, 'utf8')
    const transpiled = ts.transpileModule(source, {
      fileName: absPath,
      compilerOptions: {
        target: ts.ScriptTarget.ES2023,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    })
    const mod = { exports: {} as unknown }
    cache.set(absPath, mod)
    const localRequire = (specifier: string) => {
      if (!specifier.startsWith('.')) return baseRequire(specifier)
      return loadFile(resolveModulePath(absPath, specifier))
    }
    const fn = new Function('require', 'module', 'exports', transpiled.outputText)
    fn(localRequire, mod, mod.exports)
    return mod.exports
  }

  return loadFile(resolve(repoRoot, relPathFromRepo)) as T
}

function withDom(run: (env: { window: Window; document: Document; container: HTMLElement; mount: (el: React.ReactElement) => Root }) => Promise<void>) {
  return async () => {
    const win = new Window({ url: 'https://localhost:3080/' })
    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      HTMLElement: globalThis.HTMLElement,
      HTMLInputElement: globalThis.HTMLInputElement,
      Node: globalThis.Node,
      Event: globalThis.Event,
      CustomEvent: globalThis.CustomEvent,
      KeyboardEvent: globalThis.KeyboardEvent,
      PointerEvent: (globalThis as { PointerEvent?: unknown }).PointerEvent,
      IS_REACT_ACT_ENVIRONMENT: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown }).IS_REACT_ACT_ENVIRONMENT,
      fetch: globalThis.fetch,
    }
    Object.assign(globalThis, {
      window: win,
      document: win.document,
      HTMLElement: win.HTMLElement,
      HTMLInputElement: win.HTMLInputElement,
      Node: win.Node,
      Event: win.Event,
      CustomEvent: win.CustomEvent,
      KeyboardEvent: win.KeyboardEvent,
      PointerEvent: win.PointerEvent ?? win.MouseEvent,
      IS_REACT_ACT_ENVIRONMENT: true,
    })
    const host = win.document.createElement('div')
    host.className = 'agy-acp-settings'
    win.document.body.appendChild(host)
    const roots: Root[] = []
    const { createRoot } = await import('react-dom/client')
    const mount = (el: React.ReactElement) => {
      const root = createRoot(host)
      roots.push(root)
      act(() => { root.render(el) })
      return root
    }
    try {
      await run({ window: win, document: win.document as unknown as Document, container: host as unknown as HTMLElement, mount })
    } finally {
      for (const root of roots) {
        act(() => { root.unmount() })
      }
      await win.happyDOM.close()
      Object.assign(globalThis, prevGlobals)
    }
  }
}

const t = (key: string, params?: Record<string, string | number>) =>
  params ? `${key}:${JSON.stringify(params)}` : key

function setInputValue(win: Window, input: HTMLInputElement, value: string) {
  const desc = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')
  desc?.set?.call(input, value)
  input.dispatchEvent(new win.Event('input', { bubbles: true }))
  input.dispatchEvent(new win.Event('change', { bubbles: true }))
}

function makeBridgeState(overrides: Partial<BridgeStateResponse> = {}): BridgeStateResponse {
  return {
    dshHome: '/tmp/dsh-home',
    defaultContextDir: '/tmp/dsh-home/dsh-agy-acp',
    config: {
      version: 1,
      tools: {
        cordisDefaultEnabled: true,
        selectedPresetId: 'std',
        presetTools: { alpha: true, beta: false, gamma: false, delta: false, epsilon: false, zeta: false },
        thirdPartyTools: { img: true },
      },
      context: {
        items: [
          { kind: 'plugin', id: 'dsh:soul', enabled: true, order: 0, sectionId: 'dsh:soul', adapterId: 'dsh-bridge', sourceLabel: 'DSH' },
          { kind: 'plugin', id: 'dsh:memory', enabled: true, order: 10, sectionId: 'dsh:memory', adapterId: 'dsh-bridge', sourceLabel: 'DSH' },
          { kind: 'file', id: 'file:notes', enabled: true, order: 20, filePath: 'notes.md', label: 'notes.md' },
        ],
      },
    },
    cordisTools: [{ name: 'read_file', description: 'Read', sourceLabel: 'Cordis', enabled: true }],
    presets: [
      {
        id: 'std',
        name: 'Standard',
        tools: [
          { name: 'alpha', description: 'Alpha tool', sourceLabel: 'Standard', enabled: true },
          { name: 'beta', description: 'Beta tool', sourceLabel: 'Standard', enabled: false },
          { name: 'gamma', description: 'Gamma tool', sourceLabel: 'Standard', enabled: false },
          { name: 'delta', description: 'Delta tool', sourceLabel: 'Standard', enabled: false },
          { name: 'epsilon', description: 'Epsilon tool', sourceLabel: 'Standard', enabled: false },
          { name: 'zeta', description: 'Zeta tool', sourceLabel: 'Standard', enabled: false },
        ],
      },
      {
        id: 'empty-preset',
        name: 'Empty Preset',
        tools: [],
      },
    ],
    thirdPartyTools: [
      { name: 'img', description: 'Generate image', sourceLabel: 'dsh-image-gen', adapterId: 'dsh-image-gen', adapterStatus: 'ok', enabled: true },
    ],
    contextItems: [
      { id: 'dsh:soul', kind: 'plugin', enabled: true, order: 0, title: 'SOUL', sourceLabel: 'DSH', sectionId: 'dsh:soul', adapterId: 'dsh-bridge', byteSize: 0, status: 'ok' },
      { id: 'dsh:memory', kind: 'plugin', enabled: true, order: 10, title: 'MEMORY', sourceLabel: 'DSH', sectionId: 'dsh:memory', adapterId: 'dsh-bridge', byteSize: 0, status: 'ok' },
      { id: 'file:notes', kind: 'file', enabled: true, order: 20, title: 'notes.md', sourceLabel: 'Local .md file', filePath: 'notes.md', byteSize: 66, status: 'ok' },
    ],
    totalContextBytes: 66,
    ...overrides,
  }
}

test('ProviderSettingsPanel preserves unfiltered and stale enabled models when saving under active search filter (P0 #1)', withDom(async ({ window: win, container, mount }) => {
  const { ProviderSettingsPanel } = loadClientModule<{ ProviderSettingsPanel: React.ComponentType<any> }>(
    'src/client/features/dsh-provider/ProviderSettingsPanel.tsx',
  )

  const catalog: AgyDshCatalogModel[] = [
    { provider: 'deepseek', providerName: 'DeepSeek', model: 'v4-pro', name: 'DeepSeek V4 Pro', vision: false, efforts: [] },
    { provider: 'deepseek', providerName: 'DeepSeek', model: 'v4-flash', name: 'DeepSeek V4 Flash', vision: true, efforts: [] },
    { provider: 'openai', providerName: 'OpenAI', model: 'gpt-5', name: 'GPT-5', vision: true, efforts: [] },
    { provider: 'openai', providerName: 'OpenAI', model: 'gpt-5-mini', name: 'GPT-5 Mini', vision: false, efforts: [] },
    { provider: 'anthropic', providerName: 'Anthropic', model: 'claude-4', name: 'Claude 4', vision: true, efforts: [] },
  ]

  const savedPayloads: AgyBridgedModelRef[][] = []
  const listeners = new Set<() => void>()
  let snap = {
    enabled: true,
    loading: false,
    saving: false,
    saveFailed: false,
    availableDshModels: catalog,
    enabledModels: [
      { provider: 'deepseek', model: 'v4-pro' },
      { provider: 'deepseek', model: 'legacy-removed' },
    ] as AgyBridgedModelRef[],
    advertisedBridgedModels: [{ provider: 'deepseek', model: 'v4-pro' }],
  }

  const provider = {
    subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn) },
    getSnapshot: () => snap,
    refresh: async () => {},
    toggleModel: async () => true,
    setEnabledModels: async (models: AgyBridgedModelRef[]) => {
      savedPayloads.push(models)
      snap = { ...snap, enabledModels: models }
      for (const fn of listeners) fn()
      return true
    },
  }

  mount(React.createElement(ProviderSettingsPanel, { provider, t }))

  // Filter to only "flash" so v4-pro is hidden!
  const filterInput = container.querySelector<HTMLInputElement>('.agy-acp-filter-input')!
  assert.ok(filterInput, 'filter input should render when >4 models')
  act(() => { setInputValue(win, filterInput, 'flash') })
  assert.equal(container.querySelectorAll('[data-dsh-provider]').length, 1, 'filter should narrow to only deepseek')

  // Header count must reflect unfiltered DeepSeek provider total (1 / 2), not filtered (0 / 1)
  const card = container.querySelector('[data-dsh-provider="deepseek"]')!
  assert.ok(card.textContent?.includes('"enabled":1,"total":2'), `unexpected header count: ${card.textContent}`)

  // Open Configure, verify only v4-flash is visible, enable it, and click Save
  const configureBtn = card.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  act(() => { configureBtn.click() })
  assert.equal(card.querySelectorAll('[data-dsh-model-row]').length, 1, 'only v4-flash should be visible under filter')

  const flashToggle = card.querySelector<HTMLInputElement>('[data-dsh-model-row="deepseek/v4-flash"] input[type="checkbox"]')!
  act(() => { flashToggle.click() })

  const saveBtn = card.querySelector<HTMLButtonElement>('button[data-variant="primary"]')!
  await act(async () => { saveBtn.click() })

  assert.equal(savedPayloads.length, 1)
  assert.deepEqual(savedPayloads[0], [
    { provider: 'deepseek', model: 'v4-pro' },
    { provider: 'deepseek', model: 'legacy-removed' },
    { provider: 'deepseek', model: 'v4-flash' },
  ])
}))

test('ToolsSection preserves draft on save failure, disables batch buttons on empty filter, and shows empty-preset notice (P1 #4, #5, P2 #10)', withDom(async ({ window: win, container, mount }) => {
  const { ToolsSection } = loadClientModule<{ ToolsSection: React.ComponentType<any> }>(
    'src/client/features/bridge-settings/ToolsSection.tsx',
  )

  const state = makeBridgeState()
  let shouldFail = true
  const patches: UpdateBridgeConfigRequest[] = []
  const onUpdate = async (patch: UpdateBridgeConfigRequest) => {
    patches.push(patch)
    return !shouldFail
  }

  const root = mount(React.createElement(ToolsSection, { state, syncing: false, onUpdate, t }))

  // Open preset drawer
  const configBtn = container.querySelector<HTMLButtonElement>('[data-bridge-action="configure-preset"]')!
  act(() => { configBtn.click() })

  // Filter to nonexistent tool -> batch buttons must be disabled
  const filterInput = container.querySelector<HTMLInputElement>('.agy-acp-filter-input')!
  act(() => { setInputValue(win, filterInput, 'no-such-tool') })
  assert.ok(container.querySelector('[data-agy-empty-filter="preset-tools"]'), 'empty filter box should render')
  const toolbarButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-bridge-subtoolbar="preset-tools"] .agy-acp-btn'))
  assert.equal(toolbarButtons.length, 2)
  assert.ok(toolbarButtons.every((btn) => btn.disabled), 'Enable All / Disable All must be disabled when filter matches 0 tools')

  // Clear filter, toggle beta ON, click Save while failing -> drawer must stay OPEN with beta still checked
  act(() => { setInputValue(win, filterInput, '') })
  const betaSwitch = container.querySelector<HTMLInputElement>('[data-bridge-tool="beta"] input[type="checkbox"]')!
  act(() => { betaSwitch.click() })
  assert.equal(betaSwitch.checked, true)

  const saveBtn = container.querySelector<HTMLButtonElement>('[data-bridge-action="save-preset"]')!
  await act(async () => { saveBtn.click() })
  assert.equal(patches.length, 1)
  assert.ok(container.querySelector('[data-bridge-section="preset-tools"]'), 'drawer must stay open when save fails')
  assert.equal(
    container.querySelector<HTMLInputElement>('[data-bridge-tool="beta"] input[type="checkbox"]')?.checked,
    true,
    'unsaved draft toggle must be preserved after failed save',
  )

  // Retry Save when succeeding -> drawer auto-collapses
  shouldFail = false
  await act(async () => { saveBtn.click() })
  assert.equal(container.querySelector('[data-bridge-section="preset-tools"]'), null, 'drawer should auto-collapse on success')

  // Empty preset renders bridge.tools.preset.empty
  const emptyState = makeBridgeState({
    config: { ...state.config, tools: { ...state.config.tools, selectedPresetId: 'empty-preset' } },
  })
  act(() => { root.render(React.createElement(ToolsSection, { state: emptyState, syncing: false, onUpdate, t })) })
  assert.ok(container.querySelector('[data-bridge-section="preset-empty"]'), 'empty preset notice should render')
}))

test('ContextSection drag-handle reorder uses React state, cleans up on unmount, and supports ArrowDown keyboard reorder (P0 #2, P2 #7)', withDom(async ({ window: win, document: doc, container, mount }) => {
  const { ContextSection } = loadClientModule<{ ContextSection: React.ComponentType<any> }>(
    'src/client/features/bridge-settings/ContextSection.tsx',
  )

  globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ entries: [] }) })) as unknown as typeof fetch
  doc.documentElement.setAttribute('data-agy-static', 'true')

  const committed: UpdateBridgeConfigRequest[] = []
  const state = makeBridgeState()
  const onUpdate = async (patch: UpdateBridgeConfigRequest) => {
    committed.push(patch)
    return true
  }

  const root = mount(React.createElement(ContextSection, { state, syncing: false, onUpdate, t }))

  const stubRects = () => {
    const cards = Array.from(container.querySelectorAll<HTMLElement>('[data-bridge-context-item]'))
    cards.forEach((card, idx) => {
      card.getBoundingClientRect = () => ({
        top: idx * 60, bottom: idx * 60 + 50, left: 0, right: 400, width: 400, height: 50, x: 0, y: idx * 60, toJSON: () => ({}),
      })
    })
  }
  stubRects()

  const handle0 = container.querySelector<HTMLElement>('[data-bridge-drag-handle="dsh:soul"]')!
  act(() => {
    handle0.dispatchEvent(new (win.PointerEvent ?? win.MouseEvent)('pointerdown', {
      bubbles: true, button: 0, clientX: 10, clientY: 25,
    }))
  })
  assert.ok(container.querySelector('.agy-acp-context-drag-overlay'), 'overlay should be mounted inside .agy-acp-settings')
  assert.equal(container.querySelector('[data-bridge-context-item="dsh:soul"]')?.getAttribute('data-drag-placeholder'), 'true')

  stubRects()
  act(() => {
    win.dispatchEvent(new (win.PointerEvent ?? win.MouseEvent)('pointermove', {
      bubbles: true, clientX: 10, clientY: 95,
    }))
  })
  act(() => {
    win.dispatchEvent(new (win.PointerEvent ?? win.MouseEvent)('pointerup', {
      bubbles: true, clientX: 10, clientY: 95,
    }))
  })

  assert.equal(container.querySelector('.agy-acp-context-drag-overlay'), null, 'overlay should be removed after drop')
  assert.equal(committed.length, 1)
  assert.deepEqual(committed[0]?.context?.items?.map((i) => i.id), ['dsh:memory', 'dsh:soul', 'file:notes'])

  act(() => {
    handle0.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  })
  assert.equal(committed.length, 2)
  assert.deepEqual(committed[1]?.context?.items?.map((i) => i.id), ['dsh:memory', 'dsh:soul', 'file:notes'])

  stubRects()
  act(() => {
    handle0.dispatchEvent(new (win.PointerEvent ?? win.MouseEvent)('pointerdown', {
      bubbles: true, button: 0, clientX: 10, clientY: 25,
    }))
  })
  assert.equal(doc.body.style.cursor, 'grabbing')
  assert.ok(container.querySelector('.agy-acp-context-drag-overlay'))

  act(() => { root.unmount() })
  assert.equal(doc.body.style.cursor, '')
  assert.equal(doc.querySelector('.agy-acp-context-drag-overlay'), null)
  assert.equal(committed.length, 2, 'unmounted drag must not commit')
}))

test('BridgeSettingsPanel folds concurrent optimistic updates onto lastConfirmedRef without stale rollback (P1 #3)', withDom(async ({ container, mount }) => {
  const { BridgeSettingsPanel } = loadClientModule<{ BridgeSettingsPanel: React.ComponentType<any> }>(
    'src/client/features/bridge-settings/BridgeSettingsPanel.tsx',
  )

  const initial = makeBridgeState()
  const pendingResolvers: Array<(val: { ok: boolean; status: number; json: () => Promise<unknown> }) => void> = []

  globalThis.fetch = ((url: string, init?: { method?: string }) => {
    if (url.includes('/api/agy-acp-bridge/files')) {
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ entries: [] }) })
    }
    if (!init?.method || init.method === 'GET') {
      return Promise.resolve({ ok: true, status: 200, json: async () => initial })
    }
    return new Promise((r) => { pendingResolvers.push(r) })
  }) as unknown as typeof fetch

  mount(React.createElement(BridgeSettingsPanel, { t }))
  await act(async () => { await new Promise((r) => setTimeout(r, 10)) })

  const cordisSwitch = () => container.querySelector<HTMLInputElement>('[data-bridge-section="cordis"] input[type="checkbox"]')!
  const soulSwitch = () => container.querySelector<HTMLInputElement>('[data-bridge-context-item="dsh:soul"] input[type="checkbox"]')!
  assert.equal(cordisSwitch().checked, true)
  assert.equal(soulSwitch().checked, true)

  // Fire Mutation A (Cordis -> false) and Mutation B (SOUL -> false) concurrently
  await act(async () => {
    cordisSwitch().click()
    soulSwitch().click()
    await new Promise((r) => setTimeout(r, 10))
  })
  assert.equal(cordisSwitch().checked, false, 'Mutation A applied optimistically')
  assert.equal(soulSwitch().checked, false, 'Mutation B applied optimistically')
  assert.equal(pendingResolvers.length, 1, 'Serialized queue should have Mutation A in flight')

  // Mutation A fails (HTTP 500) -> Cordis rolls back to true, but pending Mutation B (SOUL=false) MUST stay false!
  await act(async () => {
    pendingResolvers[0]!({ ok: false, status: 500, json: async () => ({ error: 'boom-A' }) })
    await new Promise((r) => setTimeout(r, 10))
  })
  assert.equal(cordisSwitch().checked, true, 'Failed Mutation A rolled back to confirmed state')
  assert.equal(soulSwitch().checked, false, 'Pending Mutation B must NOT be overwritten by Mutation A rollback')
  assert.equal(pendingResolvers.length, 2, 'Mutation B should now be in flight')

  // Mutation B also fails -> both cleanly back to confirmed state (true, true)
  await act(async () => {
    pendingResolvers[1]!({ ok: false, status: 500, json: async () => ({ error: 'boom-B' }) })
    await new Promise((r) => setTimeout(r, 10))
  })
  assert.equal(cordisSwitch().checked, true)
  assert.equal(soulSwitch().checked, true)
}))

test('AgySettingsPage QuotaBucketRow guards NaN remainingFraction and applies >50/50-25/<=25 data-level (P2 #8)', withDom(async ({ container, mount }) => {
  const { AgySettingsPage } = loadClientModule<{ AgySettingsPage: React.ComponentType<any> }>(
    'src/client/features/settings-panel/AgySettingsPage.tsx',
  )

  const engineSnap = {
    status: {
      agyInstalled: true,
      agyPath: '/usr/bin/agy',
      agyVersion: '1.5.28',
      filterSidebarByEngine: false,
      authStatus: {
        signedIn: true,
        accountEmail: 'user@example.com',
        tierName: 'Google AI Pro',
        loginState: 'idle',
        quotaGroups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'b-ok', name: 'OK', remainingFraction: 0.67, resetTime: '1d' },
              { id: 'b-above-50', name: 'Just above 50%', remainingFraction: 0.501, resetTime: '1d' },
              { id: 'b-warn', name: 'At 50%', remainingFraction: 0.5, resetTime: '1d' },
              { id: 'b-above-25', name: 'Just above 25%', remainingFraction: 0.251, resetTime: '1d' },
              { id: 'b-low', name: 'At 25%', remainingFraction: 0.25, resetTime: '1d' },
              { id: 'b-nan', name: 'Bad', remainingFraction: Number.NaN, resetTime: '1d' },
            ],
          },
        ],
      },
      submodules: { bridgePluginEnabled: false },
    },
    statusFailed: false,
    configError: false,
  }
  const noopStore = (snap: unknown) => ({ subscribe: () => () => {}, getSnapshot: () => snap, refreshStatus: async () => {}, refresh: async () => {}, setPollingActive: () => {} })

  mount(React.createElement(AgySettingsPage, {
    engine: noopStore(engineSnap),
    auth: noopStore({ authStatus: null, busyAction: 'idle', actionError: null, errorDetail: null, logoutConfirming: false, copiedCli: false }),
    themes: noopStore({ enabled: false }),
    t,
  }))

  const levels = Array.from(container.querySelectorAll('.agy-acp-quota-remaining')).map((el) => ({
    level: el.getAttribute('data-level'),
    text: el.textContent,
  }))
  assert.deepEqual(levels, [
    { level: 'ok', text: 'settings.account.quotaRemaining:{"pct":67}' },
    { level: 'ok', text: 'settings.account.quotaRemaining:{"pct":50}' },
    { level: 'warn', text: 'settings.account.quotaRemaining:{"pct":50}' },
    { level: 'warn', text: 'settings.account.quotaRemaining:{"pct":25}' },
    { level: 'low', text: 'settings.account.quotaRemaining:{"pct":25}' },
    { level: 'low', text: 'settings.account.quotaRemaining:{"pct":0}' },
  ])
}))
