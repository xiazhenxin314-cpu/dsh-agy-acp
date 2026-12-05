import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import type { AssembledSection, PromptPresentation } from '@deepseek-ai/dsh-system-prompt'
import { installAntigravityTrajectoryPromptFilter } from '../../lib/host/adapter/trajectory-prompt.js'
import { FamilyDefaultTracker } from '../../lib/host/gate/rpc-gate.js'
import { apply as applyMemory } from '../../lib/host/memory.js'
import { apply as applyPresent } from '../../lib/host/present.js'
import { registerAgyWebRoutes } from '../../lib/host/routes/api.js'
import {
  clearSubmoduleSessionState,
  getCapturedPromptSections,
} from '../../lib/host/submodules/registry.js'
import { clearAllCapturedAgentTools, McpToolCatalog } from '../../lib/host/tools/mcp-catalog.js'
import { installAcpProxyToolRegistry } from '../../lib/host/tools/proxy-registry.js'
import { TurnBridgeManager } from '../../lib/host/acp/turn-bridge.js'

function createVolatile<T>(initial: T) {
  let value = initial
  return {
    get: () => value,
    set: (next: T) => {
      value = next
    },
  }
}

type WaterfallListener = (
  assembly: PromptPresentation,
  context: Record<string, unknown>,
  next: () => Promise<PromptPresentation>,
) => Promise<PromptPresentation>

function createWaterfallHost() {
  const disposers: Array<() => void> = []
  const assembleListeners: WaterfallListener[] = []
  const eventListeners = new Map<string, Array<(...args: any[]) => any>>()

  const ctx = {
    logger: { debug() {}, info() {}, warn() {} },
    effect(fn: () => () => void) {
      const dispose = fn()
      disposers.push(dispose)
      return dispose
    },
    on(event: string, listener: (...args: any[]) => any, options?: { prepend?: boolean } | boolean) {
      if (event === 'system-prompt/assemble') {
        const prepend = typeof options === 'boolean' ? options : Boolean(options?.prepend)
        if (prepend) {
          assembleListeners.unshift(listener as WaterfallListener)
        } else {
          assembleListeners.push(listener as WaterfallListener)
        }
        return () => {
          const idx = assembleListeners.indexOf(listener as WaterfallListener)
          if (idx >= 0) assembleListeners.splice(idx, 1)
        }
      }
      const list = eventListeners.get(event) ?? []
      list.push(listener)
      eventListeners.set(event, list)
      return () => {
        const idx = list.indexOf(listener)
        if (idx >= 0) list.splice(idx, 1)
      }
    },
  }

  const runAssemble = async (
    assembly: PromptPresentation,
    context: Record<string, unknown>,
  ): Promise<PromptPresentation> => {
    const chain = assembleListeners.reduceRight<() => Promise<PromptPresentation>>(
      (next, listener) => () => listener(assembly, context, next),
      () => Promise.resolve(assembly),
    )
    return chain()
  }

  return {
    ctx,
    runAssemble,
    emit(event: string, ...args: any[]) {
      for (const listener of [...(eventListeners.get(event) ?? [])]) {
        listener(...args)
      }
    },
    disposeAll() {
      for (const d of disposers.splice(0).reverse()) {
        d()
      }
    },
  }
}

function makeFakeTool(name: string, description: string) {
  return {
    name,
    description,
    parameters: { type: 'object', properties: {} },
    async execute() {
      return 'ok'
    },
  }
}

const SAMPLE_DSH_SECTIONS: AssembledSection[] = [
  {
    name: 'deployment:harness-identity',
    order: -1000,
    text: 'You are an AI Agent powered by DeepSeek harness.',
  },
  {
    name: 'deployment:soul',
    order: 0,
    text: 'Workspace SOUL identity.',
  },
  {
    name: 'deployment:memory',
    order: 10,
    text: 'Workspace MEMORY entries.',
  },
  {
    name: 'tool:bash',
    order: 1000,
    text: 'Use bash to run shell commands.',
  },
  {
    name: 'skills:builtin',
    order: 3100,
    text: 'Built-in DSH skills catalog.',
  },
]

