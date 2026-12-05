import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { TurnBridgeManager } from '../../lib/host/acp/turn-bridge.js'
import { buildAcpPromptForTurn } from '../../lib/host/adapter/compaction-guard.js'
import { installAntigravityPreStepFilter } from '../../lib/host/adapter/pre-step-filter.js'
import {
  buildForwardedSystemPromptParts,
  formatForwardedSystemPromptAppend,
} from '../../lib/host/adapter/prompt-parts.js'
import { filterAntigravityTrajectorySections } from '../../lib/host/adapter/trajectory-prompt.js'
import { FamilyDefaultTracker } from '../../lib/host/gate/rpc-gate.js'
import { apply as applyImageGen, name as imageGenName } from '../../lib/host/image-gen.js'
import { apply as applyPresent } from '../../lib/host/present.js'
import {
  clearSubmoduleSessionState,
  isImageGenPluginEnabled,
} from '../../lib/host/submodules/registry.js'
import { clearAllCapturedAgentTools, McpToolCatalog } from '../../lib/host/tools/mcp-catalog.js'
import { installAcpProxyToolRegistry } from '../../lib/host/tools/proxy-registry.js'
import { IMAGE_GEN_TOOL_NAMES } from '../../lib/shared/constants.js'

function createVolatile<T>(initial: T) {
  let value = initial
  return {
    get: () => value,
    set: (next: T) => {
      value = next
    },
  }
}

function makeFakeTool(name: string, description = `Mock ${name}`) {
  return {
    name,
    description,
    parameters: { type: 'object', properties: {}, additionalProperties: true },
    output: {
      schema: { type: 'string' },
      render: (_args: any, val: any) => (Array.isArray(val) ? val : [{ type: 'text', text: String(val) }]),
    },
    async execute() {
      return 'ok'
    },
  }
}

