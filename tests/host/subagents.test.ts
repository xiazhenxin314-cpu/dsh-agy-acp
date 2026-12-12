/**
 * Adversarial & contract test suite for `@xiaoxia/dsh-agy-acp/subagents`.
 *
 * Covers all 6 first-principles invariants + regression proofs for F1–F9:
 * 1. Decoupled model pool (works without `./provider` active) & 4-tier route resolution;
 * 2. Zero `agy-acp` leakage into DSH `ReactLoopAgent` at depth 0 -> 1;
 * 3. Native `ctx.subagents` (`provider: 'spawn'`, `delivery: 'caller'`) inheriting `maxDepth` & `maxActiveSubagents`;
 * 4. Cross-turn MCP tenant abort decoupling (`dsh_subagent_spawn` returns immediately; late settlement survives turn end);
 * 5. Single main loop invariant (`agent.send` intercepts `agent-message` without waking native `ReactLoopAgent`);
 * 6. Non-user Reactive Wakeup channel (busy batching, non-destructive requeue, `QueueDock` isolation, parent Stop does NOT suppress subagent wakeup, `releaseSession` stops late wakeups);
 * 7. Owner-only `/api/agy-acp-subagents/*` HTTP route, config validation (rejecting `agy-acp` & control chars), hot-reload overlap, TOCTOU startActivation fence, and exact-ID/active-name resolution.
 */
import assert from 'node:assert/strict'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { describe, it } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { StandaloneActivity } from '../../lib/host/driver/agent-activity.js'
import { AcpWakeupQueue, buildSubagentWakeupMessage, isSubagentWakeupMessage } from '../../lib/host/driver/wakeup-queue.js'
import { registerProviderActivation } from '../../lib/host/provider-state.js'
import { registerSubagentsWebRoutes } from '../../lib/host/routes/subagents-api.js'
import { createSubagentsWriter, parseDefaultSubagentModelInput } from '../../lib/host/subagents-config.js'
import {
  clearSubagentsSession,
  registerSubagentsRuntime,
  subscribeSubagentWakeups,
  type SubagentWakeupEvent,
} from '../../lib/host/subagents-host.js'
import { getSubmodulesStatus } from '../../lib/host/submodules/registry.js'
import { listSelectableSubagentModels, resolveSubagentRoute } from '../../lib/host/subagents/model-resolver.js'
import { createSubagentsRuntime } from '../../lib/host/subagents/runtime.js'

function createFakeLlmContext(opts?: {
  readonly models?: readonly {
    readonly provider: string
    readonly model: string
    readonly name?: string
    /** Reasoning efforts the live model advertises; omit for `medium`, `[]` for a non-reasoning model. */
    readonly efforts?: readonly { readonly id: string; readonly name: string }[]
  }[]
  readonly subagentPolicy?: {
    readonly allowed?: readonly { readonly provider: string; readonly model: string }[]
    readonly defaultRoute?: { readonly provider: string; readonly model: string }
  }
  readonly resolveCallConfig?: (input: { provider: string; model: string; reasoningEffort?: string }) => Promise<void>
  readonly subagents?: Record<string, unknown>
  readonly sessions?: Record<string, unknown>
  readonly webServer?: Record<string, unknown>
}) {
  const models = opts?.models ?? [
    { provider: 'deepseek', model: 'deepseek-chat', name: 'DeepSeek Chat' },
    { provider: 'openai', model: 'gpt-5.2', name: 'GPT-5.2' },
  ]
  const providers = [...new Set(models.map((m) => m.provider))].map((id) => ({ id, name: id.toUpperCase() }))
  const effortsOf = (model: (typeof models)[number]) => model.efforts ?? [{ id: 'medium', name: 'Medium' }]
  const services: Record<string, unknown> = {
    llm: {
      listProviders: () => providers,
      listModels: async (providerId: string) =>
        models
          .filter((m) => m.provider === providerId)
          .map((m) => ({
            id: m.model,
            name: m.name ?? m.model,
            contextWindow: 128_000,
            reasoning: { efforts: [{ id: 'medium', name: 'Medium' }], defaultEffort: 'medium' },
          })),
      // The catalog reads efforts from `resolveModelInfo`, so this is what decides
      // whether a persisted `reasoningEffort` is still valid for the model.
      resolveModelInfo: async (providerId: string, modelId: string) => {
        const model = models.find((m) => m.provider === providerId && m.model === modelId)
        if (!model) return undefined
        const efforts = effortsOf(model)
        return {
          context: { contextWindow: 128_000 },
          inputModalities: ['text'],
          reasoning: { efforts, ...(efforts.length > 0 ? { defaultEffort: efforts[0]!.id } : {}) },
        }
      },
      resolveCallConfig: opts?.resolveCallConfig ?? (async () => ({})),
    },
    ...(opts?.subagentPolicy
      ? {
          subagentModelSelection: {
            allowedRoutes: () => opts.subagentPolicy!.allowed,
            defaultRoute: () => opts.subagentPolicy!.defaultRoute,
          },
        }
      : {}),
    ...(opts?.subagents ? { subagents: opts.subagents } : {}),
    ...(opts?.sessions ? { sessions: opts.sessions } : {}),
    ...(opts?.webServer ? { webServer: opts.webServer } : {}),
  }
  return {
    get: (key: string) => services[key],
    logger: { warn: () => {}, debug: () => {}, info: () => {} },
  } as unknown as Context
}

