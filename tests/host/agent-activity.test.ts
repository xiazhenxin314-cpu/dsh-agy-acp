/**
 * Defensive tests for the standalone ACP activity seam.
 *
 * These run against `src/` with the real `emitAgentEvent` host dispatch and the
 * real public `status` / `send` / `runMaintenance` / `whenIdle` contract. The
 * fixture reproduces alpha.3 `ReactLoopAgent` maintenance semantics (exclusive
 * claim, sync busy throw, signal on cancel, `whenIdle` following the task, and
 * native `agent/status` emission on genuine transitions only) so assertions
 * read the same public surface production consumers use.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { StandaloneActivity } from '../../src/host/driver/agent-activity.ts'

const message = (text) => ({ content: [{ type: 'text', text }] })

/**
 * Native stand-in: maintenance claims the agent synchronously, reports `idle`
 * while it runs, and emits only real transitions through `publish`.
 */
class MaintenanceAgent {
  id
  phase
  sent
  lastTurn
  activityDone
  maintenanceAbort
  publish

  constructor(publish, id = 's-activity') {
    this.id = id
    this.publish = publish
    this.phase = 'idle'
    this.sent = []
    this.lastTurn = 0
    this.activityDone = Promise.resolve()
    this.maintenanceAbort = undefined
  }

  /** The public observable gate; an own accessor may shadow this getter. */
  get status() {
    return this.phase === 'running' ? 'running' : 'idle'
  }

  /** Native phase truth, bypassing any own `status` accessor. */
  get nativeStatus() {
    return this.phase === 'running' ? 'running' : 'idle'
  }

  send(msg, target, wakeup) {
    this.sent.push({ msg, target, wakeup })
  }

  followup(msg) {
    this.send(msg, 'next-turn', true)
  }

  steer(msg) {
    this.send(msg, 'next-step', true)
  }

  inject(msg) {
    this.send(msg, 'next-step', false)
  }

  cancel(cause) {
    if (this.phase === 'idle') return
    this.maintenanceAbort?.abort(cause)
  }

  runMaintenance(job) {
    if (this.phase !== 'idle') throw new Error(`agent "${this.id}" already has active work`)
    const done = Promise.withResolvers()
    const abort = new AbortController()
    this.setPhase('maintenance')
    this.maintenanceAbort = abort
    this.activityDone = done.promise
    return (async () => {
      try {
        return await job(abort.signal)
      } finally {
        this.maintenanceAbort = undefined
        this.setPhase('idle')
        done.resolve()
      }
    })()
  }

  async whenIdle() {
    let activity
    do {
      await (activity = this.activityDone)
    } while (activity !== this.activityDone)
  }

  setPhase(next) {
    const previous = this.status
    this.phase = next
    const status = this.status
    if (status !== previous) this.publish(status)
  }
}

