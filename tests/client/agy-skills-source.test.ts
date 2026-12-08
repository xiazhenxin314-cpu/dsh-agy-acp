/**
 * Client unit & bundle integration tests for the independent AGY `/` skill source,
 * automatic refresh on Turn 1 lock / engine switch / cooldown revalidation,
 * stock `ui-skill` gate across mount orders, and built bundle wiring.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { setImmediate as drain } from 'node:timers/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { createFixture, createNavigation, status } from './bundle-fixture.ts'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const requireFromRepo = createRequire(`${REPO}/package.json`)
const ts = requireFromRepo('typescript') as typeof import('typescript')
const cache = new Map<string, unknown>()

function resolveLocal(fromFile: string, specifier: string): string {
  if (!specifier.startsWith('.')) return specifier
  const raw = resolve(dirname(fromFile), specifier)
  for (const candidate of [raw, raw.replace(/\.js$/, '.ts'), raw.replace(/\.js$/, '.tsx'), `${raw}.ts`, `${raw}.tsx`]) {
    try { readFileSync(candidate, 'utf8'); return candidate } catch { /* next */ }
  }
  return raw
}

function loadModule(relPath: string): any {
  const loadFile = (absPath: string): any => {
    if (cache.has(absPath)) return cache.get(absPath)
    const output = ts.transpileModule(readFileSync(absPath, 'utf8'), {
      fileName: absPath,
      compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    }).outputText
    const mod = { exports: {} as any }
    cache.set(absPath, mod.exports)
    const localRequire = (specifier: string) => specifier.startsWith('.')
      ? loadFile(resolveLocal(absPath, specifier))
      : requireFromRepo(specifier)
    new Function('require', 'module', 'exports', output)(localRequire, mod, mod.exports)
    return mod.exports
  }
  return loadFile(resolve(REPO, relPath))
}

const { filterAgySkillNames } = loadModule('src/client/features/agy-skills/search.ts')
const { AgySkillStore } = loadModule('src/client/features/agy-skills/store.ts')
const { createAgySkillSource } = loadModule('src/client/features/agy-skills/source.ts')
const { installUiSkillGate } = loadModule('src/client/features/agy-skills/ui-skill-gate.ts')

const builtClientCode = readFileSync(resolve(REPO, 'lib/client.js'), 'utf8')

function createFakeInputTriggers() {
  const sources: any[] = []
  return {
    live: { sources },
    registerSource(src: any) {
      sources.push(src)
      return () => {
        const idx = sources.indexOf(src)
        if (idx >= 0) sources.splice(idx, 1)
      }
    },
  }
}

function createFakeEngine(initialFamily: 'dsh' | 'agy-acp' = 'dsh') {
  const views = new Map<string, { family: 'dsh' | 'agy-acp'; locked: boolean; optimistic: boolean }>()
  const listeners = new Set<() => void>()
  let activeId: string | undefined = 's1'
  return {
    setView(id: string, next: { family: 'dsh' | 'agy-acp'; locked?: boolean; optimistic?: boolean }) {
      views.set(id, { family: next.family, locked: next.locked ?? false, optimistic: next.optimistic ?? false })
      for (const fn of [...listeners]) fn()
    },
    setActive(id: string | undefined) {
      activeId = id
      for (const fn of [...listeners]) fn()
    },
    viewOf(id?: string) {
      const target = id ?? activeId
      return (target && views.get(target)) ?? { family: initialFamily, locked: false, optimistic: false }
    },
    getSnapshot() { return { sessionId: activeId } },
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
  }
}

