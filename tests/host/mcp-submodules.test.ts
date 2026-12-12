import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, it } from 'node:test'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { AcpAgentLink, clearObservedAgyTier, getObservedAgyTier } from '../../lib/host/acp/agent-link.js'
import { AcpSessionStore } from '../../lib/host/acp/session-store.js'
import { assembleAcpSystemPrompt } from '../../lib/host/adapter/trajectory-prompt.js'
import { FamilyDefaultTracker } from '../../lib/host/gate/family-defaults.js'
import { createAgyRuntimeProjectionDefinition } from '../../lib/host/gate/projection.js'
import { McpBridge } from '../../lib/host/mcp/mcp-bridge.js'
import { apply as applyBridge, name as bridgeName } from '../../lib/host/bridge.js'
import { getActiveBridgeRuntime, registerBridgeRuntime } from '../../lib/host/bridge-host.js'
import { DriverConversations } from '../../lib/host/driver/driver-conversations.js'
import { registerAgyWebRoutes } from '../../lib/host/routes/api.js'
import { registerSubagentsRuntime } from '../../lib/host/subagents-host.js'
import {
  getSubmodulesStatus,
  isBridgePluginEnabled,
} from '../../lib/host/submodules/registry.js'

function createVolatile<T>(initial: T) {
  let value = initial
  return {
    get: () => value,
    set: (next: T) => {
      value = next
    },
  }
}

function createFakeConfig(overrides: Record<string, unknown> = {}) {
  return {
    agyBin: 'agy',
    strictSingleModelLock: false,
    activeTheme: createVolatile('dsh-native' as const),
    agyAutoLink: createVolatile(true),
    agyAutoTheme: createVolatile('gemini-optical' as const),
    manualOverride: createVolatile(false),
    soulMemoryEnabled: createVolatile(true),
    cordisDefaultEnabled: createVolatile(false),
    presentEnabled: createVolatile(true),
    hideHeroPresetInAgy: createVolatile(true),
    accountRemark: createVolatile('work-account'),
    ...overrides,
  }
}

function createFakeSubmoduleCtx() {
  const effects: Array<() => void> = []
  const listeners = new Map<string, Array<(...args: any[]) => any>>()
  return {
    effects,
    listeners,
    ctx: {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      effect(fn: () => (() => void) | void) {
        const dispose = fn()
        if (typeof dispose === 'function') effects.push(dispose)
        return () => dispose?.()
      },
      on(event: string, listener: (...args: any[]) => any) {
        const list = listeners.get(event) ?? []
        list.push(listener)
        listeners.set(event, list)
        return () => {
          const cur = listeners.get(event)
          if (cur) listeners.set(event, cur.filter((l) => l !== listener))
        }
      },
    },
    disposeAll() {
      for (const d of effects.splice(0).reverse()) d()
      listeners.clear()
    },
  }
}

function createFakeTool(name: string, impl: (args: any, exec: any) => Promise<any>) {
  return {
    name,
    description: `Mock tool ${name}`,
    parameters: { type: 'object', properties: { input: { type: 'string' } }, additionalProperties: true },
    output: {
      schema: { type: 'json' },
      render: (_args: any, val: any) => [{ type: 'text', text: typeof val === 'string' ? val : JSON.stringify(val) }],
    },
    execute: impl,
  }
}

/** Durable engine/session store over an in-memory DomainFacility (no artifacts needed). */
async function createDurableStore(): Promise<AcpSessionStore> {
  const media = new Map<string, Record<string, Record<string, unknown>>>()
  const unit = (name: string) => {
    const tables = media.get(name) ?? Object.create(null) as Record<string, Record<string, unknown>>
    media.set(name, tables)
    return {
      loadAll: async () => ({ tables: structuredClone(tables), global: null }),
      putRecord: async (table: string, key: string, value: unknown) => {
        (tables[table] ??= Object.create(null))[key] = structuredClone(value)
      },
      close: async () => {},
    }
  }
  const storageCtx = {
    storage: { backend: { get: () => ({ kv: { open: async (spec: { name: string }) => unit(spec.name) } }) } },
    emit() {},
  }
  const store = new AcpSessionStore(
    { storageDomain: new DomainFacility(storageCtx as never, { backend: 'memory-fixture' }) } as never,
  )
  await store.init()
  return store
}

