import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { AcpSessionStore } from '../../lib/host/acp/session-store.js'
import { installAcpAgentDriver } from '../../lib/host/driver/session-controller.js'

function setup() {
  const id = SessionId('controller-v3')
  const agent = { id, session: Session.create(id), status: 'idle' }
  const calls: Array<{ name: string; args: unknown[] }> = []
  const invocation = { peer: { principal: { kind: 'owner' } } }
  let family: 'agy-acp' | 'dsh' = 'agy-acp'
  let error: Error | undefined
  let changing = false
  const controller = {
    ctx: { invocation },
    async resolveAgent(sessionId: string) { assert.equal(sessionId, id); return error ? { error } : { agent } },
    async prompt(...args: unknown[]) { assert.equal(this, controller); calls.push({ name: 'native', args }); return { accepted: true } },
    cancel(_request: { sessionId: string }) { calls.push({ name: 'cancel-native', args: [] }); return { accepted: true } },
    async selectModel(request: { model: string }) { calls.push({ name: 'select-native', args: [request] }); return {} },
  }
  const driver = {
    watchAgent(a: unknown) { assert.equal(a, agent) },
    isAgySession(a: unknown) { assert.equal(a, agent); return family === 'agy-acp' },
    async admitPrompt(...args: unknown[]) { calls.push({ name: 'acp', args }); return { accepted: true } },
    cancelSession: () => family === 'agy-acp',
    isActive: () => false,
  }
  const store = {
    async hydrateEngine(session: unknown) { assert.equal(session, agent.session) },
    stateOf: () => ({ family, turnStarted: true }),
    isChanging: () => changing,
    mutateEngine: async (_id: string, mutate: () => Promise<unknown>) => mutate(),
  }
  const dispose = installAcpAgentDriver({ sessionController: controller } as never, driver as never, store as never, true)
  const request = { sessionId: id, requestId: 'controller-test', mode: 'queue', content: [{ type: 'text', text: 'A benign test' }] }
  return { id, invocation, controller, calls, request, agent, dispose,
    setError: (value: Error) => { error = value }, setDsh: () => { family = 'dsh' }, setChanging: () => { changing = true } }
}

test('cold controller resolution unwraps its Agent, preserves call metadata and returns native cancel receipt', async () => {
  const f = setup()
  try {
    const signal = new AbortController().signal
    assert.deepEqual(await f.controller.prompt(f.request, signal), { accepted: true })
    assert.deepEqual(f.calls, [{ name: 'acp', args: [f.agent, f.request, signal, f.invocation] }])
    assert.deepEqual(f.controller.cancel({ sessionId: f.id }), { accepted: true })
  } finally { f.dispose() }
})

test('missing Agent or a conflicting selection never falls through to native', async () => {
  const f = setup()
  try {
    const signal = new AbortController().signal
    const failure = new Error('resolution failed')
    f.setError(failure)
    await assert.rejects(f.controller.prompt(f.request, signal), (error) => error === failure)
    f.setChanging()
    await assert.rejects(f.controller.prompt(f.request, signal), /selection is in progress/)
    assert.deepEqual(f.calls, [])
  } finally { f.dispose() }
})

test('AGY sessions are directed to the Antigravity picker instead of native model selection', async () => {
  const f = setup()
  try {
    await assert.rejects(f.controller.selectModel({ sessionId: f.id, provider: 'dsh', model: 'test' } as never), /Antigravity engine/)
    f.setDsh()
    f.setDsh()
    const signal = new AbortController().signal
    assert.deepEqual(await f.controller.prompt(f.request, signal), { accepted: true })
    assert.deepEqual(f.calls, [{ name: 'native', args: [f.request, signal] }])
  } finally { f.dispose() }
})

test('DSH-routed prompt rejects a residual agy-acp model selection instead of forwarding to native', async () => {
  const f = setup()
  try {
    f.setDsh()
    ;(f.agent as { model?: { current: () => { provider: string; model: string } } }).model = {
      current: () => ({ provider: 'agy-acp', model: 'gemini-3-pro' }),
    }
    const signal = new AbortController().signal
    await assert.rejects(f.controller.prompt(f.request, signal), /Antigravity model selected/)
    assert.deepEqual(f.calls, [])
  } finally { f.dispose() }
})

