/** Quiet-window soft-yield policy: measured 4s / 8s windows, evidence-only gates. */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  YieldPolicy,
  YIELD_QUIET_WITH_TEXT_MS,
  YIELD_QUIET_WITHOUT_TEXT_MS,
  type YieldObservation,
} from '../../lib/host/journal/yield-policy.js'

function observation(overrides: Partial<YieldObservation> = {}): YieldObservation {
  return {
    turnOpen: true,
    settledInvokeSubagent: true,
    visibleText: true,
    openCalls: 0,
    pendingCalls: 0,
    ...overrides,
  }
}

function harness(initial: YieldObservation = observation()) {
  const state = { current: initial }
  const calls = { yields: [] as YieldObservation[], errors: [] as unknown[] }
  const policy = new YieldPolicy({
    observe: () => state.current,
    onYield: (seen) => { calls.yields.push(seen); return true },
    onError: (error) => { calls.errors.push(error) },
    quietWithTextMs: 30,
    quietWithoutTextMs: 40,
  })
  return { state, calls, policy }
}

const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

test('defaults are the measured 4000ms and 8000ms windows', () => {
  assert.equal(YIELD_QUIET_WITH_TEXT_MS, 4000)
  assert.equal(YIELD_QUIET_WITHOUT_TEXT_MS, 8000)
})

test('yields once the with-text quiet window elapses', async () => {
  const { calls, policy } = harness()
  policy.noteFrame()
  await sleep(60)
  assert.equal(calls.yields.length, 1)
  assert.equal(calls.yields[0]?.visibleText, true)
  assert.equal(policy.yielded, true)
})

test('yields the silent variant after the longer no-text window', async () => {
  const { calls, policy } = harness(observation({ visibleText: false }))
  policy.noteFrame()
  await sleep(25)
  assert.equal(calls.yields.length, 0, 'must not use the 4s window without text')
  await sleep(45)
  assert.equal(calls.yields.length, 1)
})

test('an unsettled or pending call blocks the yield even with a settled spawn', async () => {
  const { state, calls, policy } = harness(observation({ openCalls: 1 }))
  policy.noteFrame()
  await sleep(70)
  assert.equal(calls.yields.length, 0)
  state.current = observation({ pendingCalls: 1 })
  policy.evaluate()
  await sleep(70)
  assert.equal(calls.yields.length, 0)
  state.current = observation()
  policy.noteFrame()
  await sleep(70)
  assert.equal(calls.yields.length, 1)
})

test('an unsettled (not yet settled) invoke_subagent never yields', async () => {
  const { calls, policy } = harness(observation({ settledInvokeSubagent: false }))
  policy.noteFrame()
  await sleep(70)
  assert.equal(calls.yields.length, 0)
  assert.equal(policy.yielded, false)
})

test('every frame resets the quiet window', async () => {
  const { calls, policy } = harness()
  policy.noteFrame()
  await sleep(15)
  policy.noteFrame()
  await sleep(20)
  assert.equal(calls.yields.length, 0, 'the second frame restarted the window')
  await sleep(40)
  assert.equal(calls.yields.length, 1)
})

test('refresh arms a window without resetting one already running', async () => {
  const { calls, policy } = harness()
  policy.noteFrame()
  await sleep(20)
  policy.refresh()
  await sleep(20)
  assert.equal(calls.yields.length, 1, 'refresh must not extend the original window')
})

test('a throwing observer or yield closes the policy through onError only', async () => {
  const errors: unknown[] = []
  const policy = new YieldPolicy({
    observe: () => { throw new Error('observer broke') },
    onYield: () => true,
    onError: (error) => { errors.push(error) },
    quietWithTextMs: 5,
  })
  policy.noteFrame()
  await sleep(20)
  assert.equal(errors.length, 1)
  assert.equal(policy.yielded, true)
})

test('a throw from onYield is contained and reported once', async () => {
  const errors: unknown[] = []
  let attempts = 0
  const policy = new YieldPolicy({
    observe: () => observation(),
    onYield: () => { attempts += 1; throw new Error('close failed') },
    onError: (error) => { errors.push(error) },
    quietWithTextMs: 5,
  })
  policy.noteFrame()
  await sleep(20)
  policy.refresh()
  await sleep(20)
  assert.equal(attempts, 1)
  assert.equal(errors.length, 1)
})

test('a rejected onYield result (false) leaves the policy alive for a later frame', async () => {
  let allow = false
  let attempts = 0
  const policy = new YieldPolicy({
    observe: () => observation(),
    onYield: () => { attempts += 1; return allow },
    quietWithTextMs: 10,
  })
  policy.noteFrame()
  await sleep(30)
  assert.equal(attempts, 1)
  assert.equal(policy.yielded, false)
  allow = true
  policy.noteFrame()
  await sleep(30)
  assert.equal(attempts, 2)
  assert.equal(policy.yielded, true)
})

test('stop() prevents a pending window from firing', async () => {
  const { calls, policy } = harness()
  policy.noteFrame()
  policy.stop()
  await sleep(60)
  assert.equal(calls.yields.length, 0)
})