describe('McpBridge loopback HTTP+SSE server', () => {
  const bridges: McpBridge[] = []

  afterEach(async () => {
    for (const b of bridges.splice(0)) {
      await b.close()
    }
  })

  it('enforces tenant bearer auth with timingSafeEqual and handles discovery, handshake, list, and SSE keepalive calls', async () => {
    const bridge = new McpBridge({ keepAliveMs: 20 })
    bridges.push(bridge)
    await bridge.start()
    assert.equal(bridge.listening, true)
    assert.match(bridge.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/)

    const reg = bridge.registerTenant({
      listTools: () => [{ name: 'memory_recall', description: 'Read memory', inputSchema: { type: 'object', properties: {} } }],
      callTool: async (name, args) => {
        await new Promise((r) => setTimeout(r, 65))
        return { content: [{ type: 'text', text: `${name}:${JSON.stringify(args)}` }] }
      },
    })

    // Missing / wrong auth -> 401
    const unauth = await fetch(reg.url, { method: 'POST', body: '{}' })
    assert.equal(unauth.status, 401)
    const badToken = await fetch(reg.url, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-token' },
      body: '{}',
    })
    assert.equal(badToken.status, 401)

    const authHeaders = {
      'content-type': 'application/json',
      Authorization: `Bearer ${reg.secret}`,
    }

    // server/discover -> -32601 Method not found (JSON-RPC)
    const discRes = await fetch(reg.url, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover' }),
    })
    assert.equal(discRes.status, 200)
    const discJson = (await discRes.json()) as any
    assert.equal(discJson.error.code, -32601)

    // initialize
    const initRes = await fetch(reg.url, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
    })
    assert.equal(initRes.status, 200)
    const initJson = (await initRes.json()) as any
    assert.equal(initJson.result.protocolVersion, '2025-06-18')

    // notifications/initialized -> 202 Accepted
    const notifRes = await fetch(reg.url, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    })
    assert.equal(notifRes.status, 202)

    // tools/list
    const listRes = await fetch(reg.url, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
    })
    const listJson = (await listRes.json()) as any
    assert.deepEqual(listJson.result.tools.map((t: any) => t.name), ['memory_recall'])

    // tools/call -> SSE stream with keepalive comments + final event: message
    const callRes = await fetch(reg.url, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'memory_recall', arguments: { scope: 'root' } } }),
    })
    assert.equal(callRes.status, 200)
    assert.match(callRes.headers.get('content-type') ?? '', /text\/event-stream/)
    const sseText = await callRes.text()
    assert.match(sseText, /: keepalive\n\n/)
    assert.match(sseText, /event: message\ndata: /)
    const dataLine = sseText.split('\n').find((line) => line.startsWith('data: '))
    assert.ok(dataLine)
    const rpcReply = JSON.parse(dataLine.slice('data: '.length))
    assert.equal(rpcReply.id, 4)
    assert.equal(rpcReply.result.content[0].text, 'memory_recall:{"scope":"root"}')

    // Releasing tenant invalidates further access
    bridge.releaseTenant(reg.tenantKey)
    const afterRelease = await fetch(reg.url, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list' }),
    })
    assert.equal(afterRelease.status, 401)
  })
})

