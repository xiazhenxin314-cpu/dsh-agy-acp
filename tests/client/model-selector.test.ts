import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { setImmediate as drain } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Window } from 'happy-dom'
import ts from 'typescript'
import { status } from './bundle-fixture.ts'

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

function createDomEnv() {
  const win = new Window({ url: 'https://dsh.local/' })
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    Node: globalThis.Node,
    Element: globalThis.Element,
    KeyboardEvent: globalThis.KeyboardEvent,
    Event: globalThis.Event,
    actEnv: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
  }
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    Element: win.Element,
    KeyboardEvent: win.KeyboardEvent,
    Event: win.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  const roots: Array<ReturnType<typeof createRoot>> = []
  return {
    win,
    mount(el: React.ReactElement) {
      const container = win.document.createElement('div')
      win.document.body.appendChild(container)
      const root = createRoot(container as unknown as HTMLElement)
      roots.push(root)
      act(() => { root.render(el) })
      return { container, root }
    },
    cleanup() {
      for (const r of roots) act(() => { r.unmount() })
      Object.assign(globalThis, {
        window: prev.window,
        document: prev.document,
        HTMLElement: prev.HTMLElement,
        Node: prev.Node,
        Element: prev.Element,
        KeyboardEvent: prev.KeyboardEvent,
        Event: prev.Event,
        IS_REACT_ACT_ENVIRONMENT: prev.actEnv,
      })
      win.close()
    },
  }
}

const FULL_CATALOG = [
  {
    id: 'gemini-4-neon', name: 'Gemini 4 Neon', contextWindow: 1_048_576,
    efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }, { id: 'xhigh', name: 'Extra' }],
    defaultEffort: 'high',
  },
  {
    id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', contextWindow: 1_048_576,
    efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }, { id: 'xhigh', name: 'Extra' }],
    defaultEffort: 'high',
  },
  {
    id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)', contextWindow: 1_048_576,
    efforts: [],
  },
  {
    id: 'claude-opus-5-5', name: 'Claude Opus 5.5', contextWindow: 200_000,
    efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }],
    defaultEffort: 'high',
  },
  {
    id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', contextWindow: 200_000,
    efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }],
    defaultEffort: 'high',
  },
]

test('groupAgyModels orders Gemini, Orchestrator, Claude, and fallback Antigravity groups cleanly', () => {
  const { groupAgyModels } = loadClientModule<{ groupAgyModels: (m: unknown[]) => Array<{ label: string; models: Array<{ id: string }> }> }>(
    'src/client/features/model-selector/helpers.ts',
  )
  const groups = groupAgyModels([
    ...FULL_CATALOG,
    { id: 'custom-alpha', name: 'Custom Alpha', contextWindow: 128_000, efforts: [] },
  ])
  assert.deepEqual(groups.map((g) => g.label), ['Gemini', 'Orchestrator', 'Claude', 'Antigravity'])
  assert.deepEqual(groups[0]?.models.map((m) => m.id), ['gemini-4-neon', 'gemini-4-hydrogen'])
  assert.deepEqual(groups[1]?.models.map((m) => m.id), ['gemini-pro-orchestrator'])
  assert.deepEqual(groups[2]?.models.map((m) => m.id), ['claude-opus-5-5', 'claude-sonnet-5-5'])
  assert.deepEqual(groups[3]?.models.map((m) => m.id), ['custom-alpha'])
})

