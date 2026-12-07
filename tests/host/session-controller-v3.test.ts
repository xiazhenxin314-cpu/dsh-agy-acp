import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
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
