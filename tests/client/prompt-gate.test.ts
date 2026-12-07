/** Client prompt gate: holds remote.session.prompt until engine carry / switch settles. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { setImmediate as drain } from 'node:timers/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createFixture, status } from './bundle-fixture.ts'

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

const { createPromptGate, installClientPromptGate } = loadModule('src/client/features/engine-toggle/prompt-gate.ts')
const { createMutationQueue } = loadModule('src/client/features/engine-toggle/mutation-queue.ts')
const { createBlankEngineCarry } = loadModule('src/client/features/engine-toggle/blank-engine-carry.ts')
const { createEngineStore } = loadModule('src/client/features/engine-toggle/store.ts')

const ORIGINAL_FETCH = globalThis.fetch

/** Simulate DSH RemoteNamespaceService: configurable read-only getter, no setter. */
function makeReadOnlyRemoteSession(origPrompt: (req: any, signal?: AbortSignal) => Promise<unknown>) {
  const remoteSession: Record<string, any> = {}
  const origGet = () => origPrompt
  Object.defineProperty(remoteSession, 'prompt', {
    configurable: true,
    enumerable: true,
    get: origGet,
  })
  return { remoteSession, origGet }
}

function makeRemoteContext(remoteSession: Record<string, any>) {
  const cleanups: Array<() => void> = []
  const ctx = {
    remote: { session: remoteSession },
    inject(names: string[], setup: (scope: any) => void) {
      if (names.includes('remote.session')) {
        setup({
          remote: { session: remoteSession },
          effect(fn: () => (() => void)) { cleanups.push(fn()) },
        })
      }
    },
  }
  return {
    ctx,
    dispose() {
      for (const fn of cleanups.splice(0).reverse()) fn()
    },
  }
}

test('installClientPromptGate wraps read-only RemoteNamespaceService getter without TypeError and restores on dispose', async () => {
  const calls: Array<{ req: any; signal?: AbortSignal }> = []
  const origPrompt = async (req: any, signal?: AbortSignal) => {
    calls.push({ req, signal })
    return { ok: true, value: { accepted: true } }
  }
  const { remoteSession, origGet } = makeReadOnlyRemoteSession(origPrompt)

  // Confirm precondition: direct assignment throws TypeError in strict mode.
  assert.throws(() => { remoteSession.prompt = origPrompt }, TypeError)

  const gated: string[] = []
  const { ctx, dispose } = makeRemoteContext(remoteSession)
  installClientPromptGate(ctx, async (sessionId) => {
    gated.push(sessionId)
  })

  const controller = new AbortController()
  const res = await remoteSession.prompt({ sessionId: 'sess-1', content: [] }, controller.signal)
  assert.deepEqual(res, { ok: true, value: { accepted: true } })
  assert.deepEqual(gated, ['sess-1'])
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.signal, controller.signal)

  // Uninstalling restores the exact original descriptor without TypeError.
  dispose()
  assert.equal(Object.getOwnPropertyDescriptor(remoteSession, 'prompt')?.get, origGet)
  await remoteSession.prompt({ sessionId: 'sess-2', content: [] })
  assert.deepEqual(gated, ['sess-1'], 'disposed gate no longer intercepts prompts')
  assert.equal(calls.length, 2)
})