test('AgyModelPicker renders 1:1 native two-level menu, hides reasoning row on 0-effort Orchestrator, keeps star prefix, and omits team row', async (t) => {
  const dom = createDomEnv()
  t.after(dom.cleanup)
  const { AgyModelPicker } = loadClientModule<{ AgyModelPicker: React.FC<Record<string, unknown>> }>(
    'src/client/features/model-selector/AgyModelPicker.tsx',
  )

  let snap: Record<string, unknown> = {
    sessionId: 's1',
    family: 'agy-acp',
    runtime: {
      locked: false, family: 'agy-acp', lockedProvider: 'agy-acp',
      lockedModel: 'gemini-4-hydrogen', reasoningEffort: 'high',
      strictSingleModelLock: false, cordisEnabled: false,
    },
    status: {
      ...status,
      availableAgyModels: FULL_CATALOG,
      defaultAgySelection: { provider: 'agy-acp', model: 'gemini-4-hydrogen', reasoningEffort: 'high' },
    },
  }
  const listeners = new Set<() => void>()
  const engine = {
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    getSnapshot: () => snap,
    selectAgyModel: async (_sid: string, model: string, reasoningEffort?: string) => {
      snap = {
        ...snap,
        runtime: { ...(snap.runtime as object), lockedModel: model, reasoningEffort: reasoningEffort ?? null },
        status: {
          ...(snap.status as object),
          defaultAgySelection: { provider: 'agy-acp', model, ...(reasoningEffort ? { reasoningEffort } : {}) },
        },
      }
      for (const fn of listeners) fn()
      return true
    },
  }

  const { container } = dom.mount(React.createElement(AgyModelPicker, { sessionId: 's1', engine, t: (k: string) => k }))
  const trigger = container.querySelector('button.agy-acp-model-trigger') as unknown as HTMLButtonElement
  assert.ok(trigger)
  // Retains the 4-color Antigravity star icon prefix
  assert.ok(trigger.querySelector('.agy-acp-model-trigger-icon'))
  assert.match(trigger.textContent ?? '', /Gemini 4 Hydrogen/)
  assert.match(trigger.textContent ?? '', /High/)

  // Open root pane: exactly 2 rows (Model + Reasoning), NO Agent Teams row
  await act(async () => { trigger.click(); await drain() })
  const rootCells = container.querySelectorAll('button.agy-acp-model-cell')
  assert.equal(rootCells.length, 2)
  assert.equal(rootCells[0]?.getAttribute('data-pane-trigger'), 'model')
  assert.equal(rootCells[1]?.getAttribute('data-pane-trigger'), 'effort')

  // Drill into model pane: shows borderless search (> 4 models), 3 family headings, NO fake 1M badge
  await act(async () => { (rootCells[0] as unknown as HTMLButtonElement).click(); await drain() })
  assert.ok(container.querySelector('input[role="searchbox"].agy-acp-model-search'))
  const headings = [...container.querySelectorAll('.agy-acp-model-group-heading')].map((n) => n.textContent)
  assert.deepEqual(headings, ['Gemini', 'Orchestrator', 'Claude'])
  assert.equal(container.textContent?.includes('1M'), false)
  assert.equal(container.querySelector('.agy-acp-model-popover-head'), null)

  // Shift+Tab returns to root pane
  await act(async () => {
    container.querySelector('.agy-acp-model-picker')?.dispatchEvent(
      new dom.win.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }) as unknown as Event,
    )
    await drain()
  })
  assert.equal(container.querySelector('[data-agy-model-menu]')?.getAttribute('data-pane'), 'root')

  // Drill back into model pane and pick 0-effort Orchestrator
  await act(async () => {
    (container.querySelector('button[data-pane-trigger="model"]') as unknown as HTMLButtonElement).click()
    await drain()
  })
  await act(async () => {
    (container.querySelector('button[data-model-id="gemini-pro-orchestrator"]') as unknown as HTMLButtonElement).click()
    await drain()
  })
  assert.equal(trigger.querySelector('.agy-acp-model-trigger-effort'), null)
  assert.ok(trigger.querySelector('.agy-acp-model-trigger-icon'))

  // Reopen root pane: Orchestrator has 0 efforts so the Reasoning row is hidden completely
  await act(async () => { trigger.click(); await drain() })
  const orchCells = container.querySelectorAll('button.agy-acp-model-cell')
  assert.equal(orchCells.length, 1)
  assert.equal(orchCells[0]?.getAttribute('data-pane-trigger'), 'model')
})