function createFakeConfigWriter(initial: { provider: string; model: string; reasoningEffort?: string } | null = null) {
  let current = initial
  const config = {
    defaultModel: {
      get: () => current,
      set: (v: typeof current) => { current = v },
    },
  }
  return createSubagentsWriter({
    config: config as never,
    getEntry: () => undefined,
    getEditor: () => undefined,
  })
}

function createFakeAgent(id = 'sess-root'): Agent {
  return {
    id,
    status: 'idle',
    model: { current: () => ({ provider: 'agy-acp', model: 'gemini-4' }) },
    session: { header: { id, origin: 'user', delegationDepth: 0 } },
    inbox: { nextStep: [], nextTurn: [] },
    send: () => {},
    whenIdle: async () => {},
    runMaintenance: async (fn: (s: AbortSignal) => Promise<unknown>) => fn(new AbortController().signal),
  } as unknown as Agent
}

/** A child -> parent `send_message` delivery exactly as DSH records it. */
function agentMessageToParent(text: string, senderSessionId: string): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'agent-message', form: 'relay', senderSessionId } as unknown as UserMessage['source'],
  })
}

function textOf(message: UserMessage | undefined): string {
  if (!message) return ''
  return message.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n')
}

describe('subagents: decoupled model pool & 4-tier route resolver', () => {
  it('works with ./provider completely disabled by reading live ctx.llm directly', async () => {
    const ctx = createFakeLlmContext()
    const pool = await listSelectableSubagentModels(ctx)
    assert.equal(pool.allowlistSource, 'all-dsh-llm')
    assert.equal(pool.selectableModels.length, 2)

    const resolved = await resolveSubagentRoute({
      ctx,
      requested: {},
      agyDefaultModel: null,
    })
    assert.deepEqual(resolved, { provider: 'deepseek', model: 'deepseek-chat', source: 'pool-first' })
  })

  it('intersects with ./provider allowlist when ./provider is active and non-empty', async () => {
    const ctx = createFakeLlmContext()
    const release = registerProviderActivation({
      ensureBridgedLink: async () => { throw new Error('unused') },
      isModelAllowlisted: (ref) => ref.provider === 'openai' && ref.model === 'gpt-5.2',
      listAllowlistedModels: () => [{ provider: 'openai', model: 'gpt-5.2' }],
    })
    try {
      const pool = await listSelectableSubagentModels(ctx)
      assert.equal(pool.allowlistSource, 'provider-allowlist')
      assert.deepEqual(pool.selectableModels.map((m) => `${m.provider}/${m.model}`), ['openai/gpt-5.2'])

      await assert.rejects(
        () => resolveSubagentRoute({ ctx, requested: { provider: 'deepseek', model: 'deepseek-chat' }, agyDefaultModel: null }),
        /not available in the current DSH subagent model pool/,
      )
    } finally {
      release()
    }
  })

  it('enforces exact 4-tier priority: explicit > agy settings default > dsh default > pool first', async () => {
    const ctx = createFakeLlmContext({
      models: [
        { provider: 'deepseek', model: 'deepseek-chat' },
        { provider: 'openai', model: 'gpt-5.2' },
        { provider: 'anthropic', model: 'claude-4' },
      ],
      subagentPolicy: {
        allowed: [
          { provider: 'deepseek', model: 'deepseek-chat' },
          { provider: 'openai', model: 'gpt-5.2' },
          { provider: 'anthropic', model: 'claude-4' },
        ],
        defaultRoute: { provider: 'anthropic', model: 'claude-4' },
      },
    })

    const r1 = await resolveSubagentRoute({
      ctx,
      requested: { provider: 'openai', model: 'gpt-5.2', reasoningEffort: 'high' },
      agyDefaultModel: { provider: 'deepseek', model: 'deepseek-chat' },
    })
    assert.equal(r1.source, 'explicit')
    assert.equal(r1.provider, 'openai')
    assert.equal(r1.reasoningEffort, 'high')

    const r2 = await resolveSubagentRoute({
      ctx,
      requested: {},
      agyDefaultModel: { provider: 'deepseek', model: 'deepseek-chat' },
    })
    assert.equal(r2.source, 'agy-settings-default')
    assert.equal(r2.provider, 'deepseek')

    const r3 = await resolveSubagentRoute({
      ctx,
      requested: {},
      agyDefaultModel: null,
    })
    assert.equal(r3.source, 'dsh-settings-default')
    assert.equal(r3.provider, 'anthropic')
  })

  it('E1: forwards a persisted agyDefaultModel.reasoningEffort the model still offers', async () => {
    const ctx = createFakeLlmContext()
    const resolved = await resolveSubagentRoute({
      ctx,
      requested: {},
      agyDefaultModel: { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'medium' },
    })
    assert.equal(resolved.source, 'agy-settings-default')
    assert.equal(resolved.reasoningEffort, 'medium')
  })

  it('E1 P0: drops a stale persisted reasoningEffort instead of bricking every default spawn', async () => {
    const ctx = createFakeLlmContext()
    const warnings: string[] = []
    ;(ctx as unknown as { logger: { warn: (message: string) => void } }).logger.warn = (message: string) => {
      warnings.push(message)
    }
    const resolved = await resolveSubagentRoute({
      ctx,
      requested: {},
      agyDefaultModel: { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'unsupported-turbo' },
    })
    assert.equal(resolved.source, 'agy-settings-default')
    assert.equal(resolved.provider, 'deepseek')
    assert.equal(resolved.reasoningEffort, undefined)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0]!, /unsupported-turbo/)

    // A non-reasoning model (`efforts: []`) must degrade the same way.
    const noEffortCtx = createFakeLlmContext({ models: [{ provider: 'deepseek', model: 'deepseek-chat', efforts: [] }] })
    const noEffort = await resolveSubagentRoute({
      ctx: noEffortCtx,
      requested: {},
      agyDefaultModel: { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'medium' },
    })
    assert.equal(noEffort.reasoningEffort, undefined)

    // An AGY-explicit effort stays fail-closed: it reaches preflight unchanged.
    const seen: (string | undefined)[] = []
    const strictCtx = createFakeLlmContext({
      resolveCallConfig: async (input) => {
        seen.push(input.reasoningEffort)
        throw new Error('UNSUPPORTED_REASONING_EFFORT')
      },
    })
    await assert.rejects(
      () => resolveSubagentRoute({
        ctx: strictCtx,
        requested: { reasoningEffort: 'unsupported-turbo' },
        agyDefaultModel: { provider: 'deepseek', model: 'deepseek-chat' },
      }),
      /UNSUPPORTED_REASONING_EFFORT/,
    )
    assert.deepEqual(seen, ['unsupported-turbo'])
  })

  it('blocks agy-acp leakage, partial args, empty pools, and failed preflight checks', async () => {
    const ctx = createFakeLlmContext()
    await assert.rejects(
      () => resolveSubagentRoute({ ctx, requested: { provider: 'agy-acp', model: 'gemini-4' }, agyDefaultModel: null }),
      /cannot be used as a DSH subagent route/,
    )
    await assert.rejects(
      () => resolveSubagentRoute({ ctx, requested: { provider: 'deepseek' }, agyDefaultModel: null }),
      /must both be provided together/,
    )

    const emptyCtx = createFakeLlmContext({ models: [] })
    await assert.rejects(
      () => resolveSubagentRoute({ ctx: emptyCtx, requested: {}, agyDefaultModel: null }),
      /no selectable DSH ctx\.llm models/,
    )

    const failingPreflightCtx = createFakeLlmContext({
      resolveCallConfig: async () => { throw new Error('missing api key') },
    })
    await assert.rejects(
      () => resolveSubagentRoute({ ctx: failingPreflightCtx, requested: {}, agyDefaultModel: null }),
      /missing api key/,
    )
  })
})

