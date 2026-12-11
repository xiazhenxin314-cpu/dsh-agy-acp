/** Truthfulness of what AGY forwards via ./bridge: prompt sections, captured soul/memory, and config routes. */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { AssembledSection, PromptPresentation } from '@deepseek-ai/dsh-system-prompt'
import { assembleAcpSystemPrompt } from '../../lib/host/adapter/trajectory-prompt.js'
import { apply as applyBridge } from '../../lib/host/bridge.js'
import { getActiveBridgeRuntime } from '../../lib/host/bridge-host.js'
import { FamilyDefaultTracker } from '../../lib/host/gate/family-defaults.js'
import { registerAgyWebRoutes } from '../../lib/host/routes/api.js'
import { registerThemesWebRoutes } from '../../lib/host/routes/themes-api.js'
import { registerThemesActivation } from '../../lib/host/theme-state.js'
import { createThemesWriter } from '../../lib/host/themes-config.js'

type WaterfallListener = (
  assembly: PromptPresentation,
  context: Record<string, unknown>,
  next: () => Promise<PromptPresentation>,
) => Promise<PromptPresentation>

function createWaterfallHost(tools: any[]) {
  const disposers: Array<() => void> = []
  const assembleListeners: WaterfallListener[] = []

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

  const ctx: any = {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    effect(fn: () => () => void) {
      const dispose = fn()
      disposers.push(dispose)
      return dispose
    },
    on(event: string, listener: (...args: any[]) => any, options?: { prepend?: boolean } | boolean) {
      if (event === 'system-prompt/assemble') {
        const prepend = typeof options === 'boolean' ? options : Boolean(options?.prepend)
        if (prepend) assembleListeners.unshift(listener as WaterfallListener)
        else assembleListeners.push(listener as WaterfallListener)
        return () => {
          const idx = assembleListeners.indexOf(listener as WaterfallListener)
          if (idx >= 0) assembleListeners.splice(idx, 1)
        }
      }
      return () => {}
    },
    tools: {
      getAll: () => tools,
      get: (name: string) => tools.find((t) => t.name === name),
    },
    systemPrompt: {
      assemble: async (context: Record<string, unknown>) =>
        runAssemble({ sections: [...SAMPLE_DSH_SECTIONS], contexts: [], variables: {} }, context),
    },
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
  it('strips unforwarded DSH sections, mirrors verbatim forwarded sections when ./bridge is active, and yields [] when ./bridge is disposed', async () => {
    const tools = [
      makeFakeTool('memory_recall', 'Recall DSH memory'),
      makeFakeTool('present', 'Present deliverable files'),
      makeFakeTool('run_code', 'Forbidden tool'),
      makeFakeTool('bash', 'Unbridged bash tool'),
    ]
    const host = createWaterfallHost(tools)
    applyBridge(host.ctx)

    const agent: any = {
      id: 'traj-agent-1',
      session: { id: 'traj-agent-1', header: { cwd: '/tmp' } },
      model: { current: () => ({ provider: 'agy-acp', model: 'gemini-4-hydrogen-high' }) },
      ctx: { tools: host.ctx.tools },
    }

    try {
      const agyResult = await assembleAcpSystemPrompt(host.ctx, agent)

      // DSH identity, bash tool prompt, and skills are stripped; only verbatim forwarded sections remain.
      assert.deepEqual(
        agyResult.sections.map((s) => s.name),
        ['dsh:soul', 'dsh:memory', 'dsh:mcp-tools', 'dsh:present-guidance'],
      )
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
      assert.equal(agyResult.append, agyResult.sections.map((s) => s.text).join('\n\n'))

      // DSH provider passes raw sections through untouched.
      const dshResult = await host.runAssemble(
        { sections: [...SAMPLE_DSH_SECTIONS], contexts: [], variables: {} },
        {
          agent: { id: 'traj-agent-2', model: { current: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) } },
          session: { id: 'traj-agent-2' },
          modelSelection: { provider: 'deepseek', model: 'deepseek-chat' },
        },
      )
      assert.deepEqual(dshResult.sections.map((s) => s.name), SAMPLE_DSH_SECTIONS.map((s) => s.name))
    } finally {
      host.disposeAll()
    }

    // Once ./bridge is disposed, Core forwards zero sections.
    assert.equal(getActiveBridgeRuntime(), null)
    const emptyResult = await assembleAcpSystemPrompt(host.ctx, agent)
    assert.deepEqual(emptyResult.sections, [])
    assert.equal(emptyResult.append, '')
  })

  it('persists and validates staticVisualMode, heroTitle, and heroBadge per DSH_HOME config', async () => {
    const mainStore: Record<string, any> = {
      hideHeroPresetInAgy: true,
      filterSidebarByEngine: true,
      forwardWorkspaceInstructions: false,
    }
    const themesStore: Record<string, any> = {
      staticVisualMode: false,
      heroAsciiEnabled: true,
      heroAsciiLayout: 'twins-diagonal',
      heroAsciiColorMode: 'mono-tint',
      heroAsciiCellSize: 10,
      heroTitle: '',
      heroBadge: '',
    }
    const rows: Record<string, Record<string, any>> = {
      'agy-acp': { dshTheme: 'editorial-warm', ...mainStore },
      'agy-acp-themes': { ...themesStore },
    }
    const volatile = (store: Record<string, any>, key: string) => ({
      get: () => store[key],
      set: (next: any) => {
        store[key] = next
      },
    })

    const mainConfig: Record<string, any> = { agyBin: 'agy', strictSingleModelLock: false }
    for (const key of Object.keys(mainStore)) mainConfig[key] = volatile(mainStore, key)
    const themesConfig: Record<string, any> = {}
    for (const key of Object.keys(themesStore)) themesConfig[key] = volatile(themesStore, key)

    const handlers = new Map<string, (req: any, res: any, peer?: any) => Promise<void>>()
    const ctx: any = {
      fiber: { entry: { id: 'agy-acp', options: { name: '@xiaoxia/dsh-agy-acp' } } },
      configEditor: {
        async edit(entry: any, fn: (cur: Record<string, unknown>) => Record<string, unknown>) {
          rows[entry.id] = { ...fn({ ...(rows[entry.id] ?? {}) }) }
        },
        configuration() {
          return Object.keys(rows).map((id) => ({ entry: { id, options: { name: id } }, override: { ...rows[id] } }))
        },
      },
      webServer: {
        register(opts: any) {
          handlers.set(opts.path, opts.handler)
          return () => {}
        },
      },
      llm: { listProviders: () => [], listModels: async () => [] },
    }

    const themesEntry = { id: 'agy-acp-themes', options: { name: '@xiaoxia/dsh-agy-acp/themes' } }
    const writer = createThemesWriter({
      config: themesConfig as any,
      getEntry: () => themesEntry,
      getEditor: () => ctx.configEditor,
    })
    const releaseThemes = registerThemesActivation(writer)
    const unregisterThemes = registerThemesWebRoutes({ ctx, writer })
    const unregisterMain = registerAgyWebRoutes({
      ctx,
      config: mainConfig as any,
      pool: {
        probeBinary: async () => ({ installed: true, path: 'agy', version: '1.5.24', versionWarning: null }),
        getCachedModels: () => [],
      } as any,
      defaultsTracker: new FamilyDefaultTracker(),
    })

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
      const handler = url.startsWith('/api/agy-acp-themes') ? handlers.get('/api/agy-acp-themes') : handlers.get('/api/agy-acp')
      await handler!(req, res, peer)
      return { status: statusCode, json: JSON.parse(raw) }
    }

    const mainStatus = await invoke('GET', '/api/agy-acp/status')
    assert.equal(mainStatus.status, 200)
    assert.equal('themeConfig' in mainStatus.json, false)
    assert.equal('staticVisualMode' in mainStatus.json, false)
    assert.equal(mainStatus.json.hideHeroPresetInAgy, true)

    const initialStatus = await invoke('GET', '/api/agy-acp-themes/status')
    assert.equal(initialStatus.status, 200)
    assert.equal(initialStatus.json.enabled, true)
    assert.equal(initialStatus.json.staticVisualMode, false)
    assert.equal(initialStatus.json.heroTitle, '')
    assert.equal(initialStatus.json.heroBadge, '')
    assert.equal(initialStatus.json.dshTheme, 'editorial-warm')

    const updated = await invoke('POST', '/api/agy-acp/config', {
      staticVisualMode: true,
      heroTitle: '  Antigravity Studio  ',
      heroBadge: '  PRO  ',
    })
    assert.equal(updated.status, 200)
    assert.equal(updated.json.staticVisualMode, true)
    assert.equal(updated.json.heroTitle, 'Antigravity Studio')
    assert.equal(updated.json.heroBadge, 'PRO')
    assert.equal(rows['agy-acp-themes']!.heroTitle, 'Antigravity Studio')
    assert.equal(rows['agy-acp']!.dshTheme, 'editorial-warm')

    const refreshedStatus = await invoke('GET', '/api/agy-acp-themes/status')
    assert.equal(refreshedStatus.json.staticVisualMode, true)
    assert.equal(refreshedStatus.json.heroTitle, 'Antigravity Studio')
    assert.equal(refreshedStatus.json.heroBadge, 'PRO')

    assert.equal((await invoke('POST', '/api/agy-acp/config', { staticVisualMode: 'yes' })).status, 400)
    assert.equal((await invoke('POST', '/api/agy-acp/config', { heroTitle: 'x'.repeat(81) })).status, 400)
    assert.equal((await invoke('POST', '/api/agy-acp/config', { heroBadge: 'x'.repeat(33) })).status, 400)
    assert.equal((await invoke('POST', '/api/agy-acp/config', { heroTitle: 123 })).status, 400)

    assert.equal((await invoke('GET', '/api/agy-acp-themes/status', undefined, { principal: { kind: 'viewer' } })).status, 403)

    unregisterMain()
    unregisterThemes()
    releaseThemes()
  })
})