test('AgyModelPicker safely bridges conversation.input.model.label for model-badges and isolates unsafe/throwing entries', async (t) => {
  const dom = createDomEnv()
  t.after(dom.cleanup)
  const { AgyModelPicker } = loadClientModule<{ AgyModelPicker: React.FC<Record<string, unknown>> }>(
    'src/client/features/model-selector/AgyModelPicker.tsx',
  )

  const snap: Record<string, unknown> = {
    sessionId: 's1',
    family: 'agy-acp',
    runtime: {
      locked: false, family: 'agy-acp', lockedProvider: 'agy-acp',
      lockedModel: 'gemini-4-hydrogen', reasoningEffort: 'high',
      strictSingleModelLock: false, cordisEnabled: false,
    },
    status: {
      ...status,
      availableAgyModels: FULL_CATALOG.slice(0, 2),
      defaultAgySelection: { provider: 'agy-acp', model: 'gemini-4-hydrogen', reasoningEffort: 'high' },
    },
  }
  const engine = {
    subscribe: () => () => {},
    getSnapshot: () => snap,
    selectAgyModel: async () => true,
  }

  // 1. Safe model-badges style entry decorates trigger + menu + option with custom alias & badge
  const slotSubs = new Set<() => void>()
  let entries: Array<Record<string, unknown>> = [{
    component: ({ provider, model, placement }: { provider: { id: string }; model: { id: string; name: string }; placement: string }) =>
      React.createElement('span', { className: 'test-model-badge', 'data-placement': placement }, `${provider.id}:${model.name}[VIP]`),
  }]
  const slots = {
    entriesOfSlot: (key: string) => (key === 'conversation.input.model.label' ? entries : []),
    subscribe: (_key: string, fn: () => void) => { slotSubs.add(fn); return () => { slotSubs.delete(fn) } },
  }

  const { container } = dom.mount(React.createElement(AgyModelPicker, { sessionId: 's1', engine, slots, t: (k: string) => k }))
  assert.equal(container.querySelector('.test-model-badge')?.textContent, 'agy-acp:Gemini 4 Hydrogen[VIP]')
  assert.equal(container.querySelector('.test-model-badge')?.getAttribute('data-placement'), 'trigger')

  // 2. Entry requiring `inject` is skipped cleanly, falling back to plain model.name
  entries = [{
    inject: () => ({}),
    component: () => React.createElement('span', { className: 'unsafe-badge' }, 'SHOULD NOT RENDER'),
  }]
  await act(async () => { for (const fn of slotSubs) fn(); await drain() })
  assert.equal(container.querySelector('.unsafe-badge'), null)
  assert.match(container.querySelector('.agy-acp-model-trigger-name')?.textContent ?? '', /Gemini 4 Hydrogen/)

  // 3. Throwing badge component is isolated by ErrorBoundary and falls back to plain model.name
  const prevErr = console.error
  console.error = () => {}
  t.after(() => { console.error = prevErr })
  entries = [{
    component: () => { throw new Error('boom badge') },
  }]
  await act(async () => { for (const fn of slotSubs) fn(); await drain() })
  assert.match(container.querySelector('.agy-acp-model-trigger-name')?.textContent ?? '', /Gemini 4 Hydrogen/)
})

