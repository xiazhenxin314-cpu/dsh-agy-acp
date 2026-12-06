/** Truthfulness of what AGY forwards: prompt sections, captured soul/memory, and config routes. */
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import type { AssembledSection, PromptPresentation } from '@deepseek-ai/dsh-system-prompt'
import { filterAntigravityTrajectorySections } from '../../lib/host/adapter/trajectory-prompt.js'
import { FamilyDefaultTracker } from '../../lib/host/gate/family-defaults.js'
import { apply as applyMemory } from '../../lib/host/memory.js'
import { apply as applyPresent } from '../../lib/host/present.js'
import { registerAgyWebRoutes } from '../../lib/host/routes/api.js'
import {
  clearSubmoduleSessionState,
  getCapturedPromptSections,
  isMemoryPluginEnabled,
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

type WaterfallListener = (
  assembly: PromptPresentation,
  context: Record<string, unknown>,
  next: () => Promise<PromptPresentation>,
) => Promise<PromptPresentation>

function createWaterfallHost() {
  const disposers: Array<() => void> = []
  const assembleListeners: WaterfallListener[] = []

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
      return () => {}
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
    disposeAll() {
      for (const d of disposers.splice(0).reverse()) d()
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
  { name: 'deployment:harness-identity', order: -1000, text: 'You are an AI Agent powered by DeepSeek harness.' },
  { name: 'deployment:soul', order: 0, text: 'Workspace SOUL identity.' },
  { name: 'deployment:memory', order: 10, text: 'Workspace MEMORY entries.' },
  { name: 'tool:bash', order: 1000, text: 'Use bash to run shell commands.' },
  { name: 'skills:builtin', order: 3100, text: 'Built-in DSH skills catalog.' },
]
describe('Antigravity Trajectory truthfulness', () => {
  afterEach(() => {
    clearSubmoduleSessionState('traj-agent-1')
    clearSubmoduleSessionState('traj-agent-2')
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
      if (order === 'filter-first') {
        applyMemory(host.ctx as any)
        applyPresent(host.ctx as any)
      } else {
        applyPresent(host.ctx as any)
        applyMemory(host.ctx as any)
      }

      const agent = {
        id: 'traj-agent-1',
        model: { current: () => ({ provider: 'agy-acp', model: 'gemini-4-hydrogen-high' }) },
        ctx: { tools: rootTools },
      }

      // No AGY system-prompt waterfall filter is installed any more: a standalone ACP
      // turn assembles its own prompt, so the filter is applied to the assembly here.
      const assemble = async (): Promise<{ sections: AssembledSection[] }> => {
        const raw = await host.runAssemble(
          { sections: [...SAMPLE_DSH_SECTIONS], contexts: [], variables: {} },
          { agent, session: { id: 'traj-agent-1' }, modelSelection: { provider: 'agy-acp', model: 'gemini-4-hydrogen-high' } },
        )
        const tools = catalog.describeForAgent(agent as any, 'traj-agent-1')
        return {
          sections: filterAntigravityTrajectorySections(
            raw.sections as AssembledSection[],
            tools,
            isMemoryPluginEnabled() && soulMemoryEnabled.get(),
            catalog.getImageGenGuidance('traj-agent-1', tools),
          ),
        }
      }
      const agyResult = await assemble()

      // Raw SOUL/MEMORY are still captured by ./memory regardless of listener order.
      const captured = getCapturedPromptSections('traj-agent-1')
      assert.equal(captured?.soul, 'Workspace SOUL identity.')
      assert.equal(captured?.memory, 'Workspace MEMORY entries.')

      // DSH identity, bash tool prompt, and skills are stripped; only verbatim forwarded sections remain.
      assert.deepEqual(agyResult.sections.map((s) => s.name), ['dsh:soul', 'dsh:memory', 'dsh:mcp-tools'])
      const joinedAgyText = agyResult.sections.map((s) => s.text).join('\n')
      assert.equal(joinedAgyText.includes('You are an AI Agent powered by DeepSeek harness.'), false)
      assert.equal(joinedAgyText.includes('Use bash to run shell commands.'), false)
      assert.equal(joinedAgyText.includes('Built-in DSH skills catalog.'), false)
      assert.equal(agyResult.sections[0]!.interpolate, false)
      assert.equal(agyResult.sections[0]!.text, '<dsh_soul>\nWorkspace SOUL identity.\n</dsh_soul>')
      assert.equal(agyResult.sections[1]!.text, '<dsh_memory>\nWorkspace MEMORY entries.\n</dsh_memory>')
      assert.match(agyResult.sections[2]!.text, /<dsh_mcp_tools>/)
      assert.match(agyResult.sections[2]!.text, /mcp_dsh_memory_recall/)
      assert.match(agyResult.sections[2]!.text, /mcp_dsh_present/)
      assert.equal(agyResult.sections[2]!.text.includes('run_code'), false)

      // When soulMemoryEnabled is false, dsh:soul & dsh:memory are omitted too.
      soulMemoryEnabled.set(false)
      const noMemResult = await assemble()
      assert.deepEqual(noMemResult.sections.map((s) => s.name), ['dsh:mcp-tools'])
      assert.equal(noMemResult.sections[0]!.text.includes('mcp_dsh_memory_recall'), false)
      assert.match(noMemResult.sections[0]!.text, /mcp_dsh_present/)

      // When nothing is forwarded (no soul/memory, no MCP tools), Trajectory renders [].
      presentEnabled.set(false)
      const emptyResult = await assemble()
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

      host.disposeAll()
    })
  }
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

    const config: Record<string, any> = { agyBin: 'agy', strictSingleModelLock: false }
    for (const key of Object.keys(volatileStore)) {
      config[key] = {
        get: () => volatileStore[key],
        set: (next: any) => {
          volatileStore[key] = next
        },
      }
    }

    let handler: ((req: any, res: any, peer?: any) => Promise<void>) | undefined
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

    // Every plugin route admits only the local owner peer.
    const OWNER = { principal: { kind: 'owner' } }
    const invoke = async (method: string, url: string, body?: unknown, peer: any = OWNER) => {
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
      await handler!(req, res, peer)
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

    assert.equal((await invoke('GET', '/api/agy-acp/status', undefined, { principal: { kind: 'viewer' } })).status, 403)

    unregister()
  })
})