test('uninstalling while resolveAgent is pending falls through to host prompt and selectModel without touching store', async () => {
  const id = SessionId('controller-uninstall-race')
  const agent = { id, session: Session.create(id), status: 'idle' }
  const calls: string[] = []
  let releasePrompt!: () => void
  let releaseSelect!: () => void
  let resolveCount = 0
  const controller = {
    ctx: {},
    async resolveAgent() {
      resolveCount += 1
      await new Promise<void>((resolve) => {
        if (resolveCount === 1) releasePrompt = resolve
        else releaseSelect = resolve
      })
      return { agent }
    },
    async prompt() { calls.push('host-prompt'); return { accepted: true } },
    cancel() { return { accepted: true } },
    async selectModel() { calls.push('host-select'); return {} },
  }
  let uninstalled = false
  const store = {
    isChanging: () => false,
    hydrateEngine: async () => { if (uninstalled) throw new Error('EngineStoreUnavailable') },
    stateOf: () => { if (uninstalled) throw new Error('EngineStoreUnavailable'); return { family: 'dsh', turnStarted: false } },
    mutateEngine: async (_id: string, fn: () => Promise<unknown>) => {
      if (uninstalled) throw new Error('EngineStoreUnavailable')
      return fn()
    },
  }
  const driver = {
    watchAgent: () => { if (uninstalled) throw new Error('EngineStoreUnavailable') },
    isAgySession: () => false,
    admitPrompt: async () => ({ accepted: true }),
    cancelSession: () => false,
    isActive: () => false,
  }
  const dispose = installAcpAgentDriver({ sessionController: controller } as never, driver as never, store as never, false)
  const promptPromise = controller.prompt({ sessionId: id } as never, new AbortController().signal)
  const selectPromise = controller.selectModel({ sessionId: id, provider: 'deepseek', model: 'deepseek-chat' } as never)
  uninstalled = true
  dispose()
  releasePrompt()
  releaseSelect()
  assert.deepEqual(await promptPromise, { accepted: true })
  assert.deepEqual(await selectPromise, {})
  assert.deepEqual(calls, ['host-prompt', 'host-select'])
})

test('non-strict selectModel on a running DSH session bypasses mutateEngine so isChanging never blocks pre-step', async () => {
  const id = SessionId('controller-running-select')
  const agent = { id, session: Session.create(id), status: 'running' }
  const calls: string[] = []
  let mutateCalls = 0
  const controller = {
    ctx: {},
    async resolveAgent() { return { agent } },
    async prompt() { return { accepted: true } },
    cancel() { return { accepted: true } },
    async selectModel(req: { model: string }) { calls.push(req.model); return {} },
  }
  const store = {
    isChanging: () => false,
    hydrateEngine: async () => {},
    stateOf: () => ({ family: 'dsh', turnStarted: true }),
    mutateEngine: async (_id: string, fn: () => Promise<unknown>) => { mutateCalls += 1; return fn() },
  }
  const driver = {
    watchAgent: () => {},
    isAgySession: () => false,
    admitPrompt: async () => ({ accepted: true }),
    cancelSession: () => false,
    isActive: () => false,
  }
  const dispose = installAcpAgentDriver({ sessionController: controller } as never, driver as never, store as never, false)
  try {
    await controller.selectModel({ sessionId: id, provider: 'deepseek', model: 'deepseek-reasoner' } as never)
    assert.deepEqual(calls, ['deepseek-reasoner'])
    assert.equal(mutateCalls, 0)
  } finally { dispose() }
})