test('filterAgySkillNames ranks prefix > substring > word-start subsequence and preserves order on ties', () => {
  const cmds = [
    { name: 'egm-review-loop', description: 'Loop' },
    { name: 'egm-review', description: 'Review' },
    { name: 'my-egm-helper', description: 'Helper' },
    { name: 'grill-me', description: 'Interview' },
  ]
  assert.deepEqual(filterAgySkillNames(cmds, '').map((c: any) => c.name), [
    'egm-review-loop', 'egm-review', 'my-egm-helper', 'grill-me',
  ])
  assert.deepEqual(filterAgySkillNames(cmds, 'egm').map((c: any) => c.name), [
    'egm-review-loop', 'egm-review', 'my-egm-helper',
  ])
  assert.deepEqual(filterAgySkillNames(cmds, 'egmr').map((c: any) => c.name), [
    'egm-review-loop', 'egm-review', 'my-egm-helper',
  ])
  assert.deepEqual(filterAgySkillNames(cmds, 'emrl').map((c: any) => c.name), [
    'egm-review-loop',
  ])
  assert.deepEqual(filterAgySkillNames(cmds, 'review loop').map((c: any) => c.name), [
    'egm-review-loop',
  ])
})

test('AgySkillStore refreshes automatically on Turn 1 lock, cooldown revalidation, engine rollback, and AbortSignal', async () => {
  const prevFetch = globalThis.fetch
  const engine = createFakeEngine('dsh')
  engine.setView('s1', { family: 'agy-acp', locked: false, optimistic: false })
  let clock = 10_000
  let serverRev = 1
  let serverSkills = [{ name: 'grill-me', description: 'Interview' }]
  let failHttp = false
  let fetchCount = 0

  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    fetchCount += 1
    if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    if (failHttp) return { ok: false, status: 403, json: async () => ({}) } as any
    return {
      ok: true,
      status: 200,
      json: async () => ({
        sessionId: 's1',
        acpSessionId: null,
        commands: [{ name: 'plan', description: 'DSH' }, ...serverSkills],
        skills: serverSkills,
        commandsRevision: serverRev,
        mode: 'default',
        availableModes: ['default', 'accept-edits', 'plan'],
      }),
    } as any
  }) as typeof fetch

  try {
    const store = new AgySkillStore({ engine: engine as any, cooldownMs: 2_000, now: () => clock })
    const source = createAgySkillSource({
      store,
      isSubagent: (id: string) => id === 'sub-1',
      getSectionTitle: () => 'Antigravity 技能',
    })

    let lexiconNotifies = 0
    const unsub = source.subscribeLexicon({ sessionId: 's1' }, () => { lexiconNotifies += 1 })

    // Subagent sessions stay empty/inert.
    assert.deepEqual(await source.candidates({ sessionId: 'sub-1' }, { query: '', signal: new AbortController().signal }), [])
    assert.equal(source.lexicon({ sessionId: 'sub-1' }), undefined)

    // Warm loads initial AGY skills and fires lexicon notification once.
    source.warm({ sessionId: 's1' })
    await drain()
    assert.equal(fetchCount, 1)
    assert.equal(lexiconNotifies, 1)
    assert.deepEqual(source.lexicon({ sessionId: 's1' }), ['grill-me'])

    // Typing within cooldown hits local cache (0 extra requests).
    const c1 = await source.candidates({ sessionId: 's1' }, { query: 'gr', signal: new AbortController().signal })
    assert.deepEqual(c1.map((x: any) => ({ name: x.name, section: x.section })), [{ name: 'grill-me', section: 'Antigravity 技能' }])
    assert.equal(fetchCount, 1)

    // Caller abort exits early without throwing.
    const aborted = new AbortController()
    aborted.abort()
    assert.deepEqual(await source.candidates({ sessionId: 's1' }, { query: '', signal: aborted.signal }), [])

    // Turn 1 locks session -> force revalidation picks up newly available egm-review automatically.
    serverRev = 2
    serverSkills = [{ name: 'grill-me', description: 'Interview' }, { name: 'egm-review', description: 'EGM review' }]
    engine.setView('s1', { family: 'agy-acp', locked: true, optimistic: false })
    await drain()
    assert.equal(fetchCount, 2)
    assert.equal(lexiconNotifies, 2)
    assert.deepEqual(source.lexicon({ sessionId: 's1' }), ['grill-me', 'egm-review'])

    // Reopening menu after cooldown with unchanged server data makes 1 background check and zero spurious lexicon notifies.
    clock += 3_000
    const c2 = await source.candidates({ sessionId: 's1' }, { query: '', signal: new AbortController().signal })
    await drain()
    assert.equal(fetchCount, 3)
    assert.equal(c2.length, 2)
    assert.equal(lexiconNotifies, 2)

    // Hot-install new skill on disk -> after cooldown, opening menu picks it up automatically.
    clock += 3_000
    serverRev = 3
    serverSkills = [...serverSkills, { name: 'egm-draft', description: 'Draft design' }]
    await source.candidates({ sessionId: 's1' }, { query: '', signal: new AbortController().signal })
    await drain()
    assert.equal(fetchCount, 4)
    assert.equal(lexiconNotifies, 3)
    assert.deepEqual(source.lexicon({ sessionId: 's1' }), ['grill-me', 'egm-review', 'egm-draft'])

    // Switching/rolling back to DSH immediately clears AGY lexicon and notifies controller.
    engine.setView('s1', { family: 'dsh', locked: false, optimistic: false })
    assert.equal(lexiconNotifies, 4)
    assert.equal(source.lexicon({ sessionId: 's1' }), undefined)
    assert.deepEqual(await source.candidates({ sessionId: 's1' }, { query: '', signal: new AbortController().signal }), [])

    // Switching back to AGY when HTTP fails degrades cleanly to cached skills and honors error cooldown.
    failHttp = true
    clock += 3_000
    const failsBefore = fetchCount
    engine.setView('s1', { family: 'agy-acp', locked: false, optimistic: false })
    await source.candidates({ sessionId: 's1' }, { query: '', signal: new AbortController().signal })
    await drain()
    const failsAfterFirst = fetchCount
    assert.ok(failsAfterFirst >= failsBefore + 1)
    // Subsequent keystroke inside cooldown after HTTP failure does not hammer fetch.
    await source.candidates({ sessionId: 's1' }, { query: 'eg', signal: new AbortController().signal })
    assert.equal(fetchCount, failsAfterFirst)
    assert.deepEqual(source.lexicon({ sessionId: 's1' }), ['grill-me', 'egm-review', 'egm-draft'])
    assert.deepEqual(source.onPick({ candidate: { name: 'egm-review' } }), { text: '/egm-review ' })

    // Bounded session cache evicts oldest idle entries past 64 sessions.
    failHttp = false
    clock += 10_000
    for (let i = 0; i < 72; i += 1) {
      const idleId = `idle-${i}`
      engine.setView(idleId, { family: 'agy-acp', locked: false, optimistic: false })
      await source.candidates({ sessionId: idleId }, { query: '', signal: new AbortController().signal })
    }
    assert.ok((store as any).entries.size <= 64)
    assert.ok((store as any).lastViews.size <= 64)

    unsub()
    store.dispose()
  } finally {
    globalThis.fetch = prevFetch
  }
})