describe('Antigravity Trajectory truthfulness & pre-Turn-1 defaults', () => {
  afterEach(() => {
    clearAllCapturedAgentTools()
    clearSubmoduleSessionState('traj-agent-1')
    clearSubmoduleSessionState('traj-agent-2')
    clearSubmoduleSessionState('blank-agent-1')
  })

  for (const order of ['filter-first', 'memory-first'] as const) {
    it(`strips unforwarded DSH sections and mirrors verbatim forwarded sections or [] (${order})`, async () => {
      const host = createWaterfallHost()
      const soulMemoryEnabled = createVolatile(true)
      const presentEnabled = createVolatile(true)
      const config = {
        soulMemoryEnabled,
        cordisDefaultEnabled: createVolatile(false),
        presentEnabled,
      }
      const rootTools = {
        getAll: () => [
          makeFakeTool('memory_recall', 'Recall DSH memory'),
          makeFakeTool('present', 'Present deliverable files'),
          makeFakeTool('run_code', 'Forbidden tool'),
          makeFakeTool('bash', 'Unbridged bash tool'),
        ],
      }
      Object.assign(host.ctx, { tools: rootTools })

      const catalog = new McpToolCatalog(host.ctx as any, config as any)
      let disposeFilter: (() => void) | undefined
      if (order === 'filter-first') {
        disposeFilter = installAntigravityTrajectoryPromptFilter(host.ctx as any, config as any, catalog)
        applyMemory(host.ctx as any)
      } else {
        applyMemory(host.ctx as any)
        disposeFilter = installAntigravityTrajectoryPromptFilter(host.ctx as any, config as any, catalog)
      }
      applyPresent(host.ctx as any)

      const agent = {
        id: 'traj-agent-1',
        model: { current: () => ({ provider: 'agy-acp', model: 'gemini-4-hydrogen-high' }) },
        ctx: { tools: rootTools },
      }

      const agyResult = await host.runAssemble(
        { sections: [...SAMPLE_DSH_SECTIONS], contexts: [], variables: {} },
        { agent, session: { id: 'traj-agent-1' }, modelSelection: { provider: 'agy-acp', model: 'gemini-4-hydrogen-high' } },
      )

      // Raw SOUL/MEMORY still captured by ./memory regardless of listener order.
      const captured = getCapturedPromptSections('traj-agent-1')
      assert.equal(captured?.soul, 'Workspace SOUL identity.')
      assert.equal(captured?.memory, 'Workspace MEMORY entries.')

      // DSH identity, bash tool prompt, and skills are stripped; only verbatim forwarded sections remain.
      assert.deepEqual(
        agyResult.sections.map((s) => s.name),
        ['dsh:soul', 'dsh:memory', 'dsh:mcp-tools'],
      )
      const joinedAgyText = agyResult.sections.map((s) => s.text).join('\n')
      assert.equal(joinedAgyText.includes('You are an AI Agent powered by DeepSeek harness.'), false)
      assert.equal(joinedAgyText.includes('Use bash to run shell commands.'), false)
      assert.equal(joinedAgyText.includes('Built-in DSH skills catalog.'), false)
      assert.equal(joinedAgyText.includes('are NOT forwarded'), false)
      assert.equal(joinedAgyText.includes('Antigravity ACP native runtime'), false)

      assert.equal(agyResult.sections[0]!.interpolate, false)
      assert.equal(agyResult.sections[0]!.text, '<dsh_soul>\nWorkspace SOUL identity.\n</dsh_soul>')
      assert.equal(agyResult.sections[1]!.text, '<dsh_memory>\nWorkspace MEMORY entries.\n</dsh_memory>')
      assert.match(agyResult.sections[2]!.text, /<dsh_mcp_tools>/)
      assert.match(agyResult.sections[2]!.text, /mcp_dsh_memory_recall/)
      assert.match(agyResult.sections[2]!.text, /mcp_dsh_present/)
      assert.equal(agyResult.sections[2]!.text.includes('run_code'), false)

      // When soulMemoryEnabled is false, dsh:soul & dsh:memory are omitted too.
      soulMemoryEnabled.set(false)
      const noMemResult = await host.runAssemble(
        { sections: [...SAMPLE_DSH_SECTIONS], contexts: [], variables: {} },
        { agent, session: { id: 'traj-agent-1' }, modelSelection: { provider: 'agy-acp', model: 'gemini-4-hydrogen-high' } },
      )
      assert.deepEqual(noMemResult.sections.map((s) => s.name), ['dsh:mcp-tools'])
      assert.equal(noMemResult.sections[0]!.text.includes('mcp_dsh_memory_recall'), false)
      assert.match(noMemResult.sections[0]!.text, /mcp_dsh_present/)

      // When nothing is forwarded (no soul/memory, no MCP tools), Trajectory renders [].
      presentEnabled.set(false)
      const emptyResult = await host.runAssemble(
        { sections: [...SAMPLE_DSH_SECTIONS], contexts: [], variables: {} },
        { agent, session: { id: 'traj-agent-1' }, modelSelection: { provider: 'agy-acp', model: 'gemini-4-hydrogen-high' } },
      )
      assert.deepEqual(emptyResult.sections, [])

      // DSH provider passes sections through completely untouched.
      const dshResult = await host.runAssemble(
        { sections: [...SAMPLE_DSH_SECTIONS], contexts: [], variables: {} },
        {
          agent: { id: 'traj-agent-2', model: { current: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) } },
          session: { id: 'traj-agent-2' },
          modelSelection: { provider: 'deepseek', model: 'deepseek-chat' },
        },
      )
      assert.deepEqual(dshResult.sections.map((s) => s.name), SAMPLE_DSH_SECTIONS.map((s) => s.name))

      disposeFilter?.()
      host.disposeAll()
    })
  }

  it('snapshots MCP tools and restricts native tools on agent/created when agentDefaultModel is agy-acp (pre-Turn-1)', () => {
    const host = createWaterfallHost()
    applyMemory(host.ctx as any)
    applyPresent(host.ctx as any)

    let restrictedAllow: readonly string[] | undefined
    const registeredProxyNames: string[] = []
    const nativeTools = [
      makeFakeTool('bash', 'Native bash'),
      makeFakeTool('read', 'Native read'),
      makeFakeTool('memory_recall', 'Recall memory'),
      makeFakeTool('present', 'Present files'),
      makeFakeTool('run_code', 'Excluded'),
    ]

    const agentTools = {
      getAll: () => (restrictedAllow ? [] : nativeTools),
      restrict(rule: { allow: readonly string[] }) {
        restrictedAllow = rule.allow
        return () => {
          restrictedAllow = undefined
        }
      },
      register(def: { name: string }) {
        registeredProxyNames.push(def.name)
        return () => {}
      },
    }

    const blankAgent = {
      id: 'blank-agent-1',
      session: { id: 'blank-agent-1', snapshotEvents: () => [] },
      // Blank session before Turn 1: agent.model.current() is undefined!
      model: { current: () => undefined },
      ctx: {
        tools: agentTools,
        effect(fn: () => () => void) {
          return fn()
        },
      },
    }

    Object.assign(host.ctx, {
      agents: { list: () => [] },
      agentDefaultModel: {
        currentSelection: () => ({ provider: 'agy-acp', model: 'gemini-4-hydrogen-high' }),
      },
    })

    const disposeProxy = installAcpProxyToolRegistry(host.ctx as any, new TurnBridgeManager())
    host.emit('agent/created', { agent: blankAgent })

    // Native DSH tools are immediately restricted BEFORE Turn 1 ToolStep.capture().
    assert.deepEqual(restrictedAllow, [])
    assert.equal(registeredProxyNames.includes('acp_read'), true)

    const config = {
      soulMemoryEnabled: createVolatile(true),
      cordisDefaultEnabled: createVolatile(false),
      presentEnabled: createVolatile(true),
    }
    const catalog = new McpToolCatalog(host.ctx as any, config as any)
    assert.deepEqual(
      catalog.describeForAgent(blankAgent as any).map((t) => t.name),
      ['memory_recall', 'present'],
    )

    // Subsequent tools/change on that still-blank session cleanly re-snapshots without recursion.
    restrictedAllow = undefined
    nativeTools.push(makeFakeTool('memory_write_root', 'Write memory root'))
    host.emit('tools/change')
    assert.deepEqual(restrictedAllow, [])
    assert.deepEqual(
      catalog.describeForAgent(blankAgent as any).map((t) => t.name),
      ['memory_recall', 'present', 'memory_write_root'],
    )

    disposeProxy()
    host.disposeAll()
  })

  it('persists and validates staticVisualMode, heroTitle, and heroBadge per DSH_HOME config', async () => {
    const volatileStore: Record<string, any> = {
      dshTheme: 'dsh-native',
      agyTheme: 'gemini-optical',
      activeTheme: 'dsh-native',
      agyAutoLink: true,
      agyAutoTheme: 'gemini-optical',
      manualOverride: false,
      soulMemoryEnabled: true,
      cordisDefaultEnabled: false,
      presentEnabled: true,
      hideHeroPresetInAgy: true,
      filterSidebarByEngine: true,
      staticVisualMode: false,
      heroTitle: '',
      heroBadge: '',
      accountRemark: '',
    }

    const config: Record<string, any> = {
      agyBin: 'agy',
      strictSingleModelLock: false,
    }
    for (const key of Object.keys(volatileStore)) {
      config[key] = {
        get: () => volatileStore[key],
        set: (next: any) => {
          volatileStore[key] = next
        },
      }
    }

    let handler: ((req: any, res: any) => Promise<void>) | undefined
    const unregister = registerAgyWebRoutes({
      ctx: {
        fiber: { entry: { id: 'agy-acp' } },
        configEditor: {
          async edit(_entry: unknown, fn: (cur: Record<string, unknown>) => Record<string, unknown>) {
            const next = fn({ ...volatileStore })
            Object.assign(volatileStore, next)
          },
        },
        webServer: {
          register(opts: any) {
            handler = opts.handler
            return () => {}
          },
        },
        llm: { listProviders: () => [], listModels: async () => [] },
      } as any,
      config: config as any,
      pool: {
        probeBinary: async () => ({ installed: true, path: 'agy', version: '1.5.24', versionWarning: null }),
        getCachedModels: () => [],
      } as any,
      defaultsTracker: new FamilyDefaultTracker(),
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
      await handler!(req, res)
      return { status: statusCode, json: JSON.parse(raw) }
    }

    const initialStatus = await invoke('GET', '/api/agy-acp/status')
    assert.equal(initialStatus.status, 200)
    assert.equal(initialStatus.json.staticVisualMode, false)
    assert.equal(initialStatus.json.heroTitle, '')
    assert.equal(initialStatus.json.heroBadge, '')

    const updated = await invoke('POST', '/api/agy-acp/config', {
      staticVisualMode: true,
      heroTitle: '  Antigravity Studio  ',
      heroBadge: '  PRO  ',
    })
    assert.equal(updated.status, 200)
    assert.equal(updated.json.staticVisualMode, true)
    assert.equal(updated.json.heroTitle, 'Antigravity Studio')
    assert.equal(updated.json.heroBadge, 'PRO')

    const refreshedStatus = await invoke('GET', '/api/agy-acp/status')
    assert.equal(refreshedStatus.json.staticVisualMode, true)
    assert.equal(refreshedStatus.json.heroTitle, 'Antigravity Studio')
    assert.equal(refreshedStatus.json.heroBadge, 'PRO')

    assert.equal((await invoke('POST', '/api/agy-acp/config', { staticVisualMode: 'yes' })).status, 400)
    assert.equal((await invoke('POST', '/api/agy-acp/config', { heroTitle: 'x'.repeat(81) })).status, 400)
    assert.equal((await invoke('POST', '/api/agy-acp/config', { heroBadge: 'x'.repeat(33) })).status, 400)
    assert.equal((await invoke('POST', '/api/agy-acp/config', { heroTitle: 123 })).status, 400)

    unregister()
  })
})