describe('unified ./bridge submodule, live scoped tool bridging, and present deliverables', () => {
  afterEach(() => {
    getActiveBridgeRuntime()?.clearSession('agent-1')
    getActiveBridgeRuntime()?.clearSession('s-mcp')
    clearObservedAgyTier()
  })

  it('activates ./bridge via ctx.effect, captures SOUL/MEMORY per agent, and cleans up on dispose', async (t) => {
    assert.equal(bridgeName, 'agy-acp-bridge')

    const bridgeHost = createFakeSubmoduleCtx()
    t.after(() => bridgeHost.disposeAll())

    applyBridge(bridgeHost.ctx as any)

    assert.equal(isBridgePluginEnabled(), true)
    assert.deepEqual(getSubmodulesStatus(), {
      bridgePluginEnabled: true,
      telemetryPluginEnabled: false,
      swarmPluginEnabled: false,
      subagentsPluginEnabled: false,
    })

    const assembleHandlers = bridgeHost.listeners.get('system-prompt/assemble') ?? []
    assert.equal(assembleHandlers.length, 1)
    const returned = await assembleHandlers[0]!(
      {
        sections: [
          { name: 'deployment:soul', order: -10, text: 'SOUL BODY' },
          { name: 'deployment:memory', order: 10, text: 'MEMORY BODY' },
        ],
        contexts: [],
        variables: {},
      },
      { agent: { id: 'agent-1' } },
      async () => ({
        sections: [
          { name: 'deployment:soul', order: -10, text: 'SOUL BODY' },
          { name: 'deployment:memory', order: 10, text: 'MEMORY BODY' },
        ],
        contexts: [],
        variables: {},
      }),
    )
    assert.equal(returned.sections.length, 2)

    const bridge = getActiveBridgeRuntime()!
    const ctxAssembly = await bridge.assembleContext(bridgeHost.ctx as any, { id: 'agent-1' } as any, [], [])
    assert.deepEqual(ctxAssembly.sections.map((s) => s.name), ['dsh:soul', 'dsh:memory'])
    assert.match(ctxAssembly.sections[0]!.text, /SOUL BODY/)
    assert.match(ctxAssembly.sections[1]!.text, /MEMORY BODY/)

    // Dispose ./bridge -> unregisters runtime & disables immediately
    bridgeHost.disposeAll()
    assert.equal(isBridgePluginEnabled(), false)
    assert.equal(getActiveBridgeRuntime(), null)
  })

  it('bridges only the live Agent-scoped tools and leaves present deliverables to the DSH pipeline', async () => {
    const bridgeHost = createFakeSubmoduleCtx()
    applyBridge(bridgeHost.ctx as any)

    const appendedEvents: Array<{ type: string; data: any }> = []
    const executed: any[] = []
    let scopedTools = [
      createFakeTool('memory_recall', async (args) => `recalled:${args.scope ?? 'root'}`),
      createFakeTool('cordis_inspect', async () => ({ ok: true })),
      createFakeTool('present', async (args) => ({ turn: 7, files: args.files })),
      createFakeTool('run_code', async () => 'MUST NEVER RUN'),
      createFakeTool('bash', async () => 'not whitelisted'),
    ]

    const session = {
      id: 'agent-1',
      header: { cwd: '/tmp/proj' },
      surface: { replaceGeneration: 0 },
      append(type: string, data: any) { appendedEvents.push({ type, data }) },
      snapshotEvents() { return appendedEvents },
    }
    const agent = {
      id: 'agent-1',
      session,
      model: { current: () => ({ provider: 'agy-acp', model: 'gemini-4-hydrogen-high' }) },
      ctx: {
        tools: {
          getAll: (_scope?: unknown) => scopedTools,
          get: (name: string, _scope?: unknown) => scopedTools.find((tool) => tool.name === name),
          async execute(input: any) {
            executed.push(input)
            const call = input.calls[0]
            if (call.name === 'present') {
              appendedEvents.push({
                type: 'deliverables/presented',
                data: { turn: 7, files: [{ path: '/tmp/proj/out.pdf', description: 'Report' }] },
              })
            }
            return { results: [{ result: { isError: false, content: [{ type: 'text', text: 'ok' }] } }] }
          },
        },
      },
    }

    const bridge = getActiveBridgeRuntime()!

    // With cordisDefaultEnabled=false only memory_recall + present are offered.
    assert.deepEqual(bridge.describeTools(agent as any, 'agent-1').map((t) => t.name), ['memory_recall', 'present'])

    // Toggling Cordis for the session adds cordis_inspect; run_code/bash never appear.
    bridge.setSessionCordisEnabled('agent-1', true)
    assert.deepEqual(bridge.describeTools(agent as any, 'agent-1').map((t) => t.name), ['memory_recall', 'cordis_inspect', 'present'])

    // run_code is refused before dispatch: the tool body never executes.
    assert.equal((await bridge.callTool('agent-1', agent as any, 'run_code', {}, new AbortController().signal)).isError, true)
    assert.equal(executed.length, 0)

    // Bridged execution goes through ctx.tools.execute without `log`.
    const presentRes = await bridge.callTool(
      'agent-1',
      agent as any,
      'present',
      { files: [{ path: '/tmp/proj/out.pdf', description: 'Report' }] },
      new AbortController().signal,
    )
    assert.equal(presentRes.isError, false)
    assert.deepEqual(presentRes.content, [{ type: 'text', text: 'ok' }])
    assert.equal(executed.length, 1)
    assert.equal(executed[0].agent, agent)
    assert.equal(executed[0].calls[0].name, 'present')
    assert.equal('log' in executed[0], false)
    assert.equal(appendedEvents.length, 1)
    assert.equal(appendedEvents[0]?.type, 'deliverables/presented')
    assert.equal(appendedEvents.some((e) => e.type === 'tool/call' || e.type === 'tool/result'), false)

    // Listings read the live scope on every call; there is no captured snapshot.
    scopedTools = [createFakeTool('memory_recall', async () => 'ok'), createFakeTool('plugin_manager', async () => ({}))]
    assert.deepEqual(bridge.describeTools(agent as any, 'agent-1').map((t) => t.name), ['memory_recall', 'plugin_manager'])

    bridge.clearSession('agent-1')
    bridgeHost.disposeAll()
  })

  it('assembles the ACP system prompt, registers a live MCP tenant, and forwards both over session/new', async () => {
    const bridgeHost = createFakeSubmoduleCtx()
    applyBridge(bridgeHost.ctx as any)
    const sections = [
      { name: 'deployment:soul', order: -10, text: 'Be helpful.' },
      { name: 'deployment:memory', order: 10, text: 'Prefers concise answers.' },
    ]
    await bridgeHost.listeners.get('system-prompt/assemble')?.[0]?.(
      { sections, contexts: [], variables: {} },
      { agent: { id: 's-mcp' } },
      async () => ({ sections, contexts: [], variables: {} }),
    )

    const executed: any[] = []
    const tools = [createFakeTool('memory_recall', async () => 'ok')]
    const agent = {
      id: 's-mcp',
      session: { id: 's-mcp', header: { cwd: '/repo' }, surface: { replaceGeneration: 0 } },
      ctx: {
        tools: {
          getAll: () => tools,
          get: (name: string) => tools.find((tool) => tool.name === name),
          async execute(input: any) {
            executed.push(input)
            return { results: [{ result: { isError: false, content: [{ type: 'text', text: 'ok' }] } }] }
          },
        },
      },
    }

    const bridgeRuntime = getActiveBridgeRuntime()!
    const assembly = await assembleAcpSystemPrompt(bridgeHost.ctx as any, agent as any)
    assert.match(assembly.append, /<dsh_soul>\nBe helpful\.\n<\/dsh_soul>/)
    assert.match(assembly.append, /<dsh_memory>\nPrefers concise answers\.\n<\/dsh_memory>/)
    assert.match(assembly.append, /mcp_dsh_memory_recall/)
    assert.deepEqual(assembly.sectionNames, ['dsh:soul', 'dsh:memory', 'dsh:mcp-tools'])

    const bridge = new McpBridge({ keepAliveMs: 5000 })
    await bridge.start()
    const reg = bridge.registerTenant({
      listTools: () => [...bridgeRuntime.describeTools(agent as any, 's-mcp')],
      callTool: (name, args, sig) => bridgeRuntime.callTool('s-mcp', agent as any, name, args, sig),
    })
    assert.match(reg.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp\/[a-f0-9]+$/)
    assert.equal(reg.headers[0]?.name, 'Authorization')
    assert.match(reg.headers[0]?.value ?? '', /^Bearer \S+$/)

    const callRes = await fetch(reg.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: reg.headers[0]!.value },
      body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'memory_recall', arguments: { scope: 'root' } } }),
    })
    const sseText = await callRes.text()
    const dataLine = sseText.split('\n').find((line) => line.startsWith('data: '))
    assert.ok(dataLine)
    assert.equal(JSON.parse(dataLine!.slice('data: '.length)).result.content[0].text, 'ok')
    assert.equal(executed.length, 1)

    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const sentFrames: any[] = []
    stdin.on('data', (chunk) => {
      for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
        const msg = JSON.parse(line)
        sentFrames.push(msg)
        if (msg.method === 'session/new') {
          stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: { sessionId: 'acp-real-1', _meta: { antigravity: { tier: { id: 'pro-tier', name: 'Google AI Pro' } } } },
          }) + '\n')
        }
      }
    })
    const child = Object.assign(new EventEmitter(), {
      stdin,
      stdout,
      stderr: new PassThrough(),
      exitCode: null,
      killed: false,
      kill: () => {
        child.killed = true
        queueMicrotask(() => {
          child.exitCode = 0
          child.emit('exit', 0)
        })
        return true
      },
    }) as any
    const link = new AcpAgentLink(child)
    const mcpServers = [{ type: 'http' as const, name: 'dsh', url: reg.url, headers: reg.headers.map((h) => ({ name: h.name, value: h.value })) }]
    await link.newSession('/repo', { mcpServers, systemPromptAppend: assembly.append })
    const newSessionReq = sentFrames.find((frame) => frame.method === 'session/new')
    assert.equal(newSessionReq.params._meta.antigravity.systemPrompt.append, assembly.append)
    assert.equal(newSessionReq.params.mcpServers[0].url, reg.url)
    assert.deepEqual(link.tier, { id: 'pro-tier', name: 'Google AI Pro' })
    assert.deepEqual(getObservedAgyTier(), { id: 'pro-tier', name: 'Google AI Pro' })

    await link.close()
    bridge.releaseTenant(reg.tenantKey)
    await bridge.close()
    bridgeHost.disposeAll()
  })

  it('serves extended status/config and derives the Turn-1 lock from explicit engine state on session-options', async () => {
    const bridgeHost = createFakeSubmoduleCtx()
    applyBridge(bridgeHost.ctx as any)

    const config = createFakeConfig()
    let registeredHandler: ((req: any, res: any, peer?: unknown) => Promise<void>) | undefined
    const fakeCtx = {
      webServer: {
        register(opts: any) {
          registeredHandler = opts.handler
          return () => {}
        },
      },
      llm: { listProviders: () => [], listModels: async () => [] },
    }

    const store = await createDurableStore()
    const sessions = new Map<string, Session>()
    const sessionOf = (sessionId: string) => {
      const existing = sessions.get(sessionId)
      if (existing) return existing
      const created = Session.create(SessionId(sessionId))
      sessions.set(sessionId, created)
      return created
    }
    const isSessionLocked = (sessionId: string) =>
      store.isChanging(sessionId) || (sessions.has(sessionId) && store.stateOf(sessions.get(sessionId)!).turnStarted)

    const unregister = registerAgyWebRoutes({
      ctx: fakeCtx as any,
      config: config as any,
      pool: {
        probeBinary: async () => ({ installed: true, path: '/usr/bin/agy', version: '1.5.24', versionWarning: null }),
        getCachedModels: () => [],
      } as any,
      defaultsTracker: new FamilyDefaultTracker(),
      sessionStore: store,
      isSessionLocked,
      authorizeSession: async () => true,
    })

    const owner = { principal: { kind: 'owner' } }
    const invoke = async (method: string, url: string, body?: unknown, peer: unknown = owner) => {
      const chunks = body !== undefined ? [Buffer.from(JSON.stringify(body), 'utf8')] : []
      const req = Object.assign((async function* () { yield* chunks })(), { method, url })
      let statusCode = 200
      let raw = ''
      const res = {
        set statusCode(code: number) { statusCode = code },
        get statusCode() { return statusCode },
        setHeader() {},
        end(data = '') { raw = String(data) },
      }
      await registeredHandler!(req, res, peer)
      return { status: statusCode, json: raw ? JSON.parse(raw) : undefined }
    }

    assert.equal((await invoke('GET', '/api/agy-acp/status', undefined, null)).status, 403)
    assert.equal((await invoke('GET', '/api/agy-acp/status', undefined, { principal: { kind: 'viewer' } })).status, 403)

    const statusRes = await invoke('GET', '/api/agy-acp/status')
    assert.equal(statusRes.status, 200)
    assert.equal(statusRes.json.hideHeroPresetInAgy, true)
    assert.equal(statusRes.json.submodules.bridgePluginEnabled, true)

    const cfgRes = await invoke('POST', '/api/agy-acp/config', {
      hideHeroPresetInAgy: false,
    })
    assert.equal(cfgRes.status, 200)
    assert.equal(cfgRes.json.hideHeroPresetInAgy, false)

    const optionSession = sessionOf('sess-opt-1')
    assert.equal(store.stateOf(optionSession).turnStarted, false)
    assert.equal(store.isChanging('sess-opt-1'), false)
    const postOpt = await invoke('POST', '/api/agy-acp/session-options', {
      sessionId: 'sess-opt-1',
      cordisEnabled: true,
    })
    assert.equal(postOpt.status, 200)
    assert.equal(postOpt.json.cordisEnabled, true)

    const projDef = createAgyRuntimeProjectionDefinition(() => false)
    assert.equal(projDef.stateVersion, 7)
    const projState = projDef.init({ id: 'sess-opt-1' } as any, 0)
    assert.equal(projDef.wire.view(projState).cordisEnabled, true)

    await store.saveEngine(optionSession, { family: 'agy-acp', turnStarted: true })
    assert.equal(store.stateOf(optionSession).turnStarted, true)
    const lockedOpt = await invoke('POST', '/api/agy-acp/session-options', {
      sessionId: 'sess-opt-1',
      cordisEnabled: false,
    })
    assert.equal(lockedOpt.status, 409)

    let releaseBusy!: () => void
    const busy = new Promise<void>((resolve) => { releaseBusy = resolve })
    const busyLane = store.mutateEngine('sess-busy', () => busy)
    assert.equal(store.isChanging('sess-busy'), true)
    assert.equal((await invoke('POST', '/api/agy-acp/session-options', { sessionId: 'sess-busy', cordisEnabled: true })).status, 409)
    releaseBusy()
    await busyLane
    assert.equal(store.isChanging('sess-busy'), false)

    unregister()
    await store.close()
    getActiveBridgeRuntime()?.clearSession('sess-opt-1')
    bridgeHost.disposeAll()
  })
})

