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
import { apply as applyMemory, name as memoryName } from '../../lib/host/memory.js'
import { apply as applyCordis, name as cordisName } from '../../lib/host/cordis.js'
import { apply as applyPresent, name as presentName } from '../../lib/host/present.js'
import { registerAgyWebRoutes } from '../../lib/host/routes/api.js'
import {
  clearSubmoduleSessionState,
  getCapturedPromptSections,
  getSubmodulesStatus,
  isCordisPluginEnabled,
  isMemoryPluginEnabled,
  isPresentPluginEnabled,
  setSessionCordisEnabled,
} from '../../lib/host/submodules/registry.js'
import { McpToolCatalog } from '../../lib/host/tools/mcp-catalog.js'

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

describe('subpath plugins, live scoped tool bridging, and present deliverables', () => {
  afterEach(() => {
    clearSubmoduleSessionState('agent-1')
    clearSubmoduleSessionState('s-mcp')
    clearObservedAgyTier()
  })

  it('activates subpath plugins via ctx.effect, captures SOUL/MEMORY per agent, and cleans up on dispose', async (t) => {
    assert.equal(memoryName, 'agy-acp-memory')
    assert.equal(cordisName, 'agy-acp-cordis')
    assert.equal(presentName, 'agy-acp-present')

    const memHost = createFakeSubmoduleCtx()
    const cordisHost = createFakeSubmoduleCtx()
    const presentHost = createFakeSubmoduleCtx()
    t.after(() => {
      memHost.disposeAll()
      cordisHost.disposeAll()
      presentHost.disposeAll()
    })

    applyMemory(memHost.ctx as any)
    applyCordis(cordisHost.ctx as any)
    applyPresent(presentHost.ctx as any)

    assert.equal(isMemoryPluginEnabled(), true)
    assert.equal(isCordisPluginEnabled(), true)
    assert.equal(isPresentPluginEnabled(), true)
    assert.deepEqual(getSubmodulesStatus(), {
      memoryPluginEnabled: true,
      cordisPluginEnabled: true,
      presentPluginEnabled: true,
      imageGenPluginEnabled: false,
      telemetryPluginEnabled: false,
      swarmPluginEnabled: false,
    })

    const assembleHandlers = memHost.listeners.get('system-prompt/assemble') ?? []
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
    assert.deepEqual(getCapturedPromptSections('agent-1')?.soul, 'SOUL BODY')
    assert.deepEqual(getCapturedPromptSections('agent-1')?.memory, 'MEMORY BODY')

    // Dispose memory subpath -> clears sections & disables immediately
    memHost.disposeAll()
    assert.equal(isMemoryPluginEnabled(), false)
    assert.equal(getCapturedPromptSections('agent-1'), undefined)

    cordisHost.disposeAll()
    presentHost.disposeAll()
    assert.equal(isCordisPluginEnabled(), false)
    assert.equal(isPresentPluginEnabled(), false)
  })

  it('bridges only the live Agent-scoped tools and leaves present deliverables to the DSH pipeline', async () => {
    const memHost = createFakeSubmoduleCtx()
    const cordisHost = createFakeSubmoduleCtx()
    const presentHost = createFakeSubmoduleCtx()
    applyMemory(memHost.ctx as any)
    applyCordis(cordisHost.ctx as any)
    applyPresent(presentHost.ctx as any)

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
            // The DSH pipeline records a presentation; the plugin records none itself.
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

    const catalog = new McpToolCatalog({} as any, createFakeConfig() as any)

    // With cordisDefaultEnabled=false only memory_recall + present are offered,
    // even though the Agent's scope also exposes cordis_inspect, run_code, and bash.
    assert.deepEqual(catalog.describeForAgent(agent as any, 'agent-1').map((t) => t.name), ['memory_recall', 'present'])

    // Toggling Cordis for the session adds cordis_inspect; run_code/bash never appear.
    setSessionCordisEnabled('agent-1', true)
    assert.deepEqual(catalog.describeForAgent(agent as any, 'agent-1').map((t) => t.name), ['memory_recall', 'cordis_inspect', 'present'])

    // No Agent scope => nothing is offered and nothing runs.
    assert.deepEqual(catalog.describeForAgent(undefined, 'agent-1'), [])
    assert.equal((await catalog.callTool('agent-1', undefined, 'memory_recall', {}, new AbortController().signal)).isError, true)

    // run_code is refused before dispatch: the tool body never executes.
    assert.equal((await catalog.callTool('agent-1', agent as any, 'run_code', {}, new AbortController().signal)).isError, true)
    assert.equal(executed.length, 0)

    // Bridged execution goes through ctx.tools.execute (no direct tool body call
    // and no `log` step), leaving trajectory ownership to the ACP recorder.
    const presentRes = await catalog.callTool(
      'agent-1',
      agent as any,
      'present',
      { files: [{ path: '/tmp/proj/out.pdf', description: 'Report' }] },
      new AbortController().signal,
    )
    assert.equal(presentRes.isError, undefined)
    assert.deepEqual(presentRes.content, [{ type: 'text', text: 'ok' }])
    assert.equal(executed.length, 1)
    assert.equal(executed[0].agent, agent)
    assert.equal(executed[0].calls[0].name, 'present')
    assert.equal('log' in executed[0], false)
    // Exactly the pipeline's one record exists: the plugin appended none itself.
    assert.equal(appendedEvents.length, 1)
    assert.equal(appendedEvents[0]?.type, 'deliverables/presented')
    assert.equal(appendedEvents.some((e) => e.type === 'tool/call' || e.type === 'tool/result'), false)

    // Listings read the live scope on every call; there is no captured snapshot.
    scopedTools = [createFakeTool('memory_recall', async () => 'ok'), createFakeTool('plugin_manager', async () => ({}))]
    assert.deepEqual(catalog.describeForAgent(agent as any, 'agent-1').map((t) => t.name), ['memory_recall', 'plugin_manager'])

    memHost.disposeAll()
    cordisHost.disposeAll()
    presentHost.disposeAll()
    clearSubmoduleSessionState('agent-1')
  })

  it('assembles the ACP system prompt, registers a live MCP tenant, and forwards both over session/new', async () => {
    const memHost = createFakeSubmoduleCtx()
    applyMemory(memHost.ctx as any)
    const sections = [
      { name: 'deployment:soul', order: -10, text: 'Be helpful.' },
      { name: 'deployment:memory', order: 10, text: 'Prefers concise answers.' },
    ]
    await memHost.listeners.get('system-prompt/assemble')?.[0]?.(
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

    const config = createFakeConfig()
    const catalog = new McpToolCatalog({} as any, config as any)

    // _meta.antigravity.systemPrompt.append carries only the DSH-owned forwarded prefix.
    const assembly = await assembleAcpSystemPrompt({} as any, agent as any, undefined, catalog, config as any)
    assert.match(assembly.append, /<dsh_soul>\nBe helpful\.\n<\/dsh_soul>/)
    assert.match(assembly.append, /<dsh_memory>\nPrefers concise answers\.\n<\/dsh_memory>/)
    assert.match(assembly.append, /mcp_dsh_memory_recall/)
    assert.deepEqual(assembly.sectionNames, ['dsh:soul', 'dsh:memory', 'dsh:mcp-tools'])

    // The driver's tenant registration advertises exactly the Agent's bridged tools.
    const bridge = new McpBridge({ keepAliveMs: 5000 })
    await bridge.start()
    const reg = bridge.registerTenant({
      listTools: () => catalog.describeForAgent(agent as any, 's-mcp'),
      callTool: (name, args, sig) => catalog.callTool('s-mcp', agent as any, name, args, sig),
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

    // session/new carries the same tenant URL and forwarded prompt, and captures tier.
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
    memHost.disposeAll()
  })

  it('serves extended status/config and derives the Turn-1 lock from explicit engine state on session-options', async () => {
    const cordisHost = createFakeSubmoduleCtx()
    applyCordis(cordisHost.ctx as any)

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

    // Explicit durable engine state: unlocked and not changing until it is.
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

    // Owner-Peer only: no Peer and a viewer Principal are both 403.
    assert.equal((await invoke('GET', '/api/agy-acp/status', undefined, null)).status, 403)
    assert.equal((await invoke('GET', '/api/agy-acp/status', undefined, { principal: { kind: 'viewer' } })).status, 403)

    const statusRes = await invoke('GET', '/api/agy-acp/status')
    assert.equal(statusRes.status, 200)
    assert.equal(statusRes.json.soulMemoryEnabled, true)
    assert.equal(statusRes.json.cordisDefaultEnabled, false)
    assert.equal(statusRes.json.presentEnabled, true)
    assert.equal(statusRes.json.hideHeroPresetInAgy, true)
    assert.equal(statusRes.json.accountRemark, 'work-account')
    assert.equal(statusRes.json.submodules.cordisPluginEnabled, true)

    const cfgRes = await invoke('POST', '/api/agy-acp/config', {
      cordisDefaultEnabled: true,
      accountRemark: 'personal',
    })
    assert.equal(cfgRes.status, 200)
    assert.equal(cfgRes.json.cordisDefaultEnabled, true)
    assert.equal(cfgRes.json.accountRemark, 'personal')

    // Session options read and write an unlocked engine state.
    const optionSession = sessionOf('sess-opt-1')
    assert.equal(store.stateOf(optionSession).turnStarted, false)
    assert.equal(store.isChanging('sess-opt-1'), false)
    const postOpt = await invoke('POST', '/api/agy-acp/session-options', {
      sessionId: 'sess-opt-1',
      cordisEnabled: false,
    })
    assert.equal(postOpt.status, 200)
    assert.equal(postOpt.json.cordisEnabled, false)

    const projDef = createAgyRuntimeProjectionDefinition(() => false, () => config.cordisDefaultEnabled.get())
    assert.equal(projDef.stateVersion, 7)
    const projState = projDef.init({ id: 'sess-opt-1' } as any, 0)
    assert.equal(projDef.wire.view(projState).cordisEnabled, false)

    // Turn 1 started => durable lock => 409.
    await store.saveEngine(optionSession, { family: 'agy-acp', turnStarted: true })
    assert.equal(store.stateOf(optionSession).turnStarted, true)
    const lockedOpt = await invoke('POST', '/api/agy-acp/session-options', {
      sessionId: 'sess-opt-1',
      cordisEnabled: true,
    })
    assert.equal(lockedOpt.status, 409)

    // An engine change in flight also refuses the option write.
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
    clearSubmoduleSessionState('sess-opt-1')
    cordisHost.disposeAll()
  })

})