test('AgySkillStore forces authoritative revalidation when optimistic state settles during an in-flight fetch', async () => {
  const prevFetch = globalThis.fetch
  const engine = createFakeEngine('dsh')
  engine.setView('s-opt', { family: 'agy-acp', locked: false, optimistic: true })
  const calls: number[] = []
  let releaseStale!: () => void
  const staleGate = new Promise<void>((resolve) => { releaseStale = resolve })

  globalThis.fetch = (async () => {
    const idx = calls.length + 1
    calls.push(idx)
    if (idx === 1) {
      await staleGate
      return {
        ok: true,
        status: 200,
        json: async () => ({
          sessionId: 's-opt',
          acpSessionId: null,
          commands: [],
          skills: [],
          commandsRevision: 1,
          mode: 'default',
          availableModes: ['default'],
        }),
      } as any
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        sessionId: 's-opt',
        acpSessionId: null,
        commands: [{ name: 'egm-design', description: 'Design review' }],
        skills: [{ name: 'egm-design', description: 'Design review' }],
        commandsRevision: 2,
        mode: 'default',
        availableModes: ['default'],
      }),
    } as any
  }) as typeof fetch

  let leftAgyCount = 0
  try {
    const store = new AgySkillStore({
      engine: engine as any,
      onLeaveAgySession: () => { leftAgyCount += 1 },
    })
    const stalePromise = store.fetchForSession('s-opt')
    await drain()
    assert.equal(calls.length, 1)

    // Switch settles while GET #1 is still in flight -> forced fetch #2 supersedes #1.
    engine.setView('s-opt', { family: 'agy-acp', locked: false, optimistic: false })
    await drain()
    assert.equal(calls.length, 2)

    // Resolving stale GET #1 afterwards must not overwrite authoritative skills from GET #2.
    releaseStale()
    await stalePromise
    await drain()
    assert.deepEqual(store.lexicon('s-opt'), ['egm-design'])

    // Leaving AGY fires onLeaveAgySession once.
    engine.setView('s-opt', { family: 'dsh', locked: false, optimistic: false })
    assert.equal(leftAgyCount, 1)
    store.dispose()
  } finally {
    globalThis.fetch = prevFetch
  }
})