test('T6: syncDocumentRootAttributes defaults data-agy-filter-sidebar to false when status omits it', () => {
  const { syncDocumentRootAttributes } = loadClientModule<{
    syncDocumentRootAttributes: (root: HTMLElement | undefined, family: string, status: unknown) => void
  }>('src/client/features/engine-toggle/store-helpers.ts')
  const attrs = new Map<string, string>()
  const fakeRoot = {
    getAttribute: (name: string) => attrs.get(name) ?? null,
    setAttribute: (name: string, val: string) => { attrs.set(name, val) },
  } as unknown as HTMLElement

  syncDocumentRootAttributes(fakeRoot, 'agy-acp', undefined)
  assert.equal(attrs.get('data-agy-filter-sidebar'), 'false')
  assert.equal(attrs.get('data-agy-engine'), 'agy-acp')

  syncDocumentRootAttributes(fakeRoot, 'agy-acp', { ...status, filterSidebarByEngine: true })
  assert.equal(attrs.get('data-agy-filter-sidebar'), 'true')
})

test('AgyModelPicker ignores internal menu scroll events while still repositioning on external scroll', async (t) => {
  const dom = createDomEnv()
  t.after(dom.cleanup)
  const { AgyModelPicker } = loadClientModule<{ AgyModelPicker: React.FC<Record<string, unknown>> }>(
    'src/client/features/model-selector/AgyModelPicker.tsx',
  )

  const snap: Record<string, unknown> = {
    sessionId: 's1',
    family: 'agy-acp',
    runtime: {
      locked: false, family: 'agy-acp', lockedProvider: 'agy-acp',
      lockedModel: 'gemini-4-hydrogen', reasoningEffort: 'high',
      strictSingleModelLock: false, cordisEnabled: false,
    },
    status: {
      ...status,
      availableAgyModels: FULL_CATALOG,
      defaultAgySelection: { provider: 'agy-acp', model: 'gemini-4-hydrogen', reasoningEffort: 'high' },
    },
  }
  const engine = {
    subscribe: () => () => {},
    getSnapshot: () => snap,
    selectAgyModel: async () => true,
  }

  const { container } = dom.mount(React.createElement(AgyModelPicker, { sessionId: 's1', engine, t: (k: string) => k }))
  const trigger = container.querySelector('button.agy-acp-model-trigger') as unknown as HTMLButtonElement
  await act(async () => { trigger.click(); await drain() })

  let rectReads = 0
  const origRect = trigger.getBoundingClientRect.bind(trigger)
  trigger.getBoundingClientRect = () => {
    rectReads += 1
    return origRect()
  }

  // Scroll originating inside the menu must NOT trigger computePopoverCoords.
  const menu = container.querySelector('[data-agy-model-menu]') as unknown as HTMLElement
  assert.ok(menu)
  await act(async () => {
    menu.dispatchEvent(new dom.win.Event('scroll', { bubbles: false }) as unknown as Event)
    await drain()
  })
  assert.equal(rectReads, 0, 'internal menu scroll does not reposition popover')

  // External scroll on window DOES trigger computePopoverCoords.
  await act(async () => {
    dom.win.dispatchEvent(new dom.win.Event('scroll') as unknown as Event)
    await drain()
  })
  assert.equal(rectReads, 1, 'external scroll repositions popover')
})