describe('subagents: native ctx.subagents runtime & 5 MCP tools', () => {
  it('spawns with provider="spawn", delivery="caller", dynamic maxDepth, and survives turn-scoped MCP signal abort', async () => {
    let capturedSpec: Record<string, unknown> | undefined
    let resolveChild!: (v: { stopReason: string; output: { type: string; text: string }[] }) => void
    const childPromise = new Promise<{ stopReason: string; output: { type: string; text: string }[] }>((r) => {
      resolveChild = r
    })
    let disposedCount = 0

    const ctx = createFakeLlmContext({
      subagents: {
        resolveMaxDepth: () => 2,
        startActivation: async (spec: Record<string, unknown>) => {
          capturedSpec = spec
          return {
            childId: 'child-1',
            name: 'researcher',
            result: childPromise,
            dispose: async () => { disposedCount += 1 },
          }
        },
        sendMessage: async () => 'msg-1',
        interrupt: () => {},
        listDescendants: async () => [
          { id: 'child-1', name: 'researcher', status: 'running', depth: 1 },
          { id: 'grand-1', name: 'researcher/agent-1', status: 'running', depth: 2 },
        ],
      },
    })

    const writer = createFakeConfigWriter({ provider: 'openai', model: 'gpt-5.2' })
    const runtime = createSubagentsRuntime({ ctx, writer })
    const releaseReg = registerSubagentsRuntime(runtime)
    const wakeups: SubagentWakeupEvent[] = []
    const unsubWake = subscribeSubagentWakeups((e) => wakeups.push(e))

    try {
      assert.equal(getSubmodulesStatus().subagentsPluginEnabled, true)
      const agent = createFakeAgent('sess-root')

      const turnController = new AbortController()
      const spawnRes = await runtime.callTool(
        'sess-root',
        agent,
        'dsh_subagent_spawn',
        { prompt: 'Analyze auth flow', label: 'Auth audit', name: 'researcher' },
        turnController.signal,
      )
      assert.equal(spawnRes.isError, undefined)
      const parsed = JSON.parse(spawnRes.content[0]!.text) as Record<string, unknown>
      assert.equal(parsed.status, 'started')
      assert.equal(parsed.name, 'researcher')
      assert.equal(parsed.provider, 'openai')
      assert.equal(parsed.model, 'gpt-5.2')
      assert.equal(parsed.routeSource, 'agy-settings-default')

      assert.equal(capturedSpec?.provider, 'spawn')
      assert.equal(capturedSpec?.delivery, 'caller')
      assert.equal(capturedSpec?.maxDepth, 2)
      assert.deepEqual(capturedSpec?.agentOptions, { provider: 'openai', model: 'gpt-5.2' })

      turnController.abort(new Error('MCP tenant released'))

      const listRes = await runtime.callTool('sess-root', agent, 'dsh_subagent_list', {}, new AbortController().signal)
      const listed = JSON.parse(listRes.content[0]!.text) as { subagents: { depth: number }[] }
      assert.equal(listed.subagents.length, 2)
      assert.equal(listed.subagents[1]!.depth, 2)

      resolveChild({ stopReason: 'completed', output: [{ type: 'text', text: 'Audit complete: 0 critical bugs.' }] })
      await new Promise((r) => setTimeout(r, 15))
      assert.equal(wakeups.length, 1)
      assert.equal(wakeups[0]!.parentSessionId, 'sess-root')
      assert.equal(wakeups[0]!.childName, 'researcher')
      assert.match(wakeups[0]!.text, /Audit complete: 0 critical bugs\./)
      // Without a readable child log the O1 flag stays conservatively false.
      assert.equal(wakeups[0]!.messagedParentLast, false)
      assert.equal(wakeups[0]!.stopReason, 'completed')

      runtime.clearSession('sess-root')
      assert.equal(disposedCount, 0)
    } finally {
      unsubWake()
      releaseReg()
      await runtime.dispose()
      assert.equal(getSubmodulesStatus().subagentsPluginEnabled, false)
    }
  })

  it('disposes active child and suppresses late wakeup when root session is closed via clearSession', async () => {
    let resolveChild!: (v: { stopReason: string; output: { type: string; text: string }[] }) => void
    const childPromise = new Promise<{ stopReason: string; output: { type: string; text: string }[] }>((r) => {
      resolveChild = r
    })
    let disposed = false

    const ctx = createFakeLlmContext({
      subagents: {
        startActivation: async () => ({
          childId: 'child-2',
          name: 'agent-1',
          result: childPromise,
          dispose: async () => { disposed = true },
        }),
      },
    })
    const runtime = createSubagentsRuntime({ ctx, writer: createFakeConfigWriter() })
    const wakeups: SubagentWakeupEvent[] = []
    runtime.subscribeWakeup((e) => wakeups.push(e))

    await runtime.callTool('sess-closing', createFakeAgent('sess-closing'), 'dsh_subagent_spawn', { prompt: 'Work' }, new AbortController().signal)
    runtime.clearSession('sess-closing')
    assert.equal(disposed, true)

    resolveChild({ stopReason: 'cancelled', output: [{ type: 'text', text: 'Late output' }] })
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(wakeups.length, 0)
    await runtime.dispose()
  })

  it('F2 regression: disposes activation immediately if clearSession races with in-flight startActivation', async () => {
    let releaseStart!: () => void
    const startGate = new Promise<void>((r) => { releaseStart = r })
    let disposed = false
    let resolveChild!: (v: { stopReason: string; output: { type: string; text: string }[] }) => void
    const childPromise = new Promise<{ stopReason: string; output: { type: string; text: string }[] }>((r) => {
      resolveChild = r
    })

    const ctx = createFakeLlmContext({
      subagents: {
        startActivation: async () => {
          await startGate
          return {
            childId: 'child-race',
            name: 'racer',
            result: childPromise,
            dispose: async () => { disposed = true },
          }
        },
      },
    })
    const runtime = createSubagentsRuntime({ ctx, writer: createFakeConfigWriter() })
    const wakeups: SubagentWakeupEvent[] = []
    runtime.subscribeWakeup((e) => wakeups.push(e))

    const spawnPromise = runtime.callTool(
      'sess-race',
      createFakeAgent('sess-race'),
      'dsh_subagent_spawn',
      { prompt: 'In-flight spawn' },
      new AbortController().signal,
    )
    await new Promise((r) => setTimeout(r, 10))
    runtime.clearSession('sess-race')
    releaseStart()

    const res = await spawnPromise
    assert.equal(res.isError, true)
    assert.equal(disposed, true)

    resolveChild({ stopReason: 'completed', output: [{ type: 'text', text: 'Should never wake' }] })
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(wakeups.length, 0)
    await runtime.dispose()
  })

  it('O1: flags messagedParentLast when the child\'s final turn ends with send_message to lead', async () => {
    let resolveChild!: (v: { stopReason: string; output: { type: string; text: string }[] }) => void
    const childPromise = new Promise<{ stopReason: string; output: { type: string; text: string }[] }>((r) => {
      resolveChild = r
    })
    // A real child log: the last turn's last tool call is `send_message` addressed to `lead`.
    const childEvents = [
      { type: 'turn/start', seq: 0, time: 0, data: { turn: 1 } },
      {
        type: 'tool/call',
        seq: 1,
        time: 0,
        data: { turn: 1, step: 0, callId: 'call-1', name: 'send_message', arguments: JSON.stringify({ agent: 'lead', message: '已把结果汇报给 lead。' }) },
      },
      { type: 'tool/result', seq: 2, time: 0, data: { turn: 1, step: 0, message: { role: 'tool', blocks: [] } } },
    ]
    const ctx = createFakeLlmContext({
      sessions: {
        get: (id: string) => (id === 'child-1'
          ? { seq: childEvents.length, readEvents: async () => childEvents }
          : undefined),
      },
      subagents: {
        startActivation: async () => ({
          childId: 'child-1',
          name: 'researcher',
          result: childPromise,
          dispose: async () => {},
        }),
        listDescendants: async () => [],
      },
    })
    const runtime = createSubagentsRuntime({
      ctx,
      writer: createFakeConfigWriter({ provider: 'openai', model: 'gpt-5.2' }),
    })
    const wakeups: SubagentWakeupEvent[] = []
    const unsub = runtime.subscribeWakeup((e) => wakeups.push(e))
    try {
      const spawned = await runtime.callTool(
        'sess-root',
        createFakeAgent('sess-root'),
        'dsh_subagent_spawn',
        { prompt: 'Implement O1' },
        new AbortController().signal,
      )
      assert.equal(spawned.isError, undefined)

      resolveChild({ stopReason: 'completed', output: [{ type: 'text', text: '已把结果汇报给 lead。' }] })
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(wakeups.length, 1)
      assert.equal(wakeups[0]!.messagedParentLast, true)
      assert.equal(wakeups[0]!.stopReason, 'completed')
      assert.equal(wakeups[0]!.body, '已把结果汇报给 lead。')
    } finally {
      unsub()
      await runtime.dispose()
    }
  })

  it('F7 regression: resolves exact childId before name, prefers active over settled, and rejects ambiguous active names', async () => {
    const sentTo: string[] = []
    const ctx = createFakeLlmContext({
      subagents: {
        startActivation: async () => { throw new Error('unused') },
        sendMessage: async (_sender: Agent, targetId: string) => { sentTo.push(targetId) },
        listDescendants: async () => [
          { id: 'c-old', name: 'worker', status: 'completed', depth: 1 },
          { id: 'c-live', name: 'worker', status: 'running', depth: 1 },
          { id: 'dup-1', name: 'dup', status: 'running', depth: 1 },
          { id: 'dup-2', name: 'dup', status: 'running', depth: 2 },
        ],
      },
    })
    const runtime = createSubagentsRuntime({ ctx, writer: createFakeConfigWriter() })
    const agent = createFakeAgent('sess-resolve')

    // Active descendant preferred over completed with same name
    const r1 = await runtime.callTool('sess-resolve', agent, 'dsh_subagent_send_message', { target: 'worker', message: 'ping' }, new AbortController().signal)
    assert.equal(r1.isError, undefined)
    assert.deepEqual(sentTo, ['c-live'])

    // Exact ID selects completed descendant unambiguously
    const r2 = await runtime.callTool('sess-resolve', agent, 'dsh_subagent_send_message', { target: 'c-old', message: 'ping' }, new AbortController().signal)
    assert.equal(r2.isError, undefined)
    assert.deepEqual(sentTo, ['c-live', 'c-old'])

    // Multiple active descendants with same name -> explicit ambiguity error
    const r3 = await runtime.callTool('sess-resolve', agent, 'dsh_subagent_send_message', { target: 'dup', message: 'ping' }, new AbortController().signal)
    assert.equal(r3.isError, true)
    assert.match(r3.content[0]!.text, /Ambiguous subagent name "dup"/)
    await runtime.dispose()
  })

  it('F6 regression: preserves R1 wakeups and fans out clearSubagentsSession across overlapping hot-reload runtimes', async () => {
    let resolveR1!: (v: { stopReason: string; output: { type: string; text: string }[] }) => void
    const r1Promise = new Promise<{ stopReason: string; output: { type: string; text: string }[] }>((r) => { resolveR1 = r })
    let r1Disposed = false
    let r2Disposed = false

    const ctx1 = createFakeLlmContext({
      subagents: {
        startActivation: async () => ({
          childId: 'c-r1',
          name: 'r1-child',
          result: r1Promise,
          dispose: async () => { r1Disposed = true },
        }),
      },
    })
    const ctx2 = createFakeLlmContext({
      subagents: {
        startActivation: async () => ({
          childId: 'c-r2',
          name: 'r2-child',
          result: new Promise(() => {}),
          dispose: async () => { r2Disposed = true },
        }),
      },
    })

    const r1 = createSubagentsRuntime({ ctx: ctx1, writer: createFakeConfigWriter() })
    const r2 = createSubagentsRuntime({ ctx: ctx2, writer: createFakeConfigWriter() })
    const rel1 = registerSubagentsRuntime(r1)
    const wakeups: SubagentWakeupEvent[] = []
    const unsub = subscribeSubagentWakeups((e) => wakeups.push(e))

    try {
      await r1.callTool('sess-hot', createFakeAgent('sess-hot'), 'dsh_subagent_spawn', { prompt: 'from R1' }, new AbortController().signal)
      // Hot-reload mounts R2 before R1 tears down
      const rel2 = registerSubagentsRuntime(r2)
      try {
        resolveR1({ stopReason: 'completed', output: [{ type: 'text', text: 'R1 survived hot-reload' }] })
        await new Promise((r) => setTimeout(r, 15))
        assert.equal(wakeups.length, 1)
        assert.match(wakeups[0]!.text, /R1 survived hot-reload/)

        await r2.callTool('sess-hot2', createFakeAgent('sess-hot2'), 'dsh_subagent_spawn', { prompt: 'from R2' }, new AbortController().signal)
        clearSubagentsSession('sess-hot2')
        assert.equal(r2Disposed, true)
        assert.equal(r1Disposed, false)
      } finally {
        rel2()
      }
    } finally {
      unsub()
      rel1()
      await r1.dispose()
      await r2.dispose()
    }
  })
})