test('installUiSkillGate masks stock ui-skill (including warm) across Cordis proxies and restores descriptors cleanly', async () => {
  const inputTriggers = createFakeInputTriggers()
  let agyActive = false
  let openCalls = 0
  let warmCalls = 0
  const stockSkillSource = {
    trigger: '/' as const,
    name: 'skill',
    warm() { warmCalls += 1 },
    async candidates() { return [{ name: 'dsh-secret-skill', description: 'From $DSH_HOME/skills' }] },
    lexicon() { return ['dsh-secret-skill'] },
    openReference() { openCalls += 1; return true },
    onPick({ candidate }: any) { return { text: `/${candidate.name} ` } },
  }
  const origCandidatesDesc = Object.getOwnPropertyDescriptor(stockSkillSource, 'candidates')
  const origWarmDesc = Object.getOwnPropertyDescriptor(stockSkillSource, 'warm')
  const unrelatedSource = {
    trigger: '/' as const,
    name: 'command',
    async candidates() { return [{ name: 'plan', description: 'Plan' }] },
    onPick() { return { text: '/plan ' } },
  }

  // Case 1: stock ui-skill registered BEFORE gate.
  inputTriggers.registerSource(stockSkillSource)
  inputTriggers.registerSource(unrelatedSource)
  const gate1 = installUiSkillGate(inputTriggers as any, (id: string) => agyActive && id === 's1')

  agyActive = true
  stockSkillSource.warm({ sessionId: 's1' } as any)
  assert.equal(warmCalls, 0)
  assert.deepEqual(await stockSkillSource.candidates({ sessionId: 's1' } as any, {} as any), [])
  assert.equal(stockSkillSource.lexicon({ sessionId: 's1' } as any), undefined)
  assert.equal(stockSkillSource.openReference({ sessionId: 's1' } as any, { ref: '/dsh-secret-skill' } as any), false)
  assert.equal(openCalls, 0)
  // Unrelated source and non-AGY session stay untouched.
  stockSkillSource.warm({ sessionId: 's2' } as any)
  assert.equal(warmCalls, 1)
  assert.deepEqual((await stockSkillSource.candidates({ sessionId: 's2' } as any, {} as any)).map((c: any) => c.name), ['dsh-secret-skill'])
  assert.deepEqual((await unrelatedSource.candidates({ sessionId: 's1' } as any, {} as any)).map((c: any) => c.name), ['plan'])

  // Switching s1 back to DSH wakes stock warm without poison.
  agyActive = false
  gate1.warmStockIfNonAgy('s1')
  assert.equal(warmCalls, 2)

  gate1.dispose()
  assert.deepEqual(Object.getOwnPropertyDescriptor(stockSkillSource, 'candidates'), origCandidatesDesc)
  assert.deepEqual(Object.getOwnPropertyDescriptor(stockSkillSource, 'warm'), origWarmDesc)
  assert.deepEqual((await stockSkillSource.candidates({ sessionId: 's1' } as any, {} as any)).map((c: any) => c.name), ['dsh-secret-skill'])

  // Case 2: Cordis-proxied InputTriggerService (fresh shadow method per get) + controllers recomputation.
  class ProtoInputTriggers {
    readonly live: { sources: any[]; controllers: { values: Set<any> } }
    constructor(controllers: Set<any>) {
      this.live = { sources: [], controllers: { values: controllers } }
    }
    registerSource(src: any) {
      this.live.sources.push(src)
      return () => {
        const idx = this.live.sources.indexOf(src)
        if (idx >= 0) this.live.sources.splice(idx, 1)
      }
    }
  }
  let lexiconRefreshes = 0
  let menuRefreshes = 0
  const fakeCtrl = {
    deps: { sessionId: 's-late' },
    refreshLexicon() { lexiconRefreshes += 1 },
    refreshOpenMenu() { menuRefreshes += 1 },
  }
  const rawSvc = new ProtoInputTriggers(new Set([fakeCtrl]))
  const CORDIS_ORIG = Symbol.for('cordis.original')
  const proxiedSvc = new Proxy(rawSvc, {
    get(target, prop, receiver) {
      if (prop === CORDIS_ORIG) return target
      const val = Reflect.get(target, prop, receiver)
      if (typeof val === 'function') {
        return (...args: any[]) => Reflect.apply(val, target, args)
      }
      return val
    },
  })

  const gate2 = installUiSkillGate(proxiedSvc as any, () => true)
  assert.equal(lexiconRefreshes, 1)
  assert.equal(menuRefreshes, 1)

  const lateSkill = { ...stockSkillSource }
  proxiedSvc.registerSource(lateSkill)
  lateSkill.warm({ sessionId: 's-late' } as any)
  assert.equal(warmCalls, 2)
  assert.deepEqual(await lateSkill.candidates({ sessionId: 's-late' } as any, {} as any), [])
  assert.equal(lateSkill.lexicon({ sessionId: 's-late' } as any), undefined)

  gate2.dispose()
  // Own wrapper property on rawSvc was deleted cleanly so prototype method is restored,
  // and teardown recomputed controllers (after rewarming non-closed sessions).
  assert.equal(Object.getOwnPropertyDescriptor(rawSvc, 'registerSource'), undefined)
  assert.equal(typeof rawSvc.registerSource, 'function')
  assert.equal(lexiconRefreshes, 2)
  assert.equal(menuRefreshes, 2)
  assert.deepEqual((await lateSkill.candidates({ sessionId: 's-late' } as any, {} as any)).map((c: any) => c.name), ['dsh-secret-skill'])
})

