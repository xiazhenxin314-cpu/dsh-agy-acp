import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { AgyProcessPool } from '../../lib/host/acp/process-pool.js'
import { InFlightAcpTurn } from '../../lib/host/acp/turn-bridge.js'
import { AgyAcpLlmAdapter } from '../../lib/host/adapter/llm-adapter.js'
import { installAcpProxyToolRegistry } from '../../lib/host/tools/proxy-registry.js'
import { apply, inject } from '../../lib/host/index.js'
import { AcpSessionStore } from '../../lib/host/acp/session-store.js'
import { getOptionalService } from '../../lib/host/service-lookup.js'

describe('host code-review regression fixes', () => {
  it('installAcpProxyToolRegistry discovers live agents via agents.list() and disposes cleanly', () => {
    const restricted: unknown[] = []
    const registered: string[] = []
    let restrictionDisposed = 0
    let toolDisposed = 0
    let agentEffectDisposed = 0
    const bus = new Map<string, Function>()

    const agent = {
      id: 's-live',
      session: { id: 's-live', header: {}, surface: { replaceGeneration: 0 } },
      model: { current: () => ({ provider: 'agy-acp', model: 'gemini-4-hydrogen-high' }) },
      ctx: {
        tools: {
          restrict(filter: unknown) {
            restricted.push(filter)
            return () => { restrictionDisposed += 1 }
          },
          register(tool: { name: string }) {
            registered.push(tool.name)
            return () => { toolDisposed += 1 }
          },
        },
        effect(fn: () => () => void) {
          const teardown = fn()
          return () => {
            agentEffectDisposed += 1
            teardown()
          }
        },
      },
    }

    const fakeCtx = {
      logger: { debug() {}, info() {}, warn() {} },
      on(event: string, listener: Function) {
        bus.set(event, listener)
        return () => bus.delete(event)
      },
      agents: { list: () => [agent] },
    }

    const dispose = installAcpProxyToolRegistry(fakeCtx as any, {} as any)
    assert.deepEqual(restricted, [{ allow: [] }])
    assert.equal(registered.length, 7)

    // Toggle back to DSH before Turn 1 and confirm agent effect + tools + restriction all dispose.
    bus.get('session/event')?.(agent.session, { type: 'model/selection', data: { provider: 'deepseek', model: 'v4' } })
    assert.equal(restrictionDisposed, 1)
    assert.equal(toolDisposed, 7)
    assert.equal(agentEffectDisposed, 1)

    dispose()
  })

  it('AgyProcessPool.ensureLink rejects ENOENT cleanly without crashing the host process', async () => {
    const pool = new AgyProcessPool({ logger: { debug() {}, warn() {} } } as any, () => '/nonexistent/agy-missing-bin-xyz', () => {})
    await assert.rejects(() => pool.ensureLink(), (err: any) => {
      assert.equal(err?.code, 'ENOENT')
      return true
    })
    const probe = await pool.probeBinary()
    assert.equal(probe.installed, false)
    await pool.dispose()
  })

  it('InFlightAcpTurn marks isAborted on cancel', async () => {
    let cancelled = 0
    const turn = new InFlightAcpTurn('s1', 1, 'acp-1', async () => { cancelled += 1 })
    assert.equal(turn.isAborted, false)
    await turn.cancel()
    assert.equal(turn.isAborted, true)
    assert.equal(cancelled, 1)
  })

  it('AgyAcpLlmAdapter.streamAuxiliary settles cleanly on signal abort even when remote stalls', async () => {
    const cancelCalls: string[] = []
    const fakeLink = {
      catalog: { models: [], modelOptionId: null, thoughtOptionId: null, modeOptionId: null },
      newSession: async () => ({ sessionId: 'aux-1' }),
      registerSession: (_id: string, cb: { onUpdate: (u: any) => void }) => {
        cb.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'partial' } })
        return () => {}
      },
      prompt: () => new Promise(() => {}), // hangs intentionally
      cancel: async (id: string) => { cancelCalls.push(id) },
    }
    const fakePool = {
      ensureLink: async () => fakeLink,
    }
    const adapter = new AgyAcpLlmAdapter({ logger: { warn() {}, debug() {} } } as any, fakePool as any, {} as any, {} as any)
    const ac = new AbortController()
    const chunks: any[] = []
    const iter = adapter.stream({
      provider: 'agy-acp',
      model: 'gemini-4-hydrogen-high',
      purpose: 'session-title',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] } as any],
      signal: ac.signal,
    })

    const first = await iter[Symbol.asyncIterator]().next()
    chunks.push(first.value)
    const second = await iter[Symbol.asyncIterator]().next()
    chunks.push(second.value)
    ac.abort()

    for await (const c of iter) chunks.push(c)
    assert.deepEqual(cancelCalls, ['aux-1'])
    assert.equal(chunks.some((c) => c.type === 'block-end'), true)
    assert.equal(chunks.at(-1)?.type, 'finish')
    assert.equal(chunks.at(-1)?.reason?.kind, 'aborted')
  })

  it('host plugin inject declares only real Cordis services and activates cleanly with optional services deferred', async () => {
    assert.equal(Array.isArray(inject), true)
    assert.deepEqual([...inject], ['llm', 'agents', 'sessionProjections'])
    assert.equal((inject as readonly string[]).includes('required'), false)
    assert.equal((inject as readonly string[]).includes('optional'), false)

    const injectedServices: string[][] = []
    const effectTeardowns: Array<() => void> = []
    let registeredAdapters = 0
    const registeredProjectionKeys: string[] = []

    const fakeCtx = {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      emit() {},
      on() {
        return () => {}
      },
      effect(fn: () => (() => void) | void) {
        const td = fn()
        if (typeof td === 'function') effectTeardowns.push(td)
        return () => td?.()
      },
      inject(deps: string[], fn: (c: any) => void) {
        injectedServices.push(deps)
        if (deps.includes('webServer')) {
          fn({ ...fakeCtx, webServer: { register: () => () => {} } })
        }
        return { dispose: () => {} }
      },
      llm: {
        registerAdapter() {
          registeredAdapters += 1
          return () => {}
        },
      },
      agents: { list: () => [] },
      sessionProjections: {
        async register(def: { key: string }) {
          registeredProjectionKeys.push(def.key)
          return {
            async get() {
              return undefined
            },
            async dispose() {},
          }
        },
      },
    }

    apply(fakeCtx as any, { agyBin: '/nonexistent/agy', strictSingleModelLock: false } as any)
    await new Promise((resolve) => setTimeout(resolve, 20))

    assert.equal(registeredAdapters, 1)
    assert.equal(registeredProjectionKeys.length, 2)
    assert.deepEqual(registeredProjectionKeys.sort(), ['agyAcpRuntime', 'agyAcpTelemetry'])
    assert.equal(
      injectedServices.some((deps) => deps.includes('webServer')),
      true,
    )

    for (const td of effectTeardowns) td()
  })

  it('optional service lookup never throws "cannot get property without inject" under strict Cordis proxies', async () => {
    const strictCtx = new Proxy(
      {
        logger: { debug() {}, info() {}, warn() {} },
        get(name: string) {
          return name === 'storageDomain' ? undefined : undefined
        },
      },
      {
        get(target, prop) {
          if (prop in target) return (target as any)[prop]
          throw new Error(`cannot get property "${String(prop)}" without inject`)
        },
      },
    )
    assert.equal(getOptionalService(strictCtx, 'storageDomain'), undefined)
    const store = new AcpSessionStore(strictCtx as any)
    await store.init()
    await store.close()
  })
})
