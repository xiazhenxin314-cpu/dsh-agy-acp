import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildSessionHeader, Session, SessionId } from '@deepseek-ai/dsh-session'
import { AcpAgentDriver } from '../../lib/host/driver/acp-agent-driver.js'

test('acceptance follows durable admission, not ACP completion; Stop owns cancellation', async () => {
  const id = SessionId('standalone-turn')
  // ACP session/new needs an absolute cwd; the driver reads the live one and refuses to guess.
  const session = Session.create(id, undefined, buildSessionHeader(id, { cwd: '/work/agy-fixture' }))
  let connectSignal: AbortSignal | undefined
  let task: Promise<void> = Promise.resolve()
  const maintenanceSignal = new AbortController().signal
  const agent = {
    id, session, ctx: {}, model: { current: () => undefined }, status: 'idle', send() {},
    runMaintenance<T>(body: (s: AbortSignal) => Promise<T>) {
      const running = body(maintenanceSignal)
      task = running.then(() => {}, () => {})
      return running
    },
    whenIdle: () => task,
  }
  const driver = new AcpAgentDriver({
    ctx: {
      agents: { turnBoundaryOf: () => ({ lastTurn: 0 }) },
      attachments: { admitPromptContent: async (parts: unknown[]) => parts },
      logger: { warn() {} }, emit() {},
    },
    sessionStore: { isChanging: () => false, stateOf: () => ({ family: 'agy-acp', turnStarted: true, model: 'model' }) },
    pool: { ensureLink(signal: AbortSignal) {
      connectSignal = signal
      return new Promise((_resolve, reject) => {
        if (signal.aborted) reject(signal.reason)
        else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    } }, config: {}, mcpCatalog: { describeForAgent: () => [] }, mcpBridge: {}, brainReader: {},
  } as never)
  const caller = new AbortController()
  const req = { sessionId: id, requestId: 'first-prompt', mode: 'queue', content: [{ type: 'text', text: 'hello' }] } as const
  try {
    assert.deepEqual(await driver.admitPrompt(agent as never, req as never, caller.signal), { accepted: true })
    assert.ok(connectSignal)
    assert.equal(agent.status, 'running')
    caller.abort()
    assert.equal(connectSignal.aborted, false)
    const retrySignal = new AbortController().signal
    assert.deepEqual(await driver.admitPrompt(agent as never, req as never, retrySignal), { accepted: true })
    assert.deepEqual(await driver.admitPrompt(agent as never, { ...req, requestId: 'next' } as never, retrySignal), { accepted: true })
    assert.equal(connectSignal.aborted, false)
    assert.equal(session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source.kind === 'user').length, 1)
    assert.equal(driver.cancelSession(id), true)
    assert.equal(connectSignal.aborted, true)
    await agent.whenIdle()
    assert.equal(agent.status, 'idle')
  } finally { await driver.dispose() }
})