describe('subagents: single-main-loop guard & non-user Reactive Wakeup queue', () => {
  it('intercepts child agent-message on agent.send without waking native ReactLoopAgent, while still blocking stray user wakes', () => {
    const ctx = createFakeLlmContext()
    const activity = new StandaloneActivity(ctx)
    let baseSendCalls = 0
    const agent = createFakeAgent('sess-guard')
    ;(agent as unknown as { send: (...args: unknown[]) => void }).send = () => { baseSendCalls += 1 }

    const intercepted: UserMessage[] = []
    activity.watch(
      agent,
      () => { throw new Error('This session cannot wake the native DSH engine.') },
      (message) => {
        if (!isSubagentWakeupMessage(message)) return false
        intercepted.push(message)
        return true
      },
    )

    const relayMsg = createUserMessage({
      content: [{ type: 'text', text: 'Found root cause in auth.js' }],
      source: { kind: 'agent-message', form: 'relay', from: 'researcher' } as unknown as UserMessage['source'],
    })
    agent.send(relayMsg, 'next-step', true)
    assert.equal(intercepted.length, 1)
    assert.equal(baseSendCalls, 0)

    const userMsg = createUserMessage({
      content: [{ type: 'text', text: 'hello' }],
      source: { kind: 'user' } as unknown as UserMessage['source'],
    })
    assert.throws(() => agent.send(userMsg, 'next-turn', true), /cannot wake the native DSH engine/)
    assert.equal(baseSendCalls, 0)

    agent.send(userMsg, 'next-turn', false)
    assert.equal(baseSendCalls, 1)

    activity.dispose()
  })

  it('F3 regression: coalesces busy wakeups non-destructively and preserves FIFO order on requeue', () => {
    const queue = new AcpWakeupQueue()
    const m1 = buildSubagentWakeupMessage({
      parentSessionId: 's1',
      childId: 'c1',
      childName: 'agent-1',
      kind: 'subagent-settled',
      text: 'Result 1',
    })
    const m2 = buildSubagentWakeupMessage({
      parentSessionId: 's1',
      childId: 'c2',
      childName: 'agent-2',
      kind: 'subagent-settled',
      text: 'Result 2',
    })
    const m3 = buildSubagentWakeupMessage({
      parentSessionId: 's1',
      childId: 'c3',
      childName: 'agent-3',
      kind: 'subagent-settled',
      text: 'Result 3',
    })
    assert.equal(isSubagentWakeupMessage(m1), true)
    queue.enqueue('s1', m1)
    queue.enqueue('s1', m2)
    assert.equal(queue.hasPending('s1'), true)

    const claimed = queue.claimBatch('s1')
    assert.ok(claimed)
    assert.equal(claimed.message.content[0]?.type, 'text')
    assert.match((claimed.message.content[0] as { text: string }).text, /Result 1/)
    assert.match((claimed.message.content[0] as { text: string }).text, /Result 2/)
    assert.equal(queue.hasPending('s1'), false)
    assert.equal(queue.isClaiming('s1'), true)

    // Newer arrival while claiming + requeue puts m1, m2 ahead of m3
    queue.enqueue('s1', m3)
    assert.equal(queue.claimBatch('s1'), undefined)
    assert.equal(queue.requeueClaimed('s1', claimed), true)
    const reclaimed = queue.claimBatch('s1')
    assert.ok(reclaimed)
    const text = (reclaimed.message.content[0] as { text: string }).text
    assert.ok(text.indexOf('Result 1') < text.indexOf('Result 2'))
    assert.ok(text.indexOf('Result 2') < text.indexOf('Result 3'))

    queue.commitClaimed('s1')
    queue.releaseSession('s1')
    assert.equal(queue.hasPending('s1'), false)
  })

  it('O1 regression: suppresses a settlement only when a committed child message already covered it', () => {
    const parent = 'sess-lead'
    // Mirrors `formatSettlementWakeup`: header, then the child's own closing body.
    const settled = (overrides: Partial<SubagentWakeupEvent>): SubagentWakeupEvent => ({
      parentSessionId: parent,
      childId: 'child-1',
      childName: 'child-1',
      kind: 'subagent-settled',
      text: `[DSH Subagent Settled] name=child-1 id=child-1 status=${overrides.stopReason ?? 'completed'}\n\n${overrides.body ?? ''}`,
      ...overrides,
    })
    /** Deliver `text` from `child-1` the way a real parent turn does: claimed, then committed. */
    const deliverCommitted = (text: string) => {
      const queue = new AcpWakeupQueue()
      queue.noteParentMessage(parent, agentMessageToParent(text, 'child-1'))
      queue.enqueue(parent, agentMessageToParent(text, 'child-1'))
      assert.ok(queue.claimBatch(parent))
      queue.commitClaimed(parent)
      return queue
    }

    // (1) The child messaged lead last and then wrote a rephrased closing confirmation: duplicate.
    const q1 = deliverCommitted('已修好 O1 去重问题，改动 6 个文件，测试通过。')
    try {
      assert.equal(
        q1.settlementWakeup(settled({ body: '已把结果汇报给 lead，任务完成。', stopReason: 'completed', messagedParentLast: true })),
        undefined,
      )
      // The note is consumed once: a later settlement for the same child is never suppressed.
      assert.ok(q1.settlementWakeup(settled({ body: '已把结果汇报给 lead。', stopReason: 'completed', messagedParentLast: true })))
    } finally {
      q1.dispose()
    }

    // (2) No usable tool-call evidence, but the closing body is verbatim contained in the delivery.
    const q2 = deliverCommitted('全部测试通过：43 passed。')
    try {
      assert.equal(
        q2.settlementWakeup(settled({ body: '全部测试通过：43 passed。', stopReason: 'completed', messagedParentLast: false })),
        undefined,
      )
    } finally {
      q2.dispose()
    }

    // (3) A progress update followed by a genuinely new final answer must still wake the parent.
    const q3 = deliverCommitted('进度 50%：model-resolver 已改完。')
    try {
      const wake = q3.settlementWakeup(settled({
        body: 'O1 完成：去重逻辑与回归测试全部通过。',
        stopReason: 'completed',
        messagedParentLast: false,
      }))
      assert.ok(wake)
      assert.match(textOf(wake), /O1 完成/)
    } finally {
      q3.dispose()
    }

    // (4) Non-clean stops are NEVER suppressed, even when the child messaged lead last.
    for (const stopReason of ['aborted', 'error']) {
      const queue = deliverCommitted('已报告进度。')
      try {
        assert.ok(queue.settlementWakeup(settled({ body: '已报告进度。', stopReason, messagedParentLast: true })))
      } finally {
        queue.dispose()
      }
    }

    // (5) A claimed-but-requeued delivery never committed, so its settlement must still arrive.
    const q5 = new AcpWakeupQueue()
    try {
      q5.noteParentMessage(parent, agentMessageToParent('已把结果汇报给 lead。', 'child-1'))
      q5.enqueue(parent, agentMessageToParent('已把结果汇报给 lead。', 'child-1'))
      const claimed = q5.claimBatch(parent)
      assert.ok(claimed)
      assert.equal(q5.requeueClaimed(parent, claimed), true)
      assert.ok(
        q5.settlementWakeup(settled({ body: '已把结果汇报给 lead。', stopReason: 'completed', messagedParentLast: true })),
      )
    } finally {
      q5.dispose()
    }
  })
})