test('AgyModelPicker closes open menu and resets search query when switching between AGY sessions', async (t) => {
  const dom = createDomEnv()
  t.after(dom.cleanup)
  const { AgyModelPicker } = loadClientModule<{ AgyModelPicker: React.FC<Record<string, unknown>> }>(
    'src/client/features/model-selector/AgyModelPicker.tsx',
  )

  let snap: Record<string, unknown> = {
    sessionId: 's1',
    family: 'agy-acp',
    runtime: {
      locked: false, family: 'agy-acp', lockedProvider: 'agy-acp',
      lockedModel: 'gemini-4-hydrogen', reasoningEffort: 'high',
      strictSingleModelLock: false, cordisEnabled: false,
    },
    status: {
      ...status,
      availableAgyModels: FULL_CATALOG,
      defaultAgySelection: { provider: 'agy-acp', model: 'gemini-4-hydrogen', reasoningEffort: 'high' },
    },
  }
  const listeners = new Set<() => void>()
  const engine = {
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    getSnapshot: () => snap,
    selectAgyModel: async () => true,
  }

  const { container, root } = dom.mount(React.createElement(AgyModelPicker, { sessionId: 's1', engine, t: (k: string) => k }))
  const trigger = container.querySelector('button.agy-acp-model-trigger') as unknown as HTMLButtonElement
  await act(async () => { trigger.click(); await drain() })
  await act(async () => {
    (container.querySelector('button[data-pane-trigger="model"]') as unknown as HTMLButtonElement).click()
    await drain()
  })
  const search = container.querySelector('input[role="searchbox"].agy-acp-model-search') as unknown as HTMLInputElement
  assert.ok(search)
  const reactPropsKey = Object.keys(search).find((key) => key.startsWith('__reactProps'))
  assert.ok(reactPropsKey)
  await act(async () => {
    ;(search as unknown as Record<string, Record<string, (e: unknown) => void>>)[reactPropsKey]!.onChange!({
      target: { value: 'claude' },
      currentTarget: { value: 'claude' },
    })
    await drain()
  })
  assert.equal(container.querySelectorAll('button[data-model-id]').length, 2, 'search filters down to Claude models')

  // Switch to another unlocked AGY session s2.
  snap = { ...snap, sessionId: 's2' }
  await act(async () => {
    for (const fn of listeners) fn()
    root.render(React.createElement(AgyModelPicker, { sessionId: 's2', engine, t: (k: string) => k }))
    await drain()
  })
  assert.equal(container.querySelector('[data-agy-model-menu]'), null, 'menu closes on sessionId change')
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')

  // Reopen and drill into model pane: search query must be reset.
  await act(async () => { trigger.click(); await drain() })
  await act(async () => {
    (container.querySelector('button[data-pane-trigger="model"]') as unknown as HTMLButtonElement).click()
    await drain()
  })
  const reopenedSearch = container.querySelector('input[role="searchbox"].agy-acp-model-search') as unknown as HTMLInputElement
  assert.equal(reopenedSearch.value, '', 'search query is reset after session switch')
  assert.equal(container.querySelectorAll('button[data-model-id]').length, FULL_CATALOG.length)
})

/**
 * Real counterexample: during a main-view handoff the stock model seat was
 * still visible while this picker mounted from the raw projection, so both
 * selectors shared the composer. The picker must follow the very same session
 * view the badge and the shared engine attribute use.
 */
test('AgyModelPicker follows the unified session view instead of a raw AGY projection', async (t) => {
  const dom = createDomEnv()
  t.after(dom.cleanup)
  const { AgyModelPicker } = loadClientModule<{ AgyModelPicker: React.FC<Record<string, unknown>> }>(
    'src/client/features/model-selector/AgyModelPicker.tsx',
  )

  const snap: Record<string, unknown> = {
    sessionId: 'other-session',
    family: 'agy-acp',
    agySessionIds: new Set<string>(),
    sessionList: {
      byId: {
        s1: {
          id: 's1',
          blank: false,
          projectionValues: {
            agyAcpRuntime: {
              locked: true, family: 'dsh', lockedProvider: 'ocx-codex', lockedModel: 'gpt-6.2-sol',
              strictSingleModelLock: false, cordisEnabled: false,
            },
          },
        },
      },
    },
    status: { ...status, availableAgyModels: FULL_CATALOG },
  }
  const engine = { subscribe: () => () => {}, getSnapshot: () => snap }
  const runtime = {
    locked: true, family: 'agy-acp', lockedProvider: 'agy-acp', lockedModel: 'gemini-4-hydrogen',
    strictSingleModelLock: false, cordisEnabled: false,
  }
  const { container } = dom.mount(React.createElement(AgyModelPicker, {
    sessionId: 's1', engine, runtime, t: (k: string) => k,
  }))
  assert.equal(
    container.querySelector('.agy-acp-model-picker'),
    null,
    'a DSH session must not mount the AGY picker beside the stock DSH model seat',
  )
})
