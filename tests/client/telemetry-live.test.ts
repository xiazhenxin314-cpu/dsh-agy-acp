/**
 * Live telemetry behavior: a stable keyed subscription, one refcounted poll
 * per session, and cache teardown only when the last consumer unmounts.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Window } from 'happy-dom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import ts from 'typescript'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const baseRequire = createRequire(import.meta.url)

function loadClientModule<T>(relPath: string): T {
  const cache = new Map<string, { exports: unknown }>()
  const resolvePath = (fromFile: string, spec: string): string => {
    if (!spec.startsWith('.')) return spec
    const raw = resolve(dirname(fromFile), spec)
    for (const candidate of [raw, raw.replace(/\.js$/, '.ts'), raw.replace(/\.js$/, '.tsx'), `${raw}.ts`, `${raw}.tsx`]) {
      try { readFileSync(candidate, 'utf8'); return candidate } catch { /* next */ }
    }
    return raw
  }
  const loadFile = (absPath: string): unknown => {
    const hit = cache.get(absPath)
    if (hit) return hit.exports
    const source = readFileSync(absPath, 'utf8')
    const { outputText } = ts.transpileModule(source, {
      fileName: absPath,
      compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    })
    const mod = { exports: {} as unknown }
    cache.set(absPath, mod)
    const localRequire = (spec: string) => (spec.startsWith('.') ? loadFile(resolvePath(absPath, spec)) : baseRequire(spec))
    new Function('require', 'module', 'exports', outputText)(localRequire, mod, mod.exports)
    return mod.exports
  }
  return loadFile(resolve(repoRoot, relPath)) as T
}

function installDom() {
  const win = new Window({ url: 'https://localhost:3080/' })
  const saved = new Map<string, PropertyDescriptor | undefined>()
  const keys = ['IS_REACT_ACT_ENVIRONMENT', 'window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent', 'KeyboardEvent', 'CustomEvent'] as const
  for (const key of keys) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    const value = key === 'IS_REACT_ACT_ENVIRONMENT' ? true : key === 'window' ? win : key === 'document' ? win.document : (win as unknown as Record<string, unknown>)[key]
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  }
  const container = win.document.createElement('div')
  win.document.body.appendChild(container)
  let root: Root | undefined
  return {
    win,
    container,
    mount(node: React.ReactNode) {
      if (!root) root = createRoot(container as unknown as Element)
      act(() => { root!.render(node) })
    },
    unmount() {
      if (!root) return
      const active = root
      root = undefined
      act(() => { active.unmount() })
    },
    restore() {
      for (const [key, desc] of saved) {
        if (desc) Object.defineProperty(globalThis, key, desc)
        else Reflect.deleteProperty(globalThis, key)
      }
      win.close()
    },
  }
}

function installFakeInterval() {
  const realSet = globalThis.setInterval
  const realClear = globalThis.clearInterval
  let now = 0
  let nextId = 1
  const tasks = new Map<number, { fn: () => void; interval: number; next: number }>()
  const fakeSet = ((fn: () => void, ms: number) => {
    const id = nextId++
    tasks.set(id, { fn, interval: ms, next: now + ms })
    return id
  }) as unknown as typeof setInterval
  const fakeClear = ((id: number) => { tasks.delete(id) }) as unknown as typeof clearInterval
  globalThis.setInterval = fakeSet
  globalThis.clearInterval = fakeClear
  return {
    tasks,
    tick(ms = 1500) {
      now += ms
      for (const [, task] of [...tasks]) {
        if (task.next <= now) { task.next = now + task.interval; task.fn() }
      }
    },
    restore() { globalThis.setInterval = realSet; globalThis.clearInterval = realClear },
  }
}

const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }
type TelemetryView = { readonly totalTokens?: number } | undefined
type TelemetryHook = (sessionId: string, projected: unknown, running: boolean, enabled: boolean) => TelemetryView

const { useAgyTelemetry } = loadClientModule<{ useAgyTelemetry: TelemetryHook }>('src/client/features/telemetry/TelemetryPopover.tsx')

function Probe({ sessionId, running }: { readonly sessionId: string; readonly running: boolean }) {
  const telemetry = useAgyTelemetry(sessionId, undefined, running, true)
  return React.createElement('div', { 'data-total': String(telemetry?.totalTokens ?? -1) })
}

function stubFetch(handler: (url: string, signal?: AbortSignal) => unknown) {
  const calls: Array<{ url: string; signal?: AbortSignal }> = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: unknown, init?: { signal?: AbortSignal }) => {
    const url = String(input)
    calls.push({ url, signal: init?.signal })
    const payload = await handler(url, init?.signal)
    if (payload instanceof Error) throw payload
    return { ok: true, status: 200, json: async () => payload }
  }) as unknown as typeof fetch
  return { calls, restore() { globalThis.fetch = original } }
}