async function openRealStore(): Promise<AcpSessionStore> {
  const media = new Map<string, Record<string, Record<string, unknown>>>()
  const unit = (name: string) => {
    const tables = media.get(name) ?? Object.create(null) as Record<string, Record<string, unknown>>
    media.set(name, tables)
    return {
      loadAll: async () => ({ tables: structuredClone(tables), global: null }),
      putRecord: async (table: string, key: string, value: unknown) => {
        (tables[table] ??= Object.create(null))[key] = structuredClone(value)
      },
      close: async () => {},
    }
  }
  const storage = {
    storage: { backend: { get: () => ({ kv: { open: async (spec: { name: string }) => unit(spec.name) } }) } },
    emit() {},
  }
  const store = new AcpSessionStore({
    storageDomain: new DomainFacility(storage as never, { backend: 'memory-fixture' }),
    logger: { warn() {} },
  } as never)
  await store.init()
  return store
}

test('prompt awaits in-flight mutateEngine switching blank session from DSH to AGY and routes to AGY', async () => {
  const store = await openRealStore()
  const id = SessionId('controller-race-dsh-to-agy')
  const agent = { id, session: Session.create(id), status: 'idle' }
  const calls: Array<{ name: string; args: unknown[] }> = []
  const invocation = { peer: { principal: { kind: 'owner' } } }
  const controller = {
    ctx: { invocation },
    async resolveAgent(sessionId: string) { assert.equal(sessionId, id); return { agent } },
    async prompt(...args: unknown[]) { calls.push({ name: 'native', args }); return { accepted: true } },
    cancel() { return { accepted: true } },
    async selectModel() { return {} },
  }
  const driver = {
    watchAgent(a: unknown) { assert.equal(a, agent) },
    isAgySession(a: { session: Session }) { return store.stateOf(a.session).family === 'agy-acp' },
    async admitPrompt(...args: unknown[]) { calls.push({ name: 'acp', args }); return { accepted: true } },
    cancelSession: () => false,
    isActive: () => false,
  }
  const dispose = installAcpAgentDriver({ sessionController: controller } as never, driver as never, store, true)
  let releaseMutation!: () => void
  const gate = new Promise<void>((resolve) => { releaseMutation = resolve })
  let promptSettled = false
  try {
    assert.equal(store.stateOf(agent.session).family, 'dsh')
    const mutationPromise = store.mutateEngine(id, async () => {
      await gate
      await store.saveEngine(agent.session, { family: 'agy-acp', turnStarted: false, model: 'gemini-3-pro' })
    })
    assert.equal(store.isChanging(id), true)

    const signal = new AbortController().signal
    const request = { sessionId: id, requestId: 'race-1', mode: 'queue', content: [{ type: 'text', text: 'hello' }] }
    const promptPromise = controller.prompt(request as never, signal).then((res) => {
      promptSettled = true
      return res
    })

    // Prompt must still be waiting while mutateEngine is in-flight
    await new Promise((resolve) => setTimeout(resolve, 15))
    assert.equal(promptSettled, false)
    assert.deepEqual(calls, [])

    releaseMutation()
    await mutationPromise
    assert.deepEqual(await promptPromise, { accepted: true })
    assert.equal(store.stateOf(agent.session).family, 'agy-acp')
    assert.deepEqual(calls, [{ name: 'acp', args: [agent, request, signal, invocation] }])
  } finally {
    releaseMutation()
    dispose()
    await store.close()
  }
})

test('prompt fails closed with session/agent-busy when in-flight mutateEngine times out', async () => {
  const store = await openRealStore()
  const id = SessionId('controller-race-timeout')
  const agent = { id, session: Session.create(id), status: 'idle' }
  const calls: string[] = []
  const controller = {
    ctx: {},
    async resolveAgent() { calls.push('resolve'); return { agent } },
    async prompt() { calls.push('native'); return { accepted: true } },
    cancel() { return { accepted: true } },
    async selectModel() { return {} },
  }
  const driver = {
    watchAgent: () => {},
    isAgySession: () => true,
    admitPrompt: async () => { calls.push('acp'); return { accepted: true } },
    cancelSession: () => false,
    isActive: () => false,
  }
  const origWait = store.waitForPendingChange.bind(store)
  store.waitForPendingChange = (sessionId, signal) => origWait(sessionId, signal, 30)
  const dispose = installAcpAgentDriver({ sessionController: controller } as never, driver as never, store, true)
  let releaseMutation!: () => void
  const gate = new Promise<void>((resolve) => { releaseMutation = resolve })
  const mutationPromise = store.mutateEngine(id, async () => { await gate })
  try {
    const request = { sessionId: id, requestId: 'race-timeout', mode: 'queue', content: [{ type: 'text', text: 'hi' }] }
    await assert.rejects(
      controller.prompt(request as never, new AbortController().signal),
      (err: unknown) => err instanceof RemoteError && err.code === 'session/agent-busy' && /selection is in progress/.test(err.message),
    )
    assert.deepEqual(calls, [])
  } finally {
    releaseMutation()
    await mutationPromise
    dispose()
    await store.close()
  }
})