describe('Module 4 (PTC NativeToolRegistry, <system-reminder>, ./image-gen, prompt-parts) & Module 5 (FamilyDefaultTracker)', () => {
  afterEach(() => {
    clearAllCapturedAgentTools()
    clearSubmoduleSessionState('ptc-agent-1')
    clearSubmoduleSessionState('img-sess-1')
  })

  it('overrides parent PtcToolRegistry via NativeToolRegistry setRoot so getAll()/ToolStep omit run_code while snapshotAllowedTools finds real tools', async (t) => {
    const rootCtx = new Context()
    rootCtx.reflect.provide('systemPrompt', { tools: () => () => {} })
    const toolsFiber = rootCtx.plugin(ToolsService)
    await toolsFiber.await()
    t.after(() => toolsFiber.dispose())

    const rootTools = rootCtx.get('tools') as ToolsService
    const realMemoryTool = makeFakeTool('memory_recall', 'Recall memory')
    const realImageGenTool = makeFakeTool('generate_image', 'Generate image')
    const runCodeTool = makeFakeTool('run_code', 'PTC runner')

    // Simulate a parent PTC registry on rootCtx whose getAll() returns ONLY run_code,
    // while real tools remain registered on rootTools for snapshotAllowedTools() lookup.
    rootTools.register(realMemoryTool as any)
    rootTools.register(realImageGenTool as any)
    class MockPtcRegistry extends NativeToolRegistry {
      constructor() {
        super('ptc-mock-root')
      }
      override get(name: string, scope?: unknown) {
        if (name === 'run_code') return runCodeTool as any
        return super.get(name, scope as any)
      }
      override getAll() {
        return [runCodeTool as any]
      }
    }
    const disposePtcRoot = rootTools.setRoot(new MockPtcRegistry())
    t.after(disposePtcRoot)

    // Before AGY mounts: ToolsService sees ONLY run_code!
    assert.deepEqual(rootTools.getAll().map((x) => x.name), ['run_code'])

    // Mint a real DSH agent scope under rootCtx (just like DSH AgentRegistry does).
    const req = createRequire(import.meta.url)
    const agentEntry = req.resolve('@deepseek-ai/dsh-agent')
    const scopePath = createRequire(agentEntry).resolve('@deepseek-ai/dsh-scope')
    const { createScope } = (await import(pathToFileURL(scopePath).href)) as {
      createScope: (ctx: Context, key: unknown) => { ctx: Context; dispose: () => Promise<void> }
    }

    let currentProvider = 'agy-acp'
    const fakeAgent: any = {
      id: 'ptc-agent-1',
      session: { id: 'ptc-agent-1', snapshotEvents: () => [] },
      model: { current: () => ({ provider: currentProvider, model: 'gemini-4-hydrogen-high' }) },
    }
    const agentScope = createScope(rootCtx, fakeAgent)
    fakeAgent.ctx = agentScope.ctx
    t.after(() => agentScope.dispose())

    const listeners = new Map<string, Array<(...args: any[]) => any>>()
    const facadeCtx = {
      logger: { debug() {}, info() {}, warn() {} },
      tools: rootTools,
      agents: { list: () => [fakeAgent] },
      on(event: string, listener: (...args: any[]) => any) {
        const list = listeners.get(event) ?? []
        list.push(listener)
        listeners.set(event, list)
        return () => {}
      },
    }

    const disposeImg = (() => {
      const cleanups: Array<() => void> = []
      applyImageGen({
        effect(fn: () => (() => void) | void) {
          const td = fn()
          if (typeof td === 'function') cleanups.push(td)
          return () => td?.()
        },
      } as any)
      return () => cleanups.forEach((c) => c())
    })()
    t.after(disposeImg)

    const disposeProxy = installAcpProxyToolRegistry(facadeCtx as any, new TurnBridgeManager())
    t.after(disposeProxy)

    // Under AGY: NativeToolRegistry('agy-acp') overrides PtcToolRegistry -> getAll() & ToolStep have ONLY acp_*, ZERO run_code!
    const agyExposedNames = rootTools.getAll(fakeAgent as any).map((x) => x.name)
    assert.equal(agyExposedNames.includes('run_code'), false)
    assert.equal(agyExposedNames.includes('read'), true)
    assert.equal(agyExposedNames.length, 12)

    // ToolStep.capture(rootTools, fakeAgent) produces ZERO run_code!
    const step = ToolStep.capture(rootTools, fakeAgent as any)
    const capturedDefs = step.declarations
    assert.equal(capturedDefs.some((d) => d.name === 'run_code'), false)
    assert.equal(capturedDefs.some((d) => d.name === 'bash'), true)

    // Meanwhile, McpToolCatalog snapshot BEFORE restrict() found real tools even under PTC!
    const catalog = new McpToolCatalog(facadeCtx as any, {
      soulMemoryEnabled: createVolatile(true),
      cordisDefaultEnabled: createVolatile(false),
      presentEnabled: createVolatile(false),
    } as any)
    assert.deepEqual(
      catalog.listDescriptorsForSession('ptc-agent-1').map((d) => d.name),
      ['generate_image'],
    )

    // Switch away to DSH pre-Turn-1: restores fallback NativeToolRegistry so getAll() never throws ToolRegistryUnavailableError!
    currentProvider = 'deepseek'
    for (const fn of listeners.get('session/event') ?? []) {
      fn(fakeAgent.session, { type: 'model/selection', data: { provider: 'deepseek', model: 'deepseek-chat' } })
    }
    assert.doesNotThrow(() => rootTools.getAll(fakeAgent as any))
  })

  it('installAntigravityPreStepFilter never suppresses runtimeContext and preserves time-context, AGENTS.md, and user post-prompt reminders', async () => {
    const rootListeners = new Map<string, Array<(...args: any[]) => any>>()
    const agentListeners: Array<{ listener: any; prepend: boolean }> = []
    let suppressCount = 0

    const agent = {
      id: 'prestep-agent-1',
      session: { id: 'prestep-agent-1' },
      model: { current: () => ({ provider: 'agy-acp', model: 'gemini-4' }) },
      ctx: {
        systemPrompt: {
          suppressRuntimeContext() {
            suppressCount += 1
            return () => {}
          },
        },
        on(event: string, listener: any, opts?: { prepend?: boolean }) {
          if (event === 'agent/pre-step') {
            if (opts?.prepend) agentListeners.unshift({ listener, prepend: true })
            else agentListeners.push({ listener, prepend: false })
          }
          return () => {}
        },
      },
    }

    const forwardWorkspaceInstructions = createVolatile(true)
    const rootCtx = {
      logger: { debug() {}, info() {}, warn() {} },
      agents: { list: () => [agent] },
      on(event: string, listener: (...args: any[]) => any) {
        const list = rootListeners.get(event) ?? []
        list.push(listener)
        rootListeners.set(event, list)
        return () => {}
      },
    }

    const dispose = installAntigravityPreStepFilter(rootCtx as any, { forwardWorkspaceInstructions } as any)
    // Never blanket-suppress DSH runtimeContext
    assert.equal(suppressCount, 0)

    const sampleMessages = [
      { role: 'user', content: [{ type: 'text', text: 'Real prompt' }], source: { kind: 'user' } },
      { role: 'user', content: [{ type: 'text', text: 'Skills list' }], source: { kind: 'skill-catalog' } },
      { role: 'user', content: [{ type: 'text', text: 'Skill invoke' }], source: { kind: 'skill-invocation' } },
      { role: 'user', content: [{ type: 'text', text: 'Current time' }], source: { kind: 'time-context' } },
      { role: 'user', content: [{ type: 'text', text: 'AGENTS.md' }], source: { kind: 'agent-instructions' } },
      { role: 'user', content: [{ type: 'text', text: 'Post-user reminder' }], source: { kind: 'custom-post-prompt' } },
    ]

    const runPreStep = async (provider: string) => {
      const fn = agentListeners[0]!.listener
      return fn(
        { modelSelection: { provider, model: 'm' } },
        async () => ({ kind: 'enter', messages: sampleMessages }),
      )
    }

    // Default forwardWorkspaceInstructions=true strips ONLY skill-catalog & skill-invocation
    const resDefault = await runPreStep('agy-acp')
    assert.deepEqual(
      resDefault.messages.map((m: any) => m.source.kind),
      ['user', 'time-context', 'agent-instructions', 'custom-post-prompt'],
    )

    // When forwardWorkspaceInstructions=false, agent-instructions is omitted while time & custom reminders stay
    forwardWorkspaceInstructions.set(false)
    const resNoWs = await runPreStep('agy-acp')
    assert.deepEqual(
      resNoWs.messages.map((m: any) => m.source.kind),
      ['user', 'time-context', 'custom-post-prompt'],
    )

    // DSH turns pass untouched
    const resDsh = await runPreStep('deepseek')
    assert.equal(resDsh.messages.length, 6)
    dispose()
  })

  it('buildAcpPromptForTurn preserves time-context, AGENTS.md, and co-located user reminders while stripping only polluting runtime-context paragraphs', () => {
    const messages: any[] = [
      { role: 'system', content: [{ type: 'text', text: 'DSH system' }] },
      { role: 'user', content: [{ type: 'text', text: 'Skills' }], source: { kind: 'skill-catalog' } },
      { role: 'user', content: [{ type: 'text', text: 'Current time: 2026-12-05' }], source: { kind: 'time-context' } },
      { role: 'user', content: [{ type: 'text', text: 'Image tools current default provider: chatgpt-sub' }], source: { kind: 'runtime-context' } },
      {
        role: 'user',
        content: [{ type: 'text', text: 'Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\nsandboxPolicy: read-only\n\nUser post-prompt reminder: stay concise.' }],
        source: { kind: 'runtime-context' },
      },
      { role: 'user', content: [{ type: 'text', text: 'Workspace AGENTS.md' }], source: { kind: 'agent-instructions' } },
      { role: 'user', content: [{ type: 'text', text: 'Hello AGY' }], source: { kind: 'user' } },
    ]

    const defaultPrompt = buildAcpPromptForTurn(messages, 0, false)
    const defaultText = defaultPrompt.blocks.map((b: any) => b.text).join('\n')
    assert.equal(defaultText.includes('Skills'), false)
    assert.equal(defaultText.includes('Current time: 2026-12-05'), true)
    assert.equal(defaultText.includes('chatgpt-sub'), false)
    assert.equal(defaultText.includes('sandboxPolicy'), false)
    assert.equal(defaultText.includes('User post-prompt reminder: stay concise.'), true)
    assert.equal(defaultText.includes('Workspace AGENTS.md'), true)
    assert.equal(defaultText.includes('Hello AGY'), true)

    const withoutWs = buildAcpPromptForTurn(messages, 0, false, { forwardWorkspaceInstructions: false })
    const withoutWsText = withoutWs.blocks.map((b: any) => b.text).join('\n')
    assert.equal(withoutWsText.includes('Workspace AGENTS.md'), false)
    assert.equal(withoutWsText.includes('Current time: 2026-12-05'), true)
    assert.equal(withoutWsText.includes('User post-prompt reminder: stay concise.'), true)
  })

  it('exposes ./image-gen tools only when enabled, transcodes image attachments via readImage, and gates chatgpt-sub guidance', async (t) => {
    assert.equal(imageGenName, 'agy-acp-image-gen')
    assert.equal(isImageGenPluginEnabled(), false)

    const bytes = Buffer.from('fake-png-bytes', 'utf8')
    const allTools = [
      ...IMAGE_GEN_TOOL_NAMES.map((n) => makeFakeTool(n)),
      makeFakeTool('present'),
      makeFakeTool('run_code'),
    ]
    allTools[0]!.execute = async () => [
      { type: 'text', text: 'Generated image' },
      { type: 'image', attachment: { attachmentId: 'att-img-1', mediaType: 'image/png' } },
    ] as any

    const hostCtx = {
      tools: { getAll: () => allTools },
      attachments: {
        async readImage(ref: { attachmentId: string }) {
          assert.equal(ref.attachmentId, 'att-img-1')
          return { ref: { mediaType: 'image/webp' }, data: bytes }
        },
      },
    }
    const catalog = new McpToolCatalog(hostCtx as any, {
      presentEnabled: createVolatile(true),
    } as any)

    // Before ./image-gen enabled: ZERO image-gen tools and null guidance
    assert.equal(catalog.listDescriptorsForSession('img-sess-1').length, 0)
    assert.equal(catalog.getImageGenGuidance('img-sess-1'), null)

    // Enable ./image-gen + ./present
    const cleanups: Array<() => void> = []
    const subCtx = {
      effect(fn: () => (() => void) | void) {
        const td = fn()
        if (typeof td === 'function') cleanups.push(td)
        return () => td?.()
      },
    }
    applyImageGen(subCtx as any)
    applyPresent(subCtx as any)
    t.after(() => cleanups.splice(0).reverse().forEach((c) => c()))

    assert.equal(isImageGenPluginEnabled(), true)
    const descriptors = catalog.listDescriptorsForSession('img-sess-1')
    assert.equal(descriptors.some((d) => d.name === 'run_code'), false)
    for (const toolName of IMAGE_GEN_TOOL_NAMES) {
      assert.equal(descriptors.some((d) => d.name === toolName), true)
    }

    const guidance = catalog.getImageGenGuidance('img-sess-1')
    assert.ok(guidance)
    assert.match(guidance, /chatgpt-sub.*FORBID.*image_size/)
    assert.match(guidance, /mcp_dsh_present/)

    // Transcode { type: 'image', attachment } -> MCP ImageContent base64
    const callRes = await catalog.callTool(
      'img-sess-1',
      undefined,
      'generate_image',
      { prompt: 'cat' },
      new AbortController().signal,
    )
    assert.equal(callRes.isError, undefined)
    assert.equal(callRes.content[0]?.type, 'text')
    assert.deepEqual(callRes.content[1], {
      type: 'image',
      data: bytes.toString('base64'),
      mimeType: 'image/webp',
    })
  })

  it('maintains verbatim symmetry between prompt-parts append and trajectory-prompt sections', () => {
    const input = {
      soul: 'Soul prompt',
      memory: 'Memory entries',
      mcpDescriptors: [{ name: 'generate_image', description: 'Gen image' }],
      imageGenDefaultHint: 'For `chatgpt-sub`, strictly FORBID passing `image_size`.',
    }
    const parts = buildForwardedSystemPromptParts(input)
    const appendStr = formatForwardedSystemPromptAppend(parts)
    const trajSections = filterAntigravityTrajectorySections(
      [
        { name: 'deployment:soul', order: 0, text: input.soul },
        { name: 'deployment:memory', order: 10, text: input.memory },
      ],
      input.mcpDescriptors,
      true,
      input.imageGenDefaultHint,
    )

    assert.equal(parts.length, 4)
    assert.deepEqual(trajSections.map((s) => s.name), parts.map((p) => p.id))
    assert.deepEqual(trajSections.map((s) => s.text), parts.map((p) => p.content))
    assert.equal(appendStr, trajSections.map((s) => s.text).join('\n\n'))
    assert.equal(formatForwardedSystemPromptAppend([]), undefined)
  })

  it('Module 5: FamilyDefaultTracker hydrates initial selections, preserves reasoningEffort, and persists only on changes', () => {
    const persisted: Array<{ family: string; selection: any }> = []
    const tracker = new FamilyDefaultTracker({
      initialDsh: { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' },
      initialAgy: { provider: 'agy-acp', model: 'gemini-4-hydrogen-high', reasoningEffort: 'medium' },
      persistSelection: (family, selection) => persisted.push({ family, selection }),
    })

    assert.deepEqual(tracker.getDshDefault(), {
      provider: 'deepseek',
      model: 'deepseek-reasoner',
      reasoningEffort: 'high',
    })
    assert.deepEqual(tracker.getAgyDefault(), {
      provider: 'agy-acp',
      model: 'gemini-4-hydrogen-high',
      reasoningEffort: 'medium',
    })
    assert.equal(persisted.length, 0)

    // Recording identical selection does NOT trigger persistSelection
    tracker.record({ provider: 'agy-acp', model: 'gemini-4-hydrogen-high', reasoningEffort: 'medium' })
    assert.equal(persisted.length, 0)

    // Changing reasoningEffort triggers persistSelection with preserved effort
    tracker.record({ provider: 'agy-acp', model: 'gemini-4-hydrogen-high', reasoningEffort: 'high' })
    assert.equal(persisted.length, 1)
    assert.deepEqual(persisted[0], {
      family: 'agy',
      selection: { provider: 'agy-acp', model: 'gemini-4-hydrogen-high', reasoningEffort: 'high' },
    })

    tracker.record({ provider: 'deepseek', model: 'deepseek-chat' })
    assert.equal(persisted.length, 2)
    assert.deepEqual(persisted[1], {
      family: 'dsh',
      selection: { provider: 'deepseek', model: 'deepseek-chat' },
    })
  })
})
