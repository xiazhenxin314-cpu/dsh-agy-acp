import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, it } from 'node:test'
import { createAgyRuntimeProjectionDefinition } from '../../lib/host/gate/projection.js'
import { McpBridge } from '../../lib/host/mcp/mcp-bridge.js'
import { apply as applyMemory, name as memoryName } from '../../lib/host/memory.js'
import { apply as applyCordis, name as cordisName } from '../../lib/host/cordis.js'
import { apply as applyPresent, name as presentName } from '../../lib/host/present.js'
import { AcpAgentLink, clearObservedAgyTier, getObservedAgyTier } from '../../lib/host/acp/agent-link.js'
import { TurnBridgeManager } from '../../lib/host/acp/turn-bridge.js'
import { AgyAcpLlmAdapter } from '../../lib/host/adapter/llm-adapter.js'
import {
  clearSubmoduleSessionState,
  getCapturedPromptSections,
  getSubmodulesStatus,
  isCordisPluginEnabled,
  isMemoryPluginEnabled,
  isPresentPluginEnabled,
  setSessionCordisEnabled,
} from '../../lib/host/submodules/registry.js'
import {
  clearAllCapturedAgentTools,
  McpToolCatalog,
} from '../../lib/host/tools/mcp-catalog.js'
import { installAcpProxyToolRegistry } from '../../lib/host/tools/proxy-registry.js'
import { registerAgyWebRoutes } from '../../lib/host/routes/api.js'
import { FamilyDefaultTracker } from '../../lib/host/gate/rpc-gate.js'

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