describe('DriverConversations tenant lifetime across ./bridge and ./subagents (O2)', () => {
  const bridges: McpBridge[] = []

  afterEach(async () => {
    for (const b of bridges.splice(0)) await b.close()
  })

  const memoryTool = { name: 'memory_recall', description: 'Read memory', inputSchema: { type: 'object', properties: {} } }

  function fakeBridgeRuntime(): any {
    return {
      describeTools: () => [memoryTool],
      callTool: async (name: string) => ({ content: [{ type: 'text', text: `called:${name}` }] }),
      assembleContext: async () => ({ sections: [], exemptRuntimePrefixes: [], exemptCompactionMarkers: [] }),
      getExemptRuntimePrefixes: () => [],
      getExemptCompactionMarkers: () => [],
      getUnwrapToolNames: () => new Set<string>(),
      getCordisDefaultEnabled: () => false,
      isSessionCordisEnabled: () => false,
      setSessionCordisEnabled: () => {},
      clearSession: () => {},
    }
  }

  function fakeSubagentsRuntime(): any {
    return {
      describeTools: () => [],
      ownsTool: () => false,
      callTool: async () => ({ content: [] }),
      clearSession: () => {},
      subscribeWakeup: () => () => {},
    }
  }

  async function makeConversations() {
    const bridge = new McpBridge({ keepAliveMs: 5000 })
    bridges.push(bridge)
    await bridge.start()
    const conversations = new DriverConversations({
      ctx: {} as never,
      pool: {} as never,
      sessionStore: {} as never,
      mcpBridge: bridge,
      config: {} as never,
    })
    const internals = conversations as unknown as { tenants: Map<string, string>; live: Map<string, unknown> }
    const seedTenant = (sessionId: string) => {
      const reg = bridge.registerTenant({ listTools: () => [memoryTool], callTool: async (name) => ({ content: [{ type: 'text', text: `called:${name}` }] }) })
      internals.tenants.set(sessionId, reg.tenantKey)
      internals.live.set(sessionId, { acpSessionId: 'acp-o2' })
      return reg
    }
    // A live ACP peer holds this bearer: 401 means DriverConversations revoked it.
    const probeTenant = async (reg: { url: string; secret: string }) => {
      const res = await fetch(reg.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${reg.secret}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      })
      await res.text()
      return res.status
    }
    return { conversations, internals, seedTenant, probeTenant }
  }

  it('preserves the shared tenant when ./subagents alone deactivates and releases it once both submodules are gone', async () => {
    const h = await makeConversations()
    const unregisterBridge = registerBridgeRuntime(fakeBridgeRuntime())
    const unregisterSubagents = registerSubagentsRuntime(fakeSubagentsRuntime())
    try {
      const reg = h.seedTenant('sess-o2')
      assert.equal(await h.probeTenant(reg), 200)

      // ./subagents goes away while ./bridge still serves tools on the same tenant.
      unregisterSubagents()
      assert.equal(h.internals.live.size, 0, 'the next turn must re-open and reload the updated tool list')
      assert.equal(h.internals.tenants.has('sess-o2'), true, 'the still-active peer keeps the tenant alive')
      assert.equal(await h.probeTenant(reg), 200, 'the ACP peer must not get HTTP 401 while ./bridge is active')

      // Both gone -> the shared tenant is finally revoked.
      unregisterBridge()
      assert.equal(h.internals.tenants.size, 0)
      assert.equal(await h.probeTenant(reg), 401)
    } finally {
      unregisterSubagents()
      unregisterBridge()
      h.conversations.dispose()
    }
  })

  it('is symmetric: deactivating ./bridge alone keeps the tenant while ./subagents stays active', async () => {
    const h = await makeConversations()
    const unregisterBridge = registerBridgeRuntime(fakeBridgeRuntime())
    const unregisterSubagents = registerSubagentsRuntime(fakeSubagentsRuntime())
    try {
      const reg = h.seedTenant('sess-o2-sym')
      assert.equal(await h.probeTenant(reg), 200)

      unregisterBridge()
      assert.equal(h.internals.tenants.has('sess-o2-sym'), true, 'the still-active ./subagents keeps the tenant alive')
      assert.equal(await h.probeTenant(reg), 200)

      unregisterSubagents()
      assert.equal(h.internals.tenants.size, 0)
      assert.equal(await h.probeTenant(reg), 401)
    } finally {
      unregisterSubagents()
      unregisterBridge()
      h.conversations.dispose()
    }
  })
})
