import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createAgyRuntimeProjectionDefinition } from '../../lib/host/gate/projection.js'
import { evaluateModelSwitchGate, FamilyDefaultTracker, installRpcModelGate } from '../../lib/host/gate/rpc-gate.js'
import { installExecutionBackstopGate } from '../../lib/host/gate/step-gate.js'

const AGY = 'agy-acp'
const DSH = 'deepseek'

function runtimeState(overrides: Record<string, unknown> = {}): Record<string, any> {
  return {
    locked: false,
    turnStarted: false,
    family: null,
    lockedProvider: null,
    lockedModel: null,
    pendingProvider: null,
    pendingModel: null,
    ...overrides,
  }
}

const pendingAgy = () => runtimeState({ pendingProvider: AGY, pendingModel: 'm1' })
const lockedAgy = () => runtimeState({ locked: true, turnStarted: true, family: AGY, lockedProvider: AGY, lockedModel: 'm1' })

const selection = (provider: string, model: string) => ({ type: 'model/selection', data: { provider, model } })
const turnStart = () => ({ type: 'turn/start', data: {} })
const userMessage = (kind = 'user') => ({ type: 'user/message', data: { source: { kind } } })
const requestHeader = (provider: string, model: string) => ({ type: 'request/header', data: { header: { config: { provider, model } } } })

function fakeEventBus() {
  const listeners = new Map<string, Function>()
  return {
    listeners,
    on(event: string, listener: Function) {
      listeners.set(event, listener)
      return () => listeners.delete(event)
    },
  }
}

function fakeAgent(id = 's1', current?: { provider: string; model: string }) {
  const listeners = new Map<string, Function>()
  return {
    id,
    session: { header: {}, surface: { replaceGeneration: 0 } },
    model: { current: () => current },
    ctx: {
      listeners,
      on(event: string, listener: Function) {
        listeners.set(event, listener)
        return () => {
          listeners.delete(event)
        }
      },
      effect(effect: () => void) {
        effect()
      },
    },
  }
}

function rpcHarness(options: { state?: () => Record<string, any>; agent?: ReturnType<typeof fakeAgent>; strict?: boolean }) {
  const bus = fakeEventBus()
  const selectCalls: any[] = []
  const original = async function original(request: any) {
    selectCalls.push(request)
    return { ok: true, request }
  }
  const controller = { selectModel: original as typeof original }
  const fakeCtx = {
    logger: { debug() {}, info() {}, warn() {} },
    on: bus.on,
    sessionController: controller,
    agents: {
      get: (id: unknown) => (options.agent && String(id) === options.agent.id ? options.agent : undefined),
      list: () => (options.agent ? [options.agent] : []),
    },
  }
  const tracker = new FamilyDefaultTracker()
  const dispose = installRpcModelGate(fakeCtx as any, { stateOf: options.state ?? (() => runtimeState()) } as any, () => options.strict ?? false, tracker)
  return { bus, controller, original, selectCalls, tracker, dispose }
}

function stepHarness(options: { state: () => Record<string, any>; agent?: ReturnType<typeof fakeAgent>; strict?: boolean }) {
  const bus = fakeEventBus()
  const fakeCtx = {
    logger: { debug() {}, info() {}, warn() {} },
    on: bus.on,
    agents: { list: () => (options.agent ? [options.agent] : []) },
  }
  const dispose = installExecutionBackstopGate(fakeCtx as any, { stateOf: options.state } as any, () => options.strict ?? false)
  return { bus, dispose, agentCtx: options.agent?.ctx }
}

async function collect(iterable: AsyncIterable<unknown>): Promise<unknown[]> {
  const chunks: unknown[] = []
  for await (const chunk of iterable) chunks.push(chunk)
  return chunks
}