describe('subagents: config parser & owner-only HTTP routes', () => {
  it('validates defaultModel input (rejecting agy-acp and control chars) and enforces owner-only access on /api/agy-acp-subagents/*', async () => {
    assert.equal(parseDefaultSubagentModelInput(null), null)
    assert.deepEqual(parseDefaultSubagentModelInput({ provider: ' deepseek ', model: ' deepseek-chat ' }), {
      provider: 'deepseek',
      model: 'deepseek-chat',
    })
    assert.equal(parseDefaultSubagentModelInput({ provider: '', model: 'x' }), undefined)
    assert.equal(parseDefaultSubagentModelInput({ provider: 'agy-acp', model: 'gemini-4' }), undefined)
    assert.equal(parseDefaultSubagentModelInput({ provider: 'AGY-ACP', model: 'gemini-4' }), undefined)
    assert.equal(parseDefaultSubagentModelInput({ provider: 'openai\n', model: 'gpt-5.2' }), undefined)
    assert.equal(parseDefaultSubagentModelInput({ provider: 'openai', model: 'gpt-5.2', reasoningEffort: 'high\x00' }), undefined)
    assert.equal(parseDefaultSubagentModelInput('invalid'), undefined)

    let registeredHandler: ((req: IncomingMessage, res: ServerResponse, peer?: unknown) => Promise<void>) | undefined
    const ctx = createFakeLlmContext({
      webServer: {
        register: (opts: { handler: typeof registeredHandler }) => {
          registeredHandler = opts.handler
          return () => {}
        },
      },
    })
    const writer = createFakeConfigWriter(null)
    const dispose = registerSubagentsWebRoutes({ ctx, writer })

    async function invoke(method: string, path: string, body?: string, peer?: unknown) {
      const sock = new Socket()
      const req = new IncomingMessage(sock)
      req.method = method
      req.url = path
      const res = new ServerResponse(req)
      let raw = ''
      const origEnd = res.end.bind(res)
      ;(res as unknown as { end: (chunk?: unknown) => ServerResponse }).end = (chunk?: unknown) => {
        if (chunk) raw += typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8')
        return origEnd()
      }
      if (body !== undefined) {
        req.push(Buffer.from(body, 'utf8'))
        req.push(null)
      } else {
        req.push(null)
      }
      await registeredHandler!(req, res, peer)
      sock.destroy()
      return { status: res.statusCode, json: raw ? JSON.parse(raw) : null }
    }

    try {
      const forbidden = await invoke('GET', '/api/agy-acp-subagents/status', undefined, { principal: { kind: 'guest' } })
      assert.equal(forbidden.status, 403)

      const ownerPeer = { principal: { kind: 'owner' } }
      const getRes = await invoke('GET', '/api/agy-acp-subagents/status', undefined, ownerPeer)
      assert.equal(getRes.status, 200)
      assert.equal(getRes.json.enabled, true)
      assert.equal(getRes.json.defaultModel, null)
      assert.equal(getRes.json.selectableModels.length, 2)

      const postRes = await invoke(
        'POST',
        '/api/agy-acp-subagents/config',
        JSON.stringify({ defaultModel: { provider: 'openai', model: 'gpt-5.2' } }),
        ownerPeer,
      )
      assert.equal(postRes.status, 200)
      assert.deepEqual(postRes.json.defaultModel, { provider: 'openai', model: 'gpt-5.2' })

      const badRes = await invoke(
        'POST',
        '/api/agy-acp-subagents/config',
        JSON.stringify({ defaultModel: { provider: 'agy-acp', model: 'gemini-4' } }),
        ownerPeer,
      )
      assert.equal(badRes.status, 400)
    } finally {
      dispose()
    }
  })
})