test('built client bundle wires agy-skill source across blank-engine-carry and switch rollback without touching slash.menu', async () => {
  const { list, services, sourceProjection } = createNavigation(false)
  const inputTriggers = createFakeInputTriggers()
  const stockSkillSource = {
    trigger: '/' as const,
    name: 'skill',
    async candidates() { return [{ name: 'dsh-only', description: 'DSH' }] },
    lexicon() { return ['dsh-only'] },
    onPick() { return { text: '/dsh-only ' } },
  }
  inputTriggers.registerSource(stockSkillSource)

  const customFetch = async (path: string, init: { method?: string; signal: AbortSignal; body?: string }) => {
    if (path === '/api/agy-acp/status') {
      return { ok: true, status: 200, json: async () => status }
    }
    if (path === '/api/agy-acp/session-engine' && init.method === 'POST') {
      const body = JSON.parse(init.body ?? '{}')
      return { ok: true, status: 200, json: async () => ({ ok: true, model: body.model }) }
    }
    if (path.startsWith('/api/agy-acp/commands')) {
      const sid = new URL(path, 'http://localhost').searchParams.get('sessionId') ?? 'source'
      return {
        ok: true,
        status: 200,
        json: async () => ({
          sessionId: sid,
          acpSessionId: null,
          commands: [{ name: 'plan', description: 'DSH' }, { name: 'egm-review', description: 'EGM review' }],
          skills: [{ name: 'egm-review', description: 'EGM review' }],
          commandsRevision: 5,
          mode: 'default',
          availableModes: ['default', 'accept-edits', 'plan'],
        }),
      }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }

  const fixture = createFixture({
    ...services,
    inputTriggers,
  }, status, customFetch)

  const declarations: { id: string; factory: (load: (id: string) => unknown) => unknown }[] = []
  runInNewContext(builtClientCode, {
    AbortController, setInterval, clearInterval, setTimeout, clearTimeout, queueMicrotask,
    window: { __ModuleLoader__: { load: (d: (typeof declarations)[number]) => declarations.push(d) } },
    ...fixture.globals,
  }, { filename: 'lib/client.js', timeout: 1000 })
  const client = declarations[0].factory((id) => {
    if (id === 'react') return {
      useSyncExternalStore: (_: unknown, get: () => unknown) => get(),
      useState: <T,>(init: T | (() => T)) => [typeof init === 'function' ? (init as () => T)() : init, () => {}],
      useRef: <T,>(init: T) => ({ current: init }),
      useId: () => 'id',
      useMemo: <T,>(fn: () => T) => fn(),
      useEffect: () => {},
    }
    if (id === 'react/jsx-runtime') return { jsx: (t: unknown, p: unknown) => ({ type: t, props: p }), jsxs: (t: unknown, p: unknown) => ({ type: t, props: p }), Fragment: Symbol('Fragment') }
    return {}
  }) as { apply: (ctx: unknown) => void }

  const prevFetch = globalThis.fetch
  globalThis.fetch = fixture.globals.fetch as unknown as typeof fetch
  try {
    client.apply(fixture.context)
    await drain()

    // Never registered against 'slash.menu'.
    assert.equal([...fixture.dictionaries].some((k) => k.startsWith('slash.menu/')), false)
    const agySource = inputTriggers.live.sources.find((s) => s.name === 'agy-skill')
    assert.ok(agySource, 'agy-skill source must register when inputTriggers is available')
    assert.equal(agySource.showGroupTitle, false)

    // Initially on DSH: stock ui-skill stays active, agy-skill stays empty.
    assert.deepEqual(Array.from(await stockSkillSource.candidates({ sessionId: 'source' } as any, { query: '', signal: new AbortController().signal })).map((c: any) => c.name), ['dsh-only'])
    assert.deepEqual(Array.from(await agySource.candidates({ sessionId: 'source' }, { query: '', signal: new AbortController().signal })), [])

    // Switch blank session to AGY via projection + verify ui-skill masked and agy-skill active.
    sourceProjection.set({
      locked: false, family: 'agy-acp', lockedProvider: null, lockedModel: null,
      strictSingleModelLock: false, cordisEnabled: false,
    })
    await drain()

    assert.deepEqual(Array.from(await stockSkillSource.candidates({ sessionId: 'source' } as any, { query: '', signal: new AbortController().signal })), [])
    assert.equal(stockSkillSource.lexicon({ sessionId: 'source' } as any), undefined)
    const agyCands = Array.from(await agySource.candidates({ sessionId: 'source' }, { query: '', signal: new AbortController().signal }))
    assert.deepEqual(agyCands.map((c: any) => ({ name: c.name, section: c.section })), [
      { name: 'egm-review', section: 'Antigravity Skills' },
    ])
    assert.deepEqual(Array.from(agySource.lexicon({ sessionId: 'source' })), ['egm-review'])

    // Blank-engine-carry: navigating to an untouched blank inherits AGY and activates agy-skill automatically.
    list.set({
      byId: {
        source: { id: 'source', cwd: '/repo', blank: false, retainedBy: { mainView: 0 } },
        blank: { id: 'blank', cwd: '/repo', blank: true, retainedBy: { mainView: 1 } },
        unrelated: { id: 'unrelated', cwd: '/repo', blank: true, retainedBy: { mainView: 0 } },
      },
    } as any)
    await drain()
    assert.deepEqual(Array.from(await stockSkillSource.candidates({ sessionId: 'blank' } as any, { query: '', signal: new AbortController().signal })), [])
    const carryCands = Array.from(await agySource.candidates({ sessionId: 'blank' }, { query: '', signal: new AbortController().signal }))
    assert.deepEqual(carryCands.map((c: any) => c.name), ['egm-review'])

    // Teardown restores stock ui-skill and removes agy-skill cleanly.
    fixture.stop()
    assert.equal(inputTriggers.live.sources.some((s) => s.name === 'agy-skill'), false)
    assert.deepEqual(Array.from(await stockSkillSource.candidates({ sessionId: 'source' } as any, { query: '', signal: new AbortController().signal })).map((c: any) => c.name), ['dsh-only'])
  } finally {
    globalThis.fetch = prevFetch
  }
})