test('telemetry keeps one keyed subscription and poll across re-renders, then tears down on unmount', async () => {
  const dom = installDom()
  const timer = installFakeInterval()
  let total = 0
  const net = stubFetch(() => ({ totalTokens: (total += 1) }))
  try {
    dom.mount(React.createElement(Probe, { sessionId: 'sess-1', running: true }))
    await flush()
    assert.equal(net.calls.length, 1)
    assert.equal(dom.container.querySelector('[data-total]')?.getAttribute('data-total'), '1')

    // Three re-renders with identical props: the keyed subscribe/getSnapshot
    // pair must not resubscribe or drop the cache entry.
    for (let i = 0; i < 3; i += 1) {
      dom.mount(React.createElement(Probe, { sessionId: 'sess-1', running: true }))
      await flush()
    }
    assert.equal(net.calls.length, 1)
    assert.equal(timer.tasks.size, 1, 'polling must survive renders')

    timer.tick()
    await flush()
    assert.equal(net.calls.length, 2)
    assert.equal(dom.container.querySelector('[data-total]')?.getAttribute('data-total'), '2')

    timer.tick()
    await flush()
    assert.equal(net.calls.length, 3)
    assert.equal(dom.container.querySelector('[data-total]')?.getAttribute('data-total'), '3')

    dom.unmount()
    assert.equal(timer.tasks.size, 0, 'unmount stops polling')
    dom.mount(React.createElement(Probe, { sessionId: 'sess-1', running: true }))
    await flush()
    assert.equal(net.calls.length, 4, 'the entry is evicted on unmount, so a remount refetches')
  } finally {
    net.restore()
    timer.restore()
    dom.restore()
  }
})

test('two dock consumers share one poll and one request', async () => {
  const dom = installDom()
  const timer = installFakeInterval()
  const net = stubFetch(() => ({ totalTokens: 7 }))
  try {
    dom.mount(React.createElement(React.Fragment, null,
      React.createElement(Probe, { sessionId: 'sess-2', running: true }),
      React.createElement(Probe, { sessionId: 'sess-2', running: true }),
    ))
    await flush()
    assert.equal(net.calls.length, 1, 'the shared entry dedupes the concurrent read')
    assert.equal(timer.tasks.size, 1, 'both consumers share one interval')
    timer.tick()
    await flush()
    assert.equal(net.calls.length, 2)
  } finally {
    net.restore()
    timer.restore()
    dom.restore()
  }
})

test('unmount aborts an in-flight live poll', async () => {
  const dom = installDom()
  const timer = installFakeInterval()
  let block = false
  let release: ((value: unknown) => void) | undefined
  const net = stubFetch(() => {
    if (!block) return { totalTokens: 1 }
    return new Promise(resolve => { release = resolve })
  })
  try {
    dom.mount(React.createElement(Probe, { sessionId: 'sess-3', running: true }))
    await flush()
    assert.equal(net.calls.length, 1)
    block = true
    timer.tick()
    await flush()
    assert.equal(net.calls.length, 2)
    dom.unmount()
    assert.equal(net.calls[1]?.signal?.aborted, true)
    release?.({ totalTokens: 2 })
    await flush()
  } finally {
    net.restore()
    timer.restore()
    dom.restore()
  }
})

test('telemetry skips subscriber notifications when polled snapshot is unchanged and pauses when document is hidden', async () => {
  const dom = installDom()
  const timer = installFakeInterval()
  let renders = 0
  let totalTokens = 42
  const net = stubFetch(() => ({
    totalTokens,
    inputTokens: 30,
    outputTokens: 12,
    turns: 1,
    steps: 2,
    llmMs: 500,
    ttftMs: 100,
    ttftSteps: 1,
    decodeMs: 400,
    decodeOutputTokens: 12,
    cachedReadTokens: 0,
    cachedWriteTokens: 0,
    thoughtTokens: 0,
    contextUsed: 42,
    contextSize: 1000,
    lastUpdatedAt: 1000,
    turnUsageByTurn: {},
  }))

  function CountingProbe() {
    renders += 1
    const telemetry = useAgyTelemetry('sess-stable', undefined, true, true)
    return React.createElement('div', { 'data-total': String(telemetry?.totalTokens ?? -1) })
  }

  let hidden = false
  Object.defineProperty(dom.win.document, 'hidden', { configurable: true, get: () => hidden })

  try {
    dom.mount(React.createElement(CountingProbe))
    await flush()
    assert.equal(net.calls.length, 1)
    const rendersAfterInitial = renders

    // Unchanged poll payloads must not re-render subscribers.
    timer.tick()
    await flush()
    timer.tick()
    await flush()
    assert.equal(net.calls.length, 3)
    assert.equal(renders, rendersAfterInitial)

    // Changing a field must notify subscribers.
    totalTokens = 99
    timer.tick()
    await flush()
    assert.equal(net.calls.length, 4)
    assert.equal(renders, rendersAfterInitial + 1)
    assert.equal(dom.container.querySelector('[data-total]')?.getAttribute('data-total'), '99')

    // Hiding the document pauses the polling timer.
    hidden = true
    dom.win.document.dispatchEvent(new dom.win.Event('visibilitychange'))
    assert.equal(timer.tasks.size, 0)
    timer.tick()
    await flush()
    assert.equal(net.calls.length, 4)

    // Showing the document resumes polling and triggers an immediate refresh.
    hidden = false
    dom.win.document.dispatchEvent(new dom.win.Event('visibilitychange'))
    await flush()
    assert.equal(timer.tasks.size, 1)
    assert.equal(net.calls.length, 5)
  } finally {
    net.restore()
    timer.restore()
    dom.restore()
  }
})