test('remoteSession.prompt waits across undecided carry -> POST /session-engine -> settled before calling orig', async (t) => {
  const events: string[] = []
  let releasePost: (() => void) | undefined
  const postGate = new Promise<void>((resolve) => { releasePost = resolve })

  const observable = <T,>(value: T) => {
    const listeners = new Set<() => void>()
    return {
      getSnapshot: () => value,
      subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
      set(next: T) { value = next; for (const fn of [...listeners]) fn() },
    }
  }
  const AGY_RUNTIME = { locked: true, family: 'agy-acp', lockedProvider: 'agy-acp', lockedModel: 'gemini', reasoningEffort: 'high', strictSingleModelLock: false, cordisEnabled: false }
  const FREE_RUNTIME = { locked: false, family: null, lockedProvider: null, lockedModel: null, strictSingleModelLock: false, cordisEnabled: false }
  const makeList = (main: string) => ({
    byId: {
      'agy-old': { id: 'agy-old', blank: false, retainedBy: { mainView: main === 'agy-old' ? 1 : 0 } },
      'blank-new': { id: 'blank-new', blank: true, retainedBy: { mainView: main === 'blank-new' ? 1 : 0 } },
    },
  })

  const sourceProj = observable<any>(AGY_RUNTIME)
  const blankProj = observable<any>(undefined) // deferred projection keeps carry pending
  const model = observable<any>({ next: null })
  const list = observable<any>(makeList('agy-old'))
  const { remoteSession } = makeReadOnlyRemoteSession(async (req) => {
    events.push(`orig.prompt:${req.sessionId}`)
    return { ok: true, value: { accepted: true } }
  })

  const services = {
    sessions: {
      list,
      binding: (id: string) => ({
        sessionId: id,
        session: {
          projections: {
            faceOf: (key: string) => key === 'modelSelection' ? model : id === 'agy-old' ? sourceProj : blankProj,
          },
        },
      }),
    },
    modelDirectories: { directoryFor: () => ({ store: { getSnapshot: () => ({}), subscribe: () => () => {} } }) },
    remote: { session: remoteSession },
  }
  const fixture = createFixture(services, { ...status, agySessionIds: [] }, async (path) => {
    if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => ({ ...status, agySessionIds: [] }) }
    if (path === '/api/agy-acp/session-engine') {
      events.push('post:start')
      await postGate
      events.push('post:done')
      return { ok: true, status: 200, json: async () => ({ ok: true, model: 'gemini' }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  })
  // Extend fixture.context.inject to support dot-path 'remote.session' like Cordis.
  const baseInject = fixture.context.inject
  fixture.context.inject = (names: string[], setup: (scope: any) => void) => {
    if (names.every((n) => n === 'remote.session' || Object.hasOwn(services, n))) {
      setup(fixture.context)
      return
    }
    baseInject(names, setup)
  }

  globalThis.fetch = fixture.globals.fetch as unknown as typeof fetch
  t.after(() => { releasePost?.(); fixture.stop(); globalThis.fetch = ORIGINAL_FETCH })

  const engine = createEngineStore(fixture.context)
  installClientPromptGate(fixture.context, engine.awaitSessionReady)
  await drain(); await drain()

  // Navigate to blank-new while its projection is still undefined -> carry is pending.
  list.set(makeList('blank-new'))
  await drain()

  // Fire prompt immediately while carry is undecided.
  const promptPromise = remoteSession.prompt({ sessionId: 'blank-new', content: [{ type: 'text', text: 'hi' }] })
  await drain()
  assert.deepEqual(events, [], 'prompt must wait while carry is undecided')

  // Projection arrives -> carry.decide triggers switchEngine -> POST /session-engine starts and blocks on postGate.
  blankProj.set(FREE_RUNTIME)
  await drain(); await drain()
  assert.deepEqual(events, ['post:start'], 'prompt must keep waiting while POST /session-engine is in flight')

  // Unrelated session prompt is not blocked.
  await remoteSession.prompt({ sessionId: 'other-session', content: [] })
  assert.deepEqual(events, ['post:start', 'orig.prompt:other-session'])

  // Finish POST -> prompt gate releases and calls origPrompt.
  releasePost?.()
  await promptPromise
  assert.deepEqual(events, ['post:start', 'orig.prompt:other-session', 'post:done', 'orig.prompt:blank-new'])
})

test('signal abort and timeoutMs fail open immediately with zero timer or subscription leaks', async () => {
  const lifetime = new AbortController()
  const listeners = new Set<() => void>()
  let activeTimers = 0
  const origSetTimeout = globalThis.setTimeout
  const origClearTimeout = globalThis.clearTimeout
  const trackedTimers = new Set<ReturnType<typeof setTimeout>>()

  ;(globalThis as any).setTimeout = (fn: (...args: any[]) => void, ms?: number, ...args: any[]) => {
    activeTimers += 1
    const handle = origSetTimeout(() => {
      if (trackedTimers.delete(handle)) activeTimers -= 1
      fn(...args)
    }, ms)
    trackedTimers.add(handle)
    return handle
  }
  ;(globalThis as any).clearTimeout = (handle?: ReturnType<typeof setTimeout>) => {
    if (handle !== undefined && trackedTimers.delete(handle)) activeTimers -= 1
    origClearTimeout(handle)
  }

  try {
    // 1. Caller signal abort releases immediately and cleans up subscription + timer.
    const gateAbort = createPromptGate({
      isCarryPending: () => true,
      isMutationPending: () => false,
      waitForMutation: () => Promise.resolve(),
      subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
      lifetimeSignal: lifetime.signal,
      timeoutMs: 60_000,
    })
    const callerAbort = new AbortController()
    let resolved = false
    const waitAbort = gateAbort.awaitSessionReady('s1', callerAbort.signal).then(() => { resolved = true })
    await drain()
    assert.equal(resolved, false)
    assert.equal(listeners.size, 1)
    assert.equal(activeTimers, 1)

    callerAbort.abort()
    await waitAbort
    assert.equal(resolved, true)
    assert.equal(listeners.size, 0, 'subscription cleaned up on signal abort')
    assert.equal(activeTimers, 0, 'timeout timer cleared on signal abort')

    // 2. timeoutMs fails open and cleans up subscription + timer.
    const gateTimeout = createPromptGate({
      isCarryPending: () => true,
      isMutationPending: () => false,
      waitForMutation: () => Promise.resolve(),
      subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
      lifetimeSignal: lifetime.signal,
      timeoutMs: 25,
    })
    const t0 = Date.now()
    await gateTimeout.awaitSessionReady('s2')
    assert.ok(Date.now() - t0 >= 15, 'waited for timeoutMs before failing open')
    assert.equal(listeners.size, 0, 'subscription cleaned up on timeout')
    assert.equal(activeTimers, 0, 'no dangling timer after timeout')

    // 3. Fast path allocates zero subscriptions and zero timers.
    const gateFast = createPromptGate({
      isCarryPending: () => false,
      isMutationPending: () => false,
      waitForMutation: () => Promise.resolve(),
      subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
      lifetimeSignal: lifetime.signal,
      timeoutMs: 60_000,
    })
    await gateFast.awaitSessionReady('s3')
    assert.equal(listeners.size, 0)
    assert.equal(activeTimers, 0)
  } finally {
    globalThis.setTimeout = origSetTimeout
    globalThis.clearTimeout = origClearTimeout
  }
})

test('layered wrap uninstall: A wraps -> B wraps -> A uninstalls without clobbering B and passes through', async () => {
  const trace: string[] = []
  const origPrompt = async (req: any) => {
    trace.push(`orig:${req.sessionId}`)
    return { ok: true }
  }
  const { remoteSession, origGet } = makeReadOnlyRemoteSession(origPrompt)

  const ctxA = makeRemoteContext(remoteSession)
  installClientPromptGate(ctxA.ctx, async (sessionId) => {
    trace.push(`gateA:${sessionId}`)
  })
  const getterA = Object.getOwnPropertyDescriptor(remoteSession, 'prompt')?.get

  const ctxB = makeRemoteContext(remoteSession)
  installClientPromptGate(ctxB.ctx, async (sessionId) => {
    trace.push(`gateB:${sessionId}`)
  })
  const getterB = Object.getOwnPropertyDescriptor(remoteSession, 'prompt')?.get
  assert.notEqual(getterA, getterB)

  // Both A and B active: B runs outer, then A, then orig.
  await remoteSession.prompt({ sessionId: 's1' })
  assert.deepEqual(trace, ['gateB:s1', 'gateA:s1', 'orig:s1'])
  trace.length = 0

  // Uninstall A while B is on top: B must remain installed and A must pass through.
  ctxA.dispose()
  assert.equal(Object.getOwnPropertyDescriptor(remoteSession, 'prompt')?.get, getterB, 'A uninstall must not overwrite B')
  await remoteSession.prompt({ sessionId: 's2' })
  assert.deepEqual(trace, ['gateB:s2', 'orig:s2'])
  trace.length = 0

  // Uninstall B: both uninstalled, origPrompt still works directly.
  ctxB.dispose()
  await remoteSession.prompt({ sessionId: 's3' })
  assert.deepEqual(trace, ['orig:s3'])

  // Separate LIFO uninstall restores exact original getter.
  const { remoteSession: rs2, origGet: origGet2 } = makeReadOnlyRemoteSession(origPrompt)
  const lifoA = makeRemoteContext(rs2)
  installClientPromptGate(lifoA.ctx, async () => {})
  const lifoB = makeRemoteContext(rs2)
  installClientPromptGate(lifoB.ctx, async () => {})
  lifoB.dispose()
  lifoA.dispose()
  assert.equal(Object.getOwnPropertyDescriptor(rs2, 'prompt')?.get, origGet2)
})

test('mutation queue isPending/waitFor and blank-engine-carry isPending/onStateChange work together', async () => {
  const queue = createMutationQueue()
  const lifetime = new AbortController()
  let notifications = 0
  const listeners = new Set<() => void>()
  const notify = () => {
    notifications += 1
    for (const fn of [...listeners]) fn()
  }

  let releaseRun: (() => void) | undefined
  const runGate = new Promise<void>((resolve) => { releaseRun = resolve })
  const carry = createBlankEngineCarry(
    (sessionId: string) => queue.run(sessionId, async () => { await runGate }),
    undefined,
    notify,
  )
  const gate = createPromptGate({
    isCarryPending: (id: string) => carry.isPending(id),
    isMutationPending: (id: string) => queue.isPending(id),
    waitForMutation: (id: string) => queue.waitFor(id),
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    lifetimeSignal: lifetime.signal,
  })

  carry.remember(
    { family: 'agy-acp', sessionId: 's-old', status, agySessionIds: new Set(), switching: false },
    's-new',
    true,
    0,
  )
  assert.equal(carry.isPending('s-new'), true)
  assert.ok(notifications >= 1)

  let ready = false
  const waiting = gate.awaitSessionReady('s-new').then(() => { ready = true })
  await drain()
  assert.equal(ready, false)

  carry.decide(
    's-new',
    { locked: false, family: null, lockedProvider: null, lockedModel: null, strictSingleModelLock: false, cordisEnabled: false },
    { family: 'dsh', sessionId: 's-new', status, agySessionIds: new Set(), switching: false },
    0,
    'dsh',
  )
  await drain()
  assert.equal(queue.isPending('s-new'), true)
  assert.equal(ready, false)

  releaseRun?.()
  await waiting
  assert.equal(ready, true)
  assert.equal(carry.isPending('s-new'), false)
  assert.equal(queue.isPending('s-new'), false)
})