describe('agy runtime projection', () => {
  it('starts blank and exposes the strict-lock flag from its provider', () => {
    const definition = createAgyRuntimeProjectionDefinition(() => true)
    assert.deepEqual(definition.wire.view(definition.init({ id: 's1' } as any, 0)), {
      locked: false,
      family: null,
      lockedProvider: null,
      lockedModel: null,
      strictSingleModelLock: true,
      cordisEnabled: false,
    })
  })

  it('surfaces a pending selection without locking the session', () => {
    const definition = createAgyRuntimeProjectionDefinition(() => false)
    const state = definition.apply(definition.init({ id: 's1' } as any, 0), selection(AGY, 'm1') as any)
    assert.equal(state.locked, false)
    assert.deepEqual(definition.wire.view(state), {
      locked: false,
      family: AGY,
      lockedProvider: AGY,
      lockedModel: 'm1',
      strictSingleModelLock: false,
      cordisEnabled: false,
    })
  })

  it('locks family and route on the first real user message, then ignores selections', () => {
    const definition = createAgyRuntimeProjectionDefinition(() => false)
    const state = definition.apply(pendingAgy(), userMessage() as any)
    assert.equal(state.locked, true)
    assert.equal(state.turnStarted, false)
    assert.equal(state.family, AGY)
    assert.deepEqual([state.lockedProvider, state.lockedModel], [AGY, 'm1'])
    assert.equal(definition.apply(state, selection(DSH, 'd1') as any), state)
  })

  it('locks on turn/start and pins the pending route', () => {
    const definition = createAgyRuntimeProjectionDefinition(() => false)
    const state = definition.apply(pendingAgy(), turnStart() as any)
    assert.deepEqual(
      [state.locked, state.turnStarted, state.family, state.lockedProvider, state.lockedModel],
      [true, true, AGY, AGY, 'm1'],
    )
  })

  it('locks and pins the route from the first request header', () => {
    const definition = createAgyRuntimeProjectionDefinition(() => false)
    const state = definition.apply(definition.init(), requestHeader(DSH, 'd1') as any)
    assert.deepEqual([state.locked, state.turnStarted, state.family], [true, true, 'dsh'])
    assert.deepEqual(definition.apply(state, requestHeader(AGY, 'other') as any), state)
  })

  it('ignores message sources that are not the real user', () => {
    const definition = createAgyRuntimeProjectionDefinition(() => false)
    const base = pendingAgy()
    const state = definition.apply(base, userMessage('system') as any)
    assert.equal(state, base)
    assert.equal(state.locked, false)
  })
})

describe('evaluateModelSwitchGate', () => {
  const evaluate = (state: Record<string, any>, nextProvider: string, nextModel: string, strictSingleModelLock = false) =>
    evaluateModelSwitchGate({ state: state as any, activeSelection: undefined, nextProvider, nextModel, strictSingleModelLock })

  it('allows any family before Turn 1', () => {
    assert.deepEqual(evaluate(runtimeState(), AGY, 'm1'), { allowed: true, lockedFamily: null })
    assert.deepEqual(evaluate(pendingAgy(), DSH, 'd1', true), { allowed: true, lockedFamily: null })
  })

  it('allows same-family switches after Turn 1', () => {
    assert.deepEqual(evaluate(lockedAgy(), AGY, 'm2'), { allowed: true, lockedFamily: AGY })
    assert.equal(evaluate(runtimeState({ locked: true, family: 'dsh', lockedProvider: DSH, lockedModel: 'd1' }), DSH, 'd2').allowed, true)
  })

  it('blocks cross-family switches after Turn 1 with a restart-the-session reason', () => {
    const decision = evaluate(lockedAgy(), DSH, 'd1')
    assert.equal(decision.allowed, false)
    assert.equal(decision.lockedFamily, AGY)
    assert.match(decision.reason ?? '', /locked to "agy-acp" after Turn 1/)
    assert.match(decision.reason ?? '', /deepseek\/d1/)
  })

  it('allows same-family model changes unless the strict single-model lock is on', () => {
    assert.equal(evaluate(lockedAgy(), AGY, 'm2', false).allowed, true)
    const strict = evaluate(lockedAgy(), AGY, 'm2', true)
    assert.equal(strict.allowed, false)
    assert.match(strict.reason ?? '', /strictly locked to "agy-acp\/m1"/)
    assert.equal(evaluate(lockedAgy(), AGY, 'm1', true).allowed, true)
  })

  it('falls back to the active selection when the projection carries no route', () => {
    const decision = evaluateModelSwitchGate({
      state: runtimeState({ locked: true }) as any,
      activeSelection: { provider: DSH, model: 'd1' },
      nextProvider: AGY,
      nextModel: 'm1',
      strictSingleModelLock: false,
    })
    assert.deepEqual([decision.allowed, decision.lockedFamily], [false, 'dsh'])
  })

  it('allows the switch when no family can be determined', () => {
    assert.deepEqual(evaluate(runtimeState({ locked: true }), AGY, 'm1', true), { allowed: true, lockedFamily: null })
  })
})

describe('FamilyDefaultTracker', () => {
  it('keeps one default per family without cross-family pollution', () => {
    const tracker = new FamilyDefaultTracker()
    tracker.record({ provider: DSH, model: 'd1', reasoningEffort: 'high' })
    assert.deepEqual(tracker.getDshDefault(), { provider: DSH, model: 'd1', reasoningEffort: 'high' })
    assert.equal(tracker.getAgyDefault(), null)

    tracker.record({ provider: AGY, model: 'm1' })
    assert.deepEqual(tracker.getAgyDefault(), { provider: AGY, model: 'm1' })
    assert.deepEqual(tracker.getDshDefault(), { provider: DSH, model: 'd1', reasoningEffort: 'high' })
  })

  it('keeps instances isolated and ignores empty selections', () => {
    const first = new FamilyDefaultTracker()
    const second = new FamilyDefaultTracker()
    first.record({ provider: AGY, model: 'm1' })
    first.record({ provider: '', model: 'noise' })
    first.record(undefined)
    assert.equal(second.getAgyDefault(), null)
    assert.equal(second.getDshDefault(), null)
    assert.deepEqual(first.getAgyDefault(), { provider: AGY, model: 'm1' })
  })
})