test('prompt aborts immediately when signal aborts while awaiting in-flight mutateEngine', async () => {
  const store = await openRealStore()
  const id = SessionId('controller-race-abort')
  const agent = { id, session: Session.create(id), status: 'idle' }
  const calls: string[] = []
  const controller = {
    ctx: {},
    async resolveAgent() { calls.push('resolve'); return { agent } },
    async prompt() { calls.push('native'); return { accepted: true } },
    cancel() { return { accepted: true } },
    async selectModel() { return {} },
  }
  const driver = {
    watchAgent: () => {},
    isAgySession: () => true,
    admitPrompt: async () => { calls.push('acp'); return { accepted: true } },
    cancelSession: () => false,
    isActive: () => false,
  }
  const dispose = installAcpAgentDriver({ sessionController: controller } as never, driver as never, store, true)
  let releaseMutation!: () => void
  const gate = new Promise<void>((resolve) => { releaseMutation = resolve })
  const mutationPromise = store.mutateEngine(id, async () => { await gate })
  try {
    const ac = new AbortController()
    const abortReason = new Error('prompt-aborted-during-wait')
    const request = { sessionId: id, requestId: 'race-abort', mode: 'queue', content: [{ type: 'text', text: 'hi' }] }
    const promptPromise = controller.prompt(request as never, ac.signal)
    await new Promise((resolve) => setTimeout(resolve, 10))
    ac.abort(abortReason)
    await assert.rejects(promptPromise, (err) => err === abortReason)
    assert.deepEqual(calls, [])
  } finally {
    releaseMutation()
    await mutationPromise
    dispose()
    await store.close()
  }
})

test('prompt falls through to host native prompt when uninstalled while awaiting in-flight mutateEngine', async () => {
  const store = await openRealStore()
  const id = SessionId('controller-race-uninstall')
  const agent = { id, session: Session.create(id), status: 'idle' }
  const calls: string[] = []
  const controller = {
    ctx: {},
    async resolveAgent() { calls.push('resolve'); return { agent } },
    async prompt() { calls.push('host-prompt'); return { accepted: true } },
    cancel() { return { accepted: true } },
    async selectModel() { return {} },
  }
  const driver = {
    watchAgent: () => { calls.push('watch') },
    isAgySession: () => true,
    admitPrompt: async () => { calls.push('acp'); return { accepted: true } },
    cancelSession: () => false,
    isActive: () => false,
  }
  const dispose = installAcpAgentDriver({ sessionController: controller } as never, driver as never, store, true)
  let releaseMutation!: () => void
  const gate = new Promise<void>((resolve) => { releaseMutation = resolve })
  const mutationPromise = store.mutateEngine(id, async () => { await gate })
  try {
    const request = { sessionId: id, requestId: 'race-uninstall', mode: 'queue', content: [{ type: 'text', text: 'hi' }] }
    const promptPromise = controller.prompt(request as never, new AbortController().signal)
    await new Promise((resolve) => setTimeout(resolve, 10))
    dispose()
    releaseMutation()
    await mutationPromise
    assert.deepEqual(await promptPromise, { accepted: true })
    assert.deepEqual(calls, ['host-prompt'])
  } finally {
    releaseMutation()
    await mutationPromise
    dispose()
    await store.close()
  }
})