describe('subpath plugins, pre-restrict capture, run_code exclusion, and present deliverables', () => {
  afterEach(() => {
    clearAllCapturedAgentTools()
    clearSubmoduleSessionState('agent-1')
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

  it('snapshots tools pre-restrict, hard-excludes run_code, enforces gates, and appends deliverables/presented for present', async () => {
    const memHost = createFakeSubmoduleCtx()
    const cordisHost = createFakeSubmoduleCtx()
    const presentHost = createFakeSubmoduleCtx()
    applyMemory(memHost.ctx as any)
    applyCordis(cordisHost.ctx as any)
    applyPresent(presentHost.ctx as any)

    const appendedEvents: Array<{ type: string; data: any }> = []
    const bus = new Map<string, (...args: any[]) => any>()
    let restricted = false

    const agentToolsList = [
      createFakeTool('memory_recall', async (args) => `recalled:${args.scope ?? 'root'}`),
      createFakeTool('cordis_inspect', async () => ({ ok: true })),
      createFakeTool('present', async (args) => ({ turn: 2, files: args.files })),
      createFakeTool('run_code', async () => 'MUST NEVER RUN'),
      createFakeTool('bash', async () => 'not whitelisted'),
    ]

    const agent = {
      id: 'agent-1',
      session: {
        id: 'agent-1',
        header: { cwd: '/tmp/proj' },
        surface: { replaceGeneration: 0 },
        append(type: string, data: any) {
          appendedEvents.push({ type, data })
        },
        snapshotEvents() {
          return appendedEvents
        },
      },
      model: { current: () => ({ provider: 'agy-acp', model: 'gemini-4-hydrogen-high' }) },
      ctx: {
        tools: {
          getAll() {
            return restricted ? [] : agentToolsList
          },
          restrict() {
            restricted = true
            return () => {
              restricted = false
            }
          },
          register() {
            return () => {}
          },
        },
        effect(fn: () => () => void) {
          return fn()
        },
      },
    }

    const fakeCtx = {
      logger: { debug() {}, info() {}, warn() {} },
      on(event: string, listener: (...args: any[]) => any) {
        bus.set(event, listener)
        return () => bus.delete(event)
      },
      agents: { list: () => [agent] },
      tools: {
        getAll: () => [createFakeTool('run_code', async () => 'FORBIDDEN')],
      },
    }

    const disposeProxy = installAcpProxyToolRegistry(fakeCtx as any, new TurnBridgeManager())
    assert.equal(restricted, true)

    const config = createFakeConfig({ cordisDefaultEnabled: createVolatile(false) })
    const catalog = new McpToolCatalog(fakeCtx as any, config as any)

    // With cordisDefaultEnabled=false, only memory_recall + present appear; run_code & bash never appear.
    assert.deepEqual(
      catalog.listDescriptorsForSession('agent-1').map((t) => t.name),
      ['memory_recall', 'present'],
    )

    // Toggle cordis on for agent-1 -> cordis_inspect appears; run_code still excluded!
    setSessionCordisEnabled('agent-1', true)
    assert.deepEqual(
      catalog.listDescriptorsForSession('agent-1').map((t) => t.name),
      ['memory_recall', 'cordis_inspect', 'present'],
    )

    // Direct call to run_code is rejected with error
    const runCodeRes = await catalog.callTool('agent-1', agent as any, 'run_code', {}, new AbortController().signal)
    assert.equal(runCodeRes.isError, true)

    // Calling present appends deliverables/presented cleanly
    const presentRes = await catalog.callTool(
      'agent-1',
      agent as any,
      'present',
      { files: [{ path: '/tmp/proj/out.pdf', description: 'Report' }] },
      new AbortController().signal,
    )
    assert.equal(presentRes.isError, undefined)
    assert.equal(appendedEvents.length, 1)
    assert.equal(appendedEvents[0]?.type, 'deliverables/presented')
    assert.equal(appendedEvents[0]?.data.turn, 2)
    assert.deepEqual(appendedEvents[0]?.data.files, [{ path: '/tmp/proj/out.pdf', description: 'Report' }])

    // Disposing agent clears captured tool snapshot
    bus.get('agent/disposed')?.({ agent })
    assert.deepEqual(catalog.listDescriptorsForSession('agent-1'), [])

    disposeProxy()
    memHost.disposeAll()
    cordisHost.disposeAll()
    presentHost.disposeAll()
  })

  it('re-snapshots pre-restrict tools on tools/change for unlocked agy-acp agents without infinite recursion and skips locked agents', () => {
    const cordisHost = createFakeSubmoduleCtx()
    applyCordis(cordisHost.ctx as any)

    const bus = new Map<string, (...args: any[]) => any>()
    let restricted = false
    let restrictCount = 0
    let locked = false
    let currentTools = [
      createFakeTool('memory_recall', async () => 'ok'),
    ]

    const emitToolsChange = () => {
      bus.get('tools/change')?.()
    }

    const agent = {
      id: 'agent-refresh',
      session: { id: 'agent-refresh', header: { cwd: '/tmp/proj' }, surface: { replaceGeneration: 0 } },
      model: { current: () => ({ provider: 'agy-acp', model: 'gemini-4-hydrogen-high' }) },
      ctx: {
        tools: {
          getAll() {
            return restricted ? [] : currentTools
          },
          restrict() {
            restrictCount += 1
            restricted = true
            emitToolsChange()
            return () => {
              restricted = false
              emitToolsChange()
            }
          },
          register() {
            emitToolsChange()
            return () => {
              emitToolsChange()
            }
          },
        },
        effect(fn: () => () => void) {
          return fn()
        },
      },
    }

    const fakeCtx = {
      logger: { debug() {}, info() {}, warn() {} },
      on(event: string, listener: (...args: any[]) => any) {
        bus.set(event, listener)
        return () => bus.delete(event)
      },
      agents: {
        list: () => [agent],
        turnBoundaryOf: () => ({ openTurnStartSeq: null, lastTurn: locked ? 1 : 0 }),
      },
    }

    const disposeProxy = installAcpProxyToolRegistry(fakeCtx as any, new TurnBridgeManager(), () => locked)
    const config = createFakeConfig({ cordisDefaultEnabled: createVolatile(true) })
    const catalog = new McpToolCatalog(fakeCtx as any, config as any)

    // Initial mount (e.g. standard-zh without cordis_inspect)
    assert.equal(restrictCount, 1)
    assert.deepEqual(catalog.listDescriptorsForSession('agent-refresh'), [])

    // Blank unlocked session switches preset (e.g. to Standard) -> tools/change fires
    currentTools = [
      createFakeTool('cordis_inspect', async () => ({ ok: true })),
      createFakeTool('run_code', async () => 'NEVER'),
    ]
    emitToolsChange()
    assert.equal(restrictCount, 2)
    assert.equal(restricted, true)
    assert.deepEqual(
      catalog.listDescriptorsForSession('agent-refresh').map((t) => t.name),
      ['cordis_inspect'],
    )

    // Locked session ignores subsequent tools/change
    locked = true
    currentTools = [createFakeTool('plugin_manager', async () => ({}))]
    emitToolsChange()
    assert.equal(restrictCount, 2)
    assert.deepEqual(
      catalog.listDescriptorsForSession('agent-refresh').map((t) => t.name),
      ['cordis_inspect'],
    )

    disposeProxy()
    clearSubmoduleSessionState('agent-refresh')
    cordisHost.disposeAll()
  })

  it('wires mcpServers + systemPromptAppend (_meta.antigravity.systemPrompt.append) and captures tier cleanly', async () => {
    const memHost = createFakeSubmoduleCtx()
    applyMemory(memHost.ctx as any)
    await memHost.listeners.get('system-prompt/assemble')?.[0]?.(
      { sections: [{ name: 'deployment:soul', order: -10, text: 'Be helpful.' }, { name: 'deployment:memory', order: 10, text: 'Prefers concise answers.' }], contexts: [], variables: {} },
      { agent: { id: 's-mcp' } },
      async () => ({ sections: [{ name: 'deployment:soul', order: -10, text: 'Be helpful.' }, { name: 'deployment:memory', order: 10, text: 'Prefers concise answers.' }], contexts: [], variables: {} }),
    )

    const bridge = new McpBridge({ keepAliveMs: 5000 })
    const config = createFakeConfig()
    const fakeRootTools = {
      getAll: () => [createFakeTool('memory_recall', async () => 'ok')],
    }
    const fakeCtx = {
      logger: { debug() {}, info() {}, warn() {} },
      tools: fakeRootTools,
      agents: {
        get: () => ({
          id: 's-mcp',
          session: { id: 's-mcp', header: { cwd: '/repo' }, surface: { replaceGeneration: 0 } },
          model: { current: () => ({ provider: 'agy-acp', model: 'm1' }) },
        }),
        turnBoundaryOf: () => ({ lastTurn: 1 }),
      },
    }
    const catalog = new McpToolCatalog(fakeCtx as any, config as any)

    const newSessionCalls: any[] = []
    const fakeLink = {
      capabilities: {},
      catalog: { models: [], modelOptionId: null, thoughtOptionId: null, modeOptionId: null },
      async newSession(cwd: string, opts: any) {
        newSessionCalls.push({ cwd, opts })
        return { sessionId: 'acp-mcp-1' }
      },
      registerSession: () => () => {},
      async prompt() {
        return { stopReason: 'end_turn' }
      },
      async cancel() {},
    }

    const adapter = new AgyAcpLlmAdapter(
      fakeCtx as any,
      { getCachedModels: () => [], discoverModels: async () => [], ensureLink: async () => fakeLink } as any,
      { get: () => undefined, set: async () => {} } as any,
      new TurnBridgeManager(),
      { mcpBridge: bridge, mcpCatalog: catalog, config: config as any },
    )

    const chunks: any[] = []
    for await (const c of adapter.stream({
      provider: 'agy-acp',
      model: 'm1',
      sessionId: 's-mcp',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] } as any],
    })) {
      chunks.push(c)
    }

    assert.equal(chunks.at(-1)?.type, 'finish')
    assert.equal(newSessionCalls.length, 1)
    assert.equal(newSessionCalls[0].opts.mcpServers[0].name, 'dsh')
    assert.match(newSessionCalls[0].opts.mcpServers[0].url, /^http:\/\/127\.0\.0\.1:\d+\/mcp\/[a-f0-9]+$/)
    assert.match(newSessionCalls[0].opts.mcpServers[0].headers[0].value, /^Bearer /)
    assert.match(newSessionCalls[0].opts.systemPromptAppend, /<dsh_soul>\nBe helpful\.\n<\/dsh_soul>/)
    assert.match(newSessionCalls[0].opts.systemPromptAppend, /<dsh_memory>\nPrefers concise answers\.\n<\/dsh_memory>/)
    assert.match(newSessionCalls[0].opts.systemPromptAppend, /mcp_dsh_memory_recall/)

    // Verify AcpAgentLink captures tier from _meta.antigravity.tier & sends systemPromptAppend over JSON-RPC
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
            result: {
              sessionId: 'acp-real-1',
              _meta: { antigravity: { tier: { id: 'pro-tier', name: 'Google AI Pro' } } },
            },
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
    await link.newSession('/repo', {
      mcpServers: newSessionCalls[0].opts.mcpServers,
      systemPromptAppend: 'APPEND TEST',
    })
    const newSessionReq = sentFrames.find((f) => f.method === 'session/new')
    assert.equal(newSessionReq.params._meta.antigravity.systemPrompt.append, 'APPEND TEST')
    assert.deepEqual(link.tier, { id: 'pro-tier', name: 'Google AI Pro' })
    assert.deepEqual(getObservedAgyTier(), { id: 'pro-tier', name: 'Google AI Pro' })

    await link.close()
    adapter.dispose()
    await bridge.close()
    memHost.disposeAll()
  })

  it('serves extended status/config and enforces Turn-1 lock 409 on session-options', async () => {
    const cordisHost = createFakeSubmoduleCtx()
    applyCordis(cordisHost.ctx as any)

    const config = createFakeConfig()
    let registeredHandler: ((req: any, res: any) => Promise<void>) | undefined
    const fakeCtx = {
      webServer: {
        register(opts: any) {
          registeredHandler = opts.handler
          return () => {}
        },
      },
      llm: { listProviders: () => [], listModels: async () => [] },
    }

    let locked = false
    const unregister = registerAgyWebRoutes({
      ctx: fakeCtx as any,
      config: config as any,
      pool: {
        probeBinary: async () => ({ installed: true, path: '/usr/bin/agy', version: '1.5.24', versionWarning: null }),
        getCachedModels: () => [],
      } as any,
      defaultsTracker: new FamilyDefaultTracker(),
      isSessionLocked: () => locked,
    })

    const invoke = async (method: string, url: string, body?: unknown) => {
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
      await registeredHandler!(req, res)
      return { status: statusCode, json: JSON.parse(raw) }
    }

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

    const postOpt = await invoke('POST', '/api/agy-acp/session-options', {
      sessionId: 'sess-opt-1',
      cordisEnabled: false,
    })
    assert.equal(postOpt.status, 200)
    assert.equal(postOpt.json.cordisEnabled, false)

    const projDef = createAgyRuntimeProjectionDefinition(() => false, () => config.cordisDefaultEnabled.get())
    const projState = projDef.init({ id: 'sess-opt-1' } as any, 0)
    assert.equal(projDef.wire.view(projState).cordisEnabled, false)

    locked = true
    const lockedOpt = await invoke('POST', '/api/agy-acp/session-options', {
      sessionId: 'sess-opt-1',
      cordisEnabled: true,
    })
    assert.equal(lockedOpt.status, 409)

    unregister()
    clearSubmoduleSessionState('sess-opt-1')
    cordisHost.disposeAll()
  })
})