describe('installRpcModelGate', () => {
  it('rejects a cross-family selectModel with a remote error and never reaches the original', async () => {
    const harness = rpcHarness({ state: lockedAgy, agent: fakeAgent('s1', { provider: AGY, model: 'm1' }) })
    assert.notEqual(harness.controller.selectModel, harness.original)

    await assert.rejects(
      () => harness.controller.selectModel({ sessionId: 's1', provider: DSH, model: 'd1' }),
      (error: any) => {
        assert.equal(error.code, 'session/model-unavailable')
        assert.match(error.message, /cross-engine switch to "dsh"/)
        return true
      },
    )
    assert.equal(harness.selectCalls.length, 0)
    assert.equal(harness.tracker.getDshDefault(), null)
  })

  it('passes same-family selections through and records the family default', async () => {
    const harness = rpcHarness({ state: lockedAgy, agent: fakeAgent('s1', { provider: AGY, model: 'm1' }) })
    const result = await harness.controller.selectModel({ sessionId: 's1', provider: AGY, model: 'm2' })
    assert.deepEqual(result, { ok: true, request: { sessionId: 's1', provider: AGY, model: 'm2' } })
    assert.deepEqual(harness.tracker.getAgyDefault(), { provider: AGY, model: 'm2' })
    assert.equal(harness.tracker.getDshDefault(), null)
  })

  it('restores the original adapter on dispose', async () => {
    const harness = rpcHarness({ state: lockedAgy, agent: fakeAgent('s1', { provider: AGY, model: 'm1' }) })
    harness.dispose()
    assert.equal(harness.controller.selectModel, harness.original)
    await harness.controller.selectModel({ sessionId: 's1', provider: DSH, model: 'd1' })
    assert.equal(harness.selectCalls.length, 1)
    assert.equal(harness.bus.listeners.size, 0)
  })
})

describe('installExecutionBackstopGate', () => {
  it('rejects a cross-family pre-step and forwards allowed steps', async () => {
    const agent = fakeAgent('s1', { provider: AGY, model: 'm1' })
    const harness = stepHarness({ state: lockedAgy, agent, strict: false })
    const preStep = agent.ctx.listeners.get('agent/pre-step') as any
    assert.equal(typeof preStep, 'function')

    const next = async () => ({ kind: 'continue' })
    assert.deepEqual(await preStep({ modelSelection: { provider: DSH, model: 'd1' } }, next), { kind: 'reject' })
    assert.deepEqual(await preStep({ modelSelection: { provider: AGY, model: 'm2' } }, next), { kind: 'continue' })
    harness.dispose()
  })

  it('throws SESSION_FAMILY_LOCKED from llm/stream for locked sessions only', async () => {
    const agent = fakeAgent('s1', { provider: AGY, model: 'm1' })
    const harness = stepHarness({ state: lockedAgy, agent, strict: false })
    const streamGuard = harness.bus.listeners.get('llm/stream') as any
    assert.equal(typeof streamGuard, 'function')

    const finish = async function* () {
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
    assert.throws(
      () => streamGuard({ provider: DSH, model: 'd1', sessionId: 's1' }, finish),
      (error: any) => {
        assert.equal(error.failure?.code ?? error.code, 'SESSION_FAMILY_LOCKED')
        return true
      },
    )
    assert.deepEqual(await collect(streamGuard({ provider: DSH, model: 'd1', sessionId: 's1', purpose: 'compaction' }, finish)), [
      { type: 'finish', reason: { kind: 'stop' } },
    ])
    assert.deepEqual(await collect(streamGuard({ provider: DSH, model: 'd1' }, finish)), [{ type: 'finish', reason: { kind: 'stop' } }])
    harness.dispose()
  })

  it('releases every listener on dispose', () => {
    const agent = fakeAgent('s1')
    const harness = stepHarness({ state: lockedAgy, agent, strict: false })
    assert.equal(typeof agent.ctx.listeners.get('agent/pre-step'), 'function')
    harness.dispose()
    assert.equal(agent.ctx.listeners.has('agent/pre-step'), false)
    assert.equal(harness.bus.listeners.size, 0)
  })
})
