/** Policy and wiring truthfulness for the turn-end AGY compaction trigger. */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  AGY_COMPACTION_OCCUPANCY_RATIO,
  createAgyCompactionTrigger,
  shouldTriggerAgyCompaction,
} from '../../lib/host/adapter/compaction-trigger.js'

function agent(status: 'idle' | 'running' = 'idle'): Agent {
  return { id: 's-agy', status } as unknown as Agent
}

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void } {
  let resolve: () => void = () => {}
  let reject: (error: unknown) => void = () => {}
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('shouldTriggerAgyCompaction', () => {
  it('compacts at exactly the configured share of the AGY window (38%)', () => {
    assert.equal(AGY_COMPACTION_OCCUPANCY_RATIO, 0.38)
    const size = 1_048_576
    assert.deepEqual(
      shouldTriggerAgyCompaction({ occupancy: { used: Math.floor(size * 0.3799), size }, baselineStepIndex: 5, currentStepIndex: 5, turnStarted: true }),
      { compact: false, reason: 'none' },
    )
    assert.deepEqual(
      shouldTriggerAgyCompaction({ occupancy: { used: Math.ceil(size * 0.38), size }, baselineStepIndex: 5, currentStepIndex: 5, turnStarted: true }),
      { compact: true, reason: 'pressure' },
    )
  })

  it('ignores unusable occupancy instead of guessing', () => {
    assert.equal(shouldTriggerAgyCompaction({ occupancy: { used: 10, size: 0 }, baselineStepIndex: 1, currentStepIndex: 1, turnStarted: true }).compact, false)
    assert.equal(shouldTriggerAgyCompaction({ occupancy: { used: 10, size: Number.NaN }, baselineStepIndex: 1, currentStepIndex: 1, turnStarted: true }).compact, false)
  })

  it('catches up when AGY compacted by itself during the turn', () => {
    assert.deepEqual(
      shouldTriggerAgyCompaction({ occupancy: undefined, baselineStepIndex: 401, currentStepIndex: 402, turnStarted: true }),
      { compact: true, reason: 'mid-turn' },
    )
    assert.equal(shouldTriggerAgyCompaction({ occupancy: undefined, baselineStepIndex: 401, currentStepIndex: 401, turnStarted: true }).compact, false)
    // An unreadable baseline cannot prove a mid-turn compaction, so it never triggers.
    assert.equal(shouldTriggerAgyCompaction({ occupancy: undefined, baselineStepIndex: undefined, currentStepIndex: 3, turnStarted: true }).compact, false)
  })

  it('never treats a settlement without a turn-start baseline as a mid-turn compaction', () => {
    assert.equal(shouldTriggerAgyCompaction({ occupancy: undefined, baselineStepIndex: 9, currentStepIndex: 9, turnStarted: false }).compact, false)
  })
})

describe('createAgyCompactionTrigger', () => {
  const built: Array<{ calls: Array<{ agent: Agent; signal: AbortSignal }>; warn: string[]; debug: string[] }> = []
  function build(input: {
    readonly stepIndex?: (a: Agent) => number | undefined
    readonly compactNow?: (a: Agent, signal: AbortSignal) => Promise<unknown>
    readonly isAgy?: (id: string) => boolean
  } = {}) {
    const calls: Array<{ agent: Agent; signal: AbortSignal }> = []
    const warn: string[] = []
    const debug: string[] = []
    const trigger = createAgyCompactionTrigger({
      isAgySession: input.isAgy ?? ((id) => id === 's-agy'),
      readCompactionStepIndex: input.stepIndex ?? (() => 1),
      compactNow: input.compactNow ?? (async (a, signal) => { calls.push({ agent: a, signal }) }),
      logger: { warn: (m) => { warn.push(m) }, debug: (m) => { debug.push(m) } },
    })
    built.push({ calls, warn, debug })
    return { trigger, calls, warn, debug }
  }

  it('compacts once when the settled turn ends above the occupancy ratio', async () => {
    const { trigger, calls } = build()
    trigger.noteTurnStarted(agent())
    trigger.observeOccupancy('s-agy', { used: 400_000, size: 1_048_576 })
    trigger.noteTurnSettled(agent())
    await Promise.resolve()
    assert.equal(calls.length, 1)
    // A second settle of the same turn must not queue another compaction.
    trigger.noteTurnSettled(agent())
    await Promise.resolve()
    assert.equal(calls.length, 1)
  })

  it('does nothing below the ratio and for a non-AGY session', async () => {
    const { trigger, calls } = build({ isAgy: () => false })
    trigger.observeOccupancy('s-agy', { used: 900_000, size: 1_048_576 })
    trigger.noteTurnSettled(agent())
    await Promise.resolve()
    assert.equal(calls.length, 0)
    const below = build()
    below.trigger.noteTurnStarted(agent())
    below.trigger.observeOccupancy('s-agy', { used: 300_000, size: 1_048_576 })
    below.trigger.noteTurnSettled(agent())
    await Promise.resolve()
    assert.equal(below.calls.length, 0)
  })

  it('defers instead of racing a new turn', async () => {
    const { trigger, calls } = build()
    trigger.noteTurnStarted(agent())
    trigger.observeOccupancy('s-agy', { used: 900_000, size: 1_048_576 })
    trigger.noteTurnSettled(agent('running'))
    await Promise.resolve()
    assert.equal(calls.length, 0)
  })

  it('swallows a busy lock and allows the next settlement to try again', async () => {
    const pending = deferred()
    const { trigger, calls, warn, debug } = build({
      compactNow: async (a, signal) => { calls.push({ agent: a, signal }); return pending.promise },
    })
    trigger.noteTurnStarted(agent())
    trigger.observeOccupancy('s-agy', { used: 900_000, size: 1_048_576 })
    trigger.noteTurnSettled(agent())
    await Promise.resolve()
    assert.equal(calls.length, 1)
    pending.reject(Object.assign(new Error('active compaction'), { code: 'busy' }))
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    assert.equal(warn.length, 0)
    assert.equal(debug.length, 1)
    trigger.noteTurnStarted(agent())
    trigger.noteTurnSettled(agent())
    assert.equal(calls.length, 1, 'old occupancy is not evidence for the next prompt')
    trigger.noteTurnStarted(agent())
    trigger.observeOccupancy('s-agy', { used: 900_000, size: 1_048_576 })
    await Promise.resolve()
    trigger.noteTurnSettled(agent())
    assert.equal(calls.length, 2)
  })

  it('warns on an unexpected failure and aborts anything in flight on dispose', async () => {
    const tick = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })
    const pending = deferred()
    const first = build({ compactNow: async (a, signal) => { first.calls.push({ agent: a, signal }); return pending.promise } })
    first.trigger.noteTurnStarted(agent())
    first.trigger.observeOccupancy('s-agy', { used: 900_000, size: 1_048_576 })
    first.trigger.noteTurnSettled(agent())
    await Promise.resolve()
    assert.equal(first.calls.length, 1)
    first.trigger.dispose()
    assert.equal(first.calls[0]!.signal.aborted, true)
    pending.reject(new Error('boom'))
    await tick()
    assert.equal(first.warn.length, 0)

    const second = build({ compactNow: async () => { throw new Error('disk full') } })
    second.trigger.noteTurnStarted(agent())
    second.trigger.observeOccupancy('s-agy', { used: 900_000, size: 1_048_576 })
    second.trigger.noteTurnSettled(agent())
    await tick()
    assert.match(second.warn[0] ?? '', /disk full/u)
  })
})
