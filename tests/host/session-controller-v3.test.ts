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
