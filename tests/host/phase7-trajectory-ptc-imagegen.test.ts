/** Image-gen/present submodule bridging, prompt truthfulness, and family defaults (v3 surfaces). */
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { buildAcpPromptForTurn } from '../../lib/host/adapter/compaction-guard.js'
import {
  buildForwardedSystemPromptParts,
  formatForwardedSystemPromptAppend,
} from '../../lib/host/adapter/prompt-parts.js'
import { filterAntigravityTrajectorySections } from '../../lib/host/adapter/trajectory-prompt.js'
import { FamilyDefaultTracker } from '../../lib/host/gate/family-defaults.js'
import { apply as applyImageGen, name as imageGenName } from '../../lib/host/image-gen.js'
import { apply as applyPresent } from '../../lib/host/present.js'
import {
  clearSubmoduleSessionState,
  isImageGenPluginEnabled,
} from '../../lib/host/submodules/registry.js'
import { McpToolCatalog } from '../../lib/host/tools/mcp-catalog.js'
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

describe('Prompt truthfulness, ./image-gen and ./present submodules, and family defaults', () => {
  afterEach(() => {
    clearSubmoduleSessionState('img-sess-1')
  })
  it('buildAcpPromptForTurn preserves time-context, AGENTS.md, and co-located user reminders while stripping only polluting runtime-context paragraphs', () => {
    const messages: any[] = [
      { role: 'system', content: [{ type: 'text', text: 'DSH system' }] },
      { role: 'user', content: [{ type: 'text', text: 'Skills' }], source: { kind: 'skill-catalog' } },
      { role: 'user', content: [{ type: 'text', text: 'Current time: 2026-12-05' }], source: { kind: 'time-context' } },
      { role: 'user', content: [{ type: 'text', text: 'Image tools current default provider: chatgpt-sub' }], source: { kind: 'runtime-context' } },
      {
        role: 'user',
        content: [{
          type: 'text',
          text: [
            'Current runtime context. This snapshot supersedes earlier runtime-context snapshots.',
            'sandbox:policy\nCurrent DSH file policy: read-only',
            'approval:policy\nApproval prompts are enabled in this session',
            'User post-prompt reminder: stay concise.',
          ].join('\n\n'),
        }],
        source: { kind: 'runtime-context' },
      },
      { role: 'user', content: [{ type: 'text', text: 'Workspace AGENTS.md' }], source: { kind: 'agent-instructions' } },
      { role: 'user', content: [{ type: 'text', text: 'Hello AGY' }], source: { kind: 'user' } },
    ]

    const defaultPrompt = buildAcpPromptForTurn(messages, 0, false)
    const defaultText = defaultPrompt.blocks.map((b: any) => b.text).join('\n')
    assert.equal(defaultText.includes('Skills'), false)
    assert.equal(defaultText.includes('Current time: 2026-12-05'), true)
    // The real DSH policy paragraphs state host enforcement the AGY turn never had.
    assert.equal(defaultText.includes('chatgpt-sub'), false)
    assert.equal(defaultText.includes('sandbox:policy'), false)
    assert.equal(defaultText.includes('Current DSH file policy'), false)
    assert.equal(defaultText.includes('approval:policy'), false)
    assert.equal(defaultText.includes('Approval prompts are enabled'), false)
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
    const agentTools = {
      getAll: () => allTools,
      get: (name: string) => allTools.find((tool) => tool.name === name),
      execute: async () => ({
        results: [{
          result: {
            isError: false,
            content: [
              { type: 'text', text: 'Generated image' },
              { type: 'image', attachment: { attachmentId: 'att-img-1', mediaType: 'image/png' } },
            ],
          },
        }],
      }),
    }
    const agent: any = { id: 'img-agent-1', ctx: { tools: agentTools } }

    const hostCtx = {
      tools: agentTools,
      attachments: {
        async readImage(ref: { attachmentId: string }) {
          assert.equal(ref.attachmentId, 'att-img-1')
          return { ref: { mediaType: 'image/webp' }, data: bytes }
        },
      },
    }
    const catalog = new McpToolCatalog(hostCtx as any, { presentEnabled: createVolatile(true) } as any)

    // Before ./image-gen enabled: the Agent scope is asked, and nothing image-gen is bridged.
    assert.deepEqual(catalog.describeForAgent(agent, 'img-sess-1'), [])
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
    const descriptors = catalog.describeForAgent(agent, 'img-sess-1')
    assert.equal(descriptors.some((d) => d.name === 'run_code'), false)
    for (const toolName of IMAGE_GEN_TOOL_NAMES) {
      assert.equal(descriptors.some((d) => d.name === toolName), true)
    }
    assert.equal(descriptors.some((d) => d.name === 'present'), true)

    const guidance = catalog.getImageGenGuidance('img-sess-1')
    assert.ok(guidance)
    assert.match(guidance, /chatgpt-sub.*FORBID.*image_size/)
    assert.match(guidance, /mcp_dsh_present/)

    // Transcode { type: 'image', attachment } -> MCP ImageContent base64
    const callRes = await catalog.callTool(
      'img-sess-1',
      agent,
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

  it('FamilyDefaultTracker hydrates initial selections, preserves reasoningEffort, and persists only on changes', () => {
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

    // Recording an identical selection does NOT persist.
    tracker.record({ provider: 'agy-acp', model: 'gemini-4-hydrogen-high', reasoningEffort: 'medium' })
    assert.equal(persisted.length, 0)

    // A changed reasoningEffort persists with the effort preserved.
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
