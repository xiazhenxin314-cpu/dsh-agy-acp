/**
 * Session controller hand-off: an uninstalled ACP driver instance must leave the
 * host prompt / cancel / selectModel path exactly as it found it, even when a
 * newer instance had wrapped it in the meantime.
 *
 * @module tests/host/session-controller-handoff
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { installAcpAgentDriver } from '../../lib/host/driver/session-controller.js'

/** A closed store: every read a stale wrapper could attempt now throws. */
function closedStore(): any {
  const closed = () => { throw new Error('Engine state is not ready.') }
  return {
    isChanging: closed, hydrateEngine: closed, stateOf: closed, mutateEngine: closed,
    get: closed, saveEngine: closed, serialize: closed, set: closed,
  }
}

/** The host controller face the wrappers replace, recording what really runs. */
function hostController() {
  const calls: string[] = []
  const controller: any = {
    calls,
    ctx: {},
    async resolveAgent(id: string) { return { agent: { id, session: { id } } } },
    async prompt(request: any) { calls.push(`prompt:${request.text}`); return { ok: true } },
    cancel(request: any) { calls.push(`cancel:${request.sessionId}`); return { accepted: false } },
    async selectModel(request: any) { calls.push(`select:${request.model}`); return { ok: true } },
  }
  return { controller, calls }
}

/** A driver whose store is closed refuses every AGY path, as a torn-down instance does. */
function staleDriver(): any {
  return {
    watchAgent() { throw new Error('Engine state is not ready.') },
    isAgySession() { throw new Error('Engine state is not ready.') },
    admitPrompt() { throw new Error('Engine state is not ready.') },
    cancelSession() { throw new Error('Engine state is not ready.') },
    isActive() { return false },
  }
}

describe('session controller hand-off', () => {
  it('hands prompt, cancel and selectModel back to the host once its instance was uninstalled', async () => {
    const { controller: host, calls } = hostController()
    const uninstall = installAcpAgentDriver({ sessionController: host } as never, staleDriver(), closedStore(), false)
    uninstall()
    await host.prompt({ sessionId: 's1', text: 'hi' }, new AbortController().signal)
    host.cancel({ sessionId: 's1' })
    await host.selectModel({ sessionId: 's1', provider: 'deepseek', model: 'd' })
    assert.deepEqual(calls, ['prompt:hi', 'cancel:s1', 'select:d'])
  })

  it('drops only its own wrappers when a newer instance had wrapped it in the meantime', async () => {
    const { controller: host, calls } = hostController()
    const ctx: any = { sessionController: host }
    const uninstallOld = installAcpAgentDriver(ctx, staleDriver(), closedStore(), true)
    // A newer live instance wraps the old one; it routes a plain DSH session through.
    const liveDriver: any = { watchAgent() {}, isAgySession: () => false, cancelSession: () => false, isActive: () => false }
    const liveStore: any = {
      isChanging: () => false,
      async hydrateEngine() {},
      stateOf: () => ({ family: 'dsh', turnStarted: false }),
      mutateEngine: (_id: string, op: () => unknown) => op(),
    }
    const uninstallNew = installAcpAgentDriver(ctx, liveDriver, liveStore, false)
    uninstallOld()
    await host.prompt({ sessionId: 's2', text: 'still live' }, new AbortController().signal)
    assert.deepEqual(calls, ['prompt:still live'])
    uninstallNew()
    await host.prompt({ sessionId: 's3', text: 'back to host' }, new AbortController().signal)
    assert.deepEqual(calls, ['prompt:still live', 'prompt:back to host'])
  })
})