/** Real host emission shape: `ctx.events.dispatch('emit', args)` -> callbacks. */
function harness(id) {
  const published = []
  const initiators = []
  let agent
  const callback = (_carrier, name, payload) => {
    if (name === 'agent/status') published.push(payload)
  }
  const dispatch = (operation) => (operation === 'emit' ? [callback] : [])
  const emitNative = (status) => {
    const args = [agent, 'agent/status', { agent, status }]
    for (const emit of dispatch('emit', args)) emit(...args)
  }
  const ctx = {
    events: { dispatch },
    logger: { warn() {} },
    agents: {
      withInitiator(target, operation) {
        initiators.push(target)
        return operation()
      },
    },
  }
  agent = new MaintenanceAgent(emitNative, id)
  const activity = new StandaloneActivity(ctx)
  return { ctx, agent, activity, published, initiators }
}
describe('StandaloneActivity', () => {
  it('reports the ACP turn as running while native maintenance stays idle', async () => {
    const { agent, activity, published, initiators } = harness()
    let taskSignal
    const running = activity.run(agent, async (signal) => {
      taskSignal = signal
      assert.equal(agent.status, 'running')
      assert.equal(agent.nativeStatus, 'idle')
      return 'done'
    })
    // Overlay installed synchronously by the maintenance job, before any await.
    assert.equal(agent.status, 'running')
    assert.equal(agent.nativeStatus, 'idle')
    assert.equal(await running, 'done')
    assert.equal(taskSignal instanceof AbortSignal, true)
    assert.equal(taskSignal.aborted, false)
    assert.equal(agent.status, 'idle')
    assert.equal(agent.nativeStatus, 'idle')
    assert.deepEqual(published.map((event) => event.status), ['running', 'idle'])
    assert.equal(published[0].agent, agent)
    assert.deepEqual(initiators, [agent])
    // Reversible: no own accessors survive the turn.
    assert.equal(Object.getOwnPropertyDescriptor(agent, 'status'), undefined)
  })

  it('bridges whenIdle so an already-waiting observer never sees the overlay', async () => {
    const { agent, activity, published } = harness()
    activity.watch(agent, () => {})
    let idleResolved = false
    const idled = agent.whenIdle().then(() => { idleResolved = true })
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const running = activity.run(agent, async (signal) => {
      await Promise.resolve()
      assert.equal(signal.aborted, false)
      assert.equal(idleResolved, false)
      assert.equal(agent.status, 'running')
      await gate
      return 'done'
    })
    assert.equal(idleResolved, false)
    assert.notEqual(
      Object.getOwnPropertyDescriptor(agent, 'whenIdle'),
      undefined,
      'the whenIdle bridge is installed while the turn is in flight',
    )
    release()
    assert.equal(await running, 'done')
    await idled
    // The observable gate must be native again when whenIdle() reports quiescence.
    assert.equal(idleResolved, true)
    assert.equal(agent.status, 'idle')
    assert.equal(agent.nativeStatus, 'idle')
    assert.equal(Object.getOwnPropertyDescriptor(agent, 'status'), undefined)
    // The bridge itself is attachment-scoped (it must exist before an observer
    // starts waiting); forget()/dispose() own its removal, see their tests.
    assert.notEqual(Object.getOwnPropertyDescriptor(agent, 'whenIdle'), undefined)
    assert.deepEqual(published.map((event) => event.status), ['running', 'idle'])
  })

  it('lets native cancellation abort the detached turn through its own signal', async () => {
    const { agent, activity, published } = harness()
    const running = activity.run(agent, (signal) => new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve('cancelled'), { once: true })
    }))
    assert.equal(agent.status, 'running')
    agent.cancel({ kind: 'user' })
    assert.equal(await running, 'cancelled')
    assert.equal(agent.status, 'idle')
    assert.deepEqual(published.map((event) => event.status), ['running', 'idle'])
  })

  it('exposes a cancellation that lands before the task starts listening', async () => {
    const { agent, activity } = harness()
    const running = activity.run(agent, async (signal) => {
      // The maintenance signal is already aborted if cancel() won this race.
      await Promise.resolve()
      return signal.aborted ? 'cancelled-before-listening' : 'ran'
    })
    agent.cancel({ kind: 'user' })
    assert.equal(await running, 'cancelled-before-listening')
    assert.equal(agent.status, 'idle')
    assert.equal(agent.nativeStatus, 'idle')
  })

  it('refuses only waking native input and honours a later permitted wake', () => {
    const { agent, activity } = harness()
    let refusals = 0
    activity.watch(agent, () => {
      refusals += 1
      throw new Error('cannot wake the native DSH engine')
    })
    // followup() and steer() reach the guard through the native send().
    assert.throws(() => agent.followup(message('followup')), /cannot wake the native DSH engine/)
    assert.throws(() => agent.steer(message('steer')), /cannot wake the native DSH engine/)
    assert.deepEqual(agent.sent, [], 'a refused wake must never reach the native inbox')
    agent.inject(message('context'))
    assert.deepEqual(agent.sent, [{ msg: message('context'), target: 'next-step', wakeup: false }])
    agent.send(message('explicit'), 'next-turn', false)
    assert.equal(agent.sent.length, 2)
    assert.equal(refusals, 2)
    // Refreshing the assertion on an already-watched agent must not double-wrap.
    activity.watch(agent, () => {})
    agent.followup(message('allowed'))
    assert.deepEqual(agent.sent[2], { msg: message('allowed'), target: 'next-turn', wakeup: true })
    assert.equal(refusals, 2)
  })

  it('installs the wake guard once per agent and forget restores every patch', async () => {
    const { agent, activity } = harness()
    let refusals = 0
    activity.watch(agent, () => {
      refusals += 1
      throw new Error('cannot wake')
    })
    activity.watch(agent, () => {
      refusals += 1
      throw new Error('cannot wake')
    })
    assert.throws(() => agent.followup(message('first')), /cannot wake/)
    assert.equal(refusals, 1, 'two watch() calls must install one guard')
    assert.equal(agent.sent.length, 0)
    activity.forget(agent)
    assert.equal(Object.getOwnPropertyDescriptor(agent, 'send'), undefined)
    assert.equal(Object.getOwnPropertyDescriptor(agent, 'whenIdle'), undefined)
    agent.followup(message('native'))
    assert.deepEqual(agent.sent, [{ msg: message('native'), target: 'next-turn', wakeup: true }])
    assert.equal(refusals, 1)
    await agent.whenIdle()
    assert.equal(agent.status, 'idle')
  })

  it('propagates native busy synchronously without a second overlay or event', async () => {
    const { agent, activity, published } = harness()
    const running = activity.run(agent, (signal) => new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve('first'), { once: true })
    }))
    assert.throws(
      () => activity.run(agent, async () => 'second'),
      /already has active work/,
    )
    assert.equal(agent.status, 'running')
    assert.deepEqual(published.map((event) => event.status), ['running'])
    agent.cancel({ kind: 'user' })
    assert.equal(await running, 'first')
    assert.equal(agent.status, 'idle')
    assert.deepEqual(published.map((event) => event.status), ['running', 'idle'])
  })

  it('dispose restores both patches mid-turn and refuses later runs', async () => {
    const { agent, activity } = harness()
    activity.watch(agent, () => { throw new Error('cannot wake') })
    const running = activity.run(agent, (signal) => new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve('settled'), { once: true })
    }))
    assert.equal(agent.status, 'running')
    activity.dispose()
    assert.equal(agent.status, 'idle')
    assert.equal(Object.getOwnPropertyDescriptor(agent, 'status'), undefined)
    assert.equal(Object.getOwnPropertyDescriptor(agent, 'send'), undefined)
    assert.equal(Object.getOwnPropertyDescriptor(agent, 'whenIdle'), undefined)
    agent.followup(message('native'))
    assert.equal(agent.sent.length, 1)
    agent.cancel({ kind: 'user' })
    assert.equal(await running, 'settled')
    assert.equal(agent.status, 'idle')
    assert.throws(() => activity.run(agent, async () => 'late'), /agent activity is disposed/)
  })
});
