/**
 * Workbench behavior: one session-bound snapshot owner, conversation switches
 * that never render the previous transcript, and status/artifact identity.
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
import type { AgyWorkbenchSnapshot } from '../../src/shared/workbench-contracts.ts'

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
    restore() {
      if (root) { const active = root; root = undefined; act(() => { active.unmount() }) }
      for (const [key, desc] of saved) {
        if (desc) Object.defineProperty(globalThis, key, desc)
        else Reflect.deleteProperty(globalThis, key)
      }
      win.close()
    },
  }
}

const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }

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

// The client sources use `.js` specifiers for their siblings, so they load
// through the same in-memory TS/TSX transpiler as the components.
const {
  buildWorkbenchArtifactUrl,
  normalizeStatusTone,
  statusLabelKey,
  workbenchSnapshotsEqual,
} = loadClientModule<{
  buildWorkbenchArtifactUrl: (sessionId: string | null | undefined, convId: string | null | undefined, artifact: unknown) => string | null
  normalizeStatusTone: (raw: string | null | undefined) => string
  statusLabelKey: (tone: string) => string
  workbenchSnapshotsEqual: (left: unknown, right: unknown) => boolean
}>('src/client/features/workbench/api.ts')

function snapshot(over: Partial<AgyWorkbenchSnapshot> = {}): AgyWorkbenchSnapshot {
  return {
    sessionId: 'sess-1',
    acpSessionId: 'acp-1',
    coordinatorConversationId: 'coord-1',
    mode: 'subagents',
    swarmTitle: 'ALPHA-SWARM',
    plan: null,
    members: [],
    board: [],
    subagents: [],
    updatedAt: 1,
    ...over,
  }
}

function artifact(name: string) {
  return { id: 'art-1', name, mimeType: 'image/png', path: name }
}

function subagent(over: Record<string, unknown> = {}) {
  return {
    id: 'sub-1',
    kind: 'subagent' as const,
    agentName: 'worker',
    title: 'Worker',
    status: 'in_progress' as const,
    conversationId: 'conv-A',
    startedAt: 1,
    completedAt: null,
    stepCount: 1,
    lastActivity: 'tick',
    error: null,
    artifacts: [artifact('shot.png')],
    ...over,
  }
}

test('peer status keeps unknown distinct from terminated', () => {
  assert.equal(normalizeStatusTone(undefined), 'unknown')
  assert.equal(normalizeStatusTone(''), 'unknown')
  assert.equal(normalizeStatusTone('unknown'), 'unknown')
  assert.equal(normalizeStatusTone('garbled'), 'unknown')
  assert.equal(normalizeStatusTone('terminated'), 'stopped')
  assert.equal(normalizeStatusTone('killed'), 'stopped')
  assert.equal(normalizeStatusTone('working'), 'running')
  assert.equal(statusLabelKey('unknown'), 'workbench.statusUnknown')
})

test('artifact URLs carry the owning session the host now requires', () => {
  const url = buildWorkbenchArtifactUrl('sess-1', 'conv-A', artifact('shot.png'))
  assert.ok(url)
  assert.match(url!, /sessionId=sess-1/)
  assert.match(url!, /convId=conv-A/)
  assert.match(url!, /file=shot\.png/)
  assert.equal(buildWorkbenchArtifactUrl(undefined, 'conv-A', artifact('shot.png')), null)
})

test('a same-length artifact refresh still invalidates the snapshot', () => {
  const left = snapshot({ subagents: [subagent()] })
  const same = snapshot({ subagents: [subagent()] })
  const changed = snapshot({ subagents: [subagent({ artifacts: [artifact('other.png')] })] })
  assert.equal(workbenchSnapshotsEqual(left, same), true)
  assert.equal(workbenchSnapshotsEqual(left, changed), false)
})

test('a same-length plan, thread, or member refresh still invalidates the snapshot', () => {
  const plan = (dependsOn: string[], threadTitle = 'Thread A') => ({
    goal: 'Ship Phase 7',
    tasks: [{ id: 't1', title: 'Task', status: 'pending', dependsOn }],
    threads: [{ id: 'th1', title: threadTitle, participants: ['worker-a'] }],
  })
  const member = (wakeMode: string | null) => ({
    name: 'worker-a',
    conversationId: 'conv-A',
    model: 'gemini-4',
    role: 'worker',
    state: 'working' as const,
    wakeMode,
  })
  assert.equal(workbenchSnapshotsEqual(snapshot({ plan: plan(['a']) }), snapshot({ plan: plan(['a']) })), true)
  assert.equal(workbenchSnapshotsEqual(snapshot({ plan: plan(['a']) }), snapshot({ plan: plan(['b']) })), false)
  assert.equal(workbenchSnapshotsEqual(snapshot({ plan: plan(['a'], 'A') }), snapshot({ plan: plan(['a'], 'B') })), false)
  assert.equal(workbenchSnapshotsEqual(snapshot({ members: [member(null)] }), snapshot({ members: [member('mentions')] })), false)
})

test('a same-length board or subagent refresh still invalidates the snapshot', () => {
  const board = (mentions?: string[]) => ({
    seq: 1,
    agent: 'coordinator',
    text: 'ping @worker-a',
    time: 't',
    ...(mentions ? { mentions } : {}),
  })
  // The board view renders a mention chip per name, so the mention list is a
  // rendered field even when the message count never changes.
  assert.equal(workbenchSnapshotsEqual(snapshot({ board: [board(['worker-a'])] }), snapshot({ board: [board(['worker-a'])] })), true)
  assert.equal(workbenchSnapshotsEqual(snapshot({ board: [board(['worker-a'])] }), snapshot({ board: [board(['worker-b'])] })), false)
  // A missing mention list and an empty one render the same chips: no change.
  assert.equal(workbenchSnapshotsEqual(snapshot({ board: [board()] }), snapshot({ board: [board([])] })), true)
  // The node label and the swarm-worker badge come from kind and agentName.
  assert.equal(workbenchSnapshotsEqual(snapshot({ subagents: [subagent()] }), snapshot({ subagents: [subagent({ kind: 'swarm-worker' })] })), false)
  assert.equal(workbenchSnapshotsEqual(snapshot({ subagents: [subagent()] }), snapshot({ subagents: [subagent({ agentName: 'other-worker' })] })), false)
})

type DrawerProps = {
  sessionId: string
  node: Record<string, unknown>
  visible: boolean
  onBack: () => void
  t: (key: string) => string
}

test('transcript clears on conversation switch, sends sessionId, and closes the lightbox on back', async () => {
  const { TranscriptDrawer } = loadClientModule<{ TranscriptDrawer: (props: DrawerProps) => React.ReactNode }>('src/client/features/workbench/TranscriptDrawer.tsx')
  const dom = installDom()
  let releaseB: ((value: unknown) => void) | undefined
  const net = stubFetch((url) => {
    const parsed = new URL(url, 'https://localhost')
    if (!parsed.pathname.endsWith('/workbench/transcript')) return { entries: [] }
    const convId = parsed.searchParams.get('convId')
    if (convId === 'conv-B') return new Promise(resolve => { releaseB = resolve })
    return { convId, entries: [{ index: 0, type: 'planner', text: 'ALPHA-ENTRY' }] }
  })
  const t = (key: string) => key
  let back = 0
  const nodeA = {
    key: 'conv:conv-A',
    kind: 'subagent',
    name: 'worker',
    title: 'Worker',
    role: null,
    model: null,
    statusTone: 'running',
    statusRaw: 'working',
    conversationId: 'conv-A',
    stepCount: 1,
    lastActivity: 'tick',
    error: null,
    artifacts: [artifact('shot.png')],
    wakeMode: null,
    waitSince: null,
    lastReadSeq: null,
    updatedAt: null,
  }
  const render = (node: Record<string, unknown>) => dom.mount(React.createElement(TranscriptDrawer, {
    sessionId: 'sess-1', node, visible: true, onBack: () => { back += 1 }, t,
  }))
  try {
    render(nodeA)
    await flush()
    assert.match(dom.container.textContent ?? '', /ALPHA-ENTRY/)
    assert.ok(net.calls[0]?.url.includes('sessionId=sess-1'))
    assert.ok(net.calls[0]?.url.includes('convId=conv-A'))
    const img = dom.container.querySelector('img.agy-wb-artifact-img')
    assert.ok(img?.getAttribute('src')?.includes('sessionId=sess-1'))

    const thumb = dom.container.querySelector('.agy-wb-artifact-thumb') as HTMLElement
    await act(async () => { thumb.click() })
    assert.ok(dom.container.querySelector('.agy-wb-lightbox'))
    await act(async () => { (dom.container.querySelector('.agy-wb-back-btn') as HTMLElement).click() })
    assert.equal(back, 1)
    assert.equal(dom.container.querySelector('.agy-wb-lightbox'), null, 'back dismisses the lightbox')

    render({ ...nodeA, conversationId: 'conv-B', stepCount: 2 })
    await flush()
    assert.doesNotMatch(dom.container.textContent ?? '', /ALPHA-ENTRY/, 'stale transcript must not survive a switch')
    releaseB?.({ entries: [] })
    await flush()
  } finally {
    net.restore()
    dom.restore()
  }
})

test('panel shares one snapshot owner and never shows the previous session after a switch', async () => {
  const { WorkbenchPanel } = loadClientModule<{ WorkbenchPanel: (props: Record<string, unknown>) => React.ReactNode }>('src/client/features/workbench/WorkbenchPanel.tsx')
  const dom = installDom()
  let releaseSecond: ((value: unknown) => void) | undefined
  const net = stubFetch((url) => {
    const parsed = new URL(url, 'https://localhost')
    const sessionId = parsed.searchParams.get('sessionId')
    if (sessionId === 'sess-2') return new Promise(resolve => { releaseSecond = resolve })
    return snapshot()
  })
  const engineSnapshot = {
    family: 'agy-acp',
    switching: false,
    cordisSaving: false,
    cordisError: false,
    configSaving: false,
    configError: false,
    agySessionIds: new Set<string>(),
    imageGenPluginEnabled: false,
    telemetryPluginEnabled: true,
    swarmPluginEnabled: true,
    forwardWorkspaceInstructions: false,
    status: { submodules: { swarmPluginEnabled: true } },
  }
  const engine = { subscribe: () => () => {}, getSnapshot: () => engineSnapshot }
  const t = (key: string) => key
  try {
    dom.mount(React.createElement(WorkbenchPanel, { sessionId: 'sess-1', visible: true, engine, t }))
    await flush()
    assert.match(dom.container.textContent ?? '', /ALPHA-SWARM/)
    assert.equal(net.calls.length, 1, 'panel alone owns a single poll')
    assert.ok(net.calls[0]?.url.includes('sessionId=sess-1'))

    dom.mount(React.createElement(WorkbenchPanel, { sessionId: 'sess-2', visible: true, engine, t }))
    await flush()
    assert.doesNotMatch(dom.container.textContent ?? '', /ALPHA-SWARM/, 'previous session snapshot is not reused')
    releaseSecond?.(snapshot({ sessionId: 'sess-2', swarmTitle: 'BETA-SWARM' }))
    await flush()
    assert.match(dom.container.textContent ?? '', /BETA-SWARM/)
} finally {
  net.restore()
  dom.restore()
}
})

test('a superseded workbench response never overwrites the newer snapshot', async () => {
  const { WorkbenchPanel } = loadClientModule<{ WorkbenchPanel: (props: Record<string, unknown>) => React.ReactNode }>('src/client/features/workbench/WorkbenchPanel.tsx')
  const dom = installDom()
  let releaseFirst: ((value: unknown) => void) | undefined
  let call = 0
  const net = stubFetch(() => {
    call += 1
    if (call === 1) return new Promise(resolve => { releaseFirst = resolve })
    return snapshot({ swarmTitle: 'BETA-SWARM' })
  })
  const engineSnapshot = {
    family: 'agy-acp', switching: false, cordisSaving: false, cordisError: false,
    configSaving: false, configError: false, agySessionIds: new Set<string>(),
    imageGenPluginEnabled: false, telemetryPluginEnabled: true, swarmPluginEnabled: true,
    forwardWorkspaceInstructions: false, status: { submodules: { swarmPluginEnabled: true } },
  }
  const engine = { subscribe: () => () => {}, getSnapshot: () => engineSnapshot }
  const t = (key: string) => key
  let refresh: (() => void) | undefined
  try {
    dom.mount(React.createElement(WorkbenchPanel, {
      sessionId: 'sess-1', visible: true, engine, t,
      bindRefresh: (fn: () => void) => { refresh = fn; return () => {} },
    }))
    await flush()
    assert.equal(net.calls.length, 1)
    refresh?.()
    await flush()
    assert.equal(net.calls.length, 2)
    assert.match(dom.container.textContent ?? '', /BETA-SWARM/)
    // The first (superseded) response arrives late and must be dropped.
    releaseFirst?.(snapshot({ swarmTitle: 'ALPHA-SWARM' }))
    await flush()
    assert.doesNotMatch(dom.container.textContent ?? '', /ALPHA-SWARM/)
    assert.match(dom.container.textContent ?? '', /BETA-SWARM/)
  } finally {
    net.restore()
    dom.restore()
  }
})

test('artifact URLs append sessionId when rawUri targets workbench artifact path without sessionId', () => {
  const missingSession = buildWorkbenchArtifactUrl('sess-1', 'conv-A', {
    id: 'art-1',
    name: 'shot.png',
    mimeType: 'image/png',
    uri: '/api/agy-acp/workbench/artifact?convId=conv-A&file=shot.png',
  })
  assert.ok(missingSession)
  const parsed = new URL(missingSession!, 'http://localhost')
  assert.equal(parsed.pathname, '/api/agy-acp/workbench/artifact')
  assert.equal(parsed.searchParams.get('sessionId'), 'sess-1')
  assert.equal(parsed.searchParams.get('convId'), 'conv-A')
  assert.equal(parsed.searchParams.get('file'), 'shot.png')

  // Existing sessionId is preserved as-is.
  const preserved = buildWorkbenchArtifactUrl('sess-2', 'conv-A', {
    id: 'art-1',
    name: 'shot.png',
    mimeType: 'image/png',
    uri: '/api/agy-acp/workbench/artifact?sessionId=sess-orig&convId=conv-A&file=shot.png',
  })
  assert.equal(new URL(preserved!, 'http://localhost').searchParams.get('sessionId'), 'sess-orig')
})

test('workbench feed schedules next poll only after settle and pauses while document is hidden', async () => {
  const { useWorkbenchFeed } = loadClientModule<{
    useWorkbenchFeed: (sessionId: string | undefined, polling: boolean, enabled?: boolean) => { loaded: boolean }
  }>('src/client/features/workbench/feed.ts')
  const dom = installDom()
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  const scheduled = new Map<number, { fn: () => void; ms: number }>()
  let nextTimerId = 1
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    // Let flush()'s 0ms timers run immediately via realSetTimeout.
    if (!ms || ms < 100) return realSetTimeout(fn, ms)
    const id = nextTimerId++
    scheduled.set(id, { fn, ms })
    return id
  }) as unknown as typeof setTimeout
  globalThis.clearTimeout = ((id: number) => {
    if (scheduled.has(id)) scheduled.delete(id)
    else realClearTimeout(id)
  }) as unknown as typeof clearTimeout

  let releaseSlow: ((value: unknown) => void) | undefined
  let callIndex = 0
  const net = stubFetch(() => {
    callIndex += 1
    if (callIndex === 1) return new Promise(resolve => { releaseSlow = resolve })
    return snapshot({ swarmTitle: `SWARM-${callIndex}` })
  })

  function FeedProbe() {
    useWorkbenchFeed('sess-poll', true, true)
    return React.createElement('div')
  }

  let hidden = false
  Object.defineProperty(dom.win.document, 'hidden', { configurable: true, get: () => hidden })

  try {
    dom.mount(React.createElement(FeedProbe))
    await flush()
    assert.equal(net.calls.length, 1)
    // While the slow request is in flight, no poll timer is scheduled (prevents self-cancel storm).
    assert.equal(scheduled.size, 0)
    assert.equal(net.calls[0]?.signal?.aborted, false)

    // Once the slow request settles, exactly one post-settle timeout is scheduled.
    releaseSlow?.(snapshot({ swarmTitle: 'SWARM-1' }))
    await flush()
    assert.equal(scheduled.size, 1)

    // Hiding the document clears the pending timer and pauses polling.
    hidden = true
    dom.win.document.dispatchEvent(new dom.win.Event('visibilitychange'))
    assert.equal(scheduled.size, 0)

    // Becoming visible again triggers an immediate refresh and reschedules after settle.
    hidden = false
    dom.win.document.dispatchEvent(new dom.win.Event('visibilitychange'))
    await flush()
    assert.equal(net.calls.length, 2)
    assert.equal(scheduled.size, 1)
  } finally {
    globalThis.setTimeout = realSetTimeout
    globalThis.clearTimeout = realClearTimeout
    net.restore()
    dom.restore()
  }
})
