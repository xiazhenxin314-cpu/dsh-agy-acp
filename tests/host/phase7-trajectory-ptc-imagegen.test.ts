/** Image-gen/present bridging via ./bridge, prompt truthfulness, and family defaults (v3 surfaces). */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildAcpPromptForTurn } from '../../lib/host/adapter/compaction-guard.js'
import { assembleAcpSystemPrompt } from '../../lib/host/adapter/trajectory-prompt.js'
import { apply as applyBridge, name as bridgeName } from '../../lib/host/bridge.js'
import { getActiveBridgeRuntime } from '../../lib/host/bridge-host.js'
import { FamilyDefaultTracker } from '../../lib/host/gate/family-defaults.js'
import { isBridgePluginEnabled } from '../../lib/host/submodules/registry.js'

import { IMAGE_GEN_TOOL_NAMES as IMAGE_GEN_TOOLS } from '../../lib/host/bridge/adapters/image-gen.js'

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

describe('Prompt truthfulness, ./bridge image-gen/present adapters, and family defaults', () => {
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

  it('exposes image-gen and present via ./bridge, transcodes image attachments via readImage, and maintains append/section symmetry', async (t) => {
    assert.equal(bridgeName, 'agy-acp-bridge')
    assert.equal(isBridgePluginEnabled(), false)

    const bytes = Buffer.from('fake-png-bytes', 'utf8')
    const allTools = [
      ...IMAGE_GEN_TOOLS.map((n) => makeFakeTool(n)),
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
    const agent: any = { id: 'img-agent-1', session: { id: 'img-sess-1', header: { cwd: '/tmp' } }, ctx: { tools: agentTools } }

    const cleanups: Array<() => void> = []
    const hostCtx: any = {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      effect(fn: () => (() => void) | void) {
        const td = fn()
        if (typeof td === 'function') cleanups.push(td)
        return () => td?.()
      },
      on: () => () => {},
      tools: agentTools,
      attachments: {
        async readImage(ref: { attachmentId: string }) {
          assert.equal(ref.attachmentId, 'att-img-1')
          return { ref: { mediaType: 'image/webp' }, data: bytes }
        },
      },
      systemPrompt: {
        assemble: async () => ({
          sections: [
            { name: 'deployment:soul', order: 0, text: 'Soul prompt' },
            { name: 'deployment:memory', order: 10, text: 'Memory entries' },
          ],
          contexts: [
            { name: 'dsh-image-gen:default-provider', order: 20, text: 'Image tools current default provider: chatgpt-sub' },
          ],
          variables: {},
          tools: [],
          systemUpdates: () => [],
        }),
      },
    }

    assert.equal(getActiveBridgeRuntime(), null)
    applyBridge(hostCtx)
    t.after(() => cleanups.splice(0).reverse().forEach((c) => c()))

    assert.equal(isBridgePluginEnabled(), true)
    const bridge = getActiveBridgeRuntime()
    assert.ok(bridge)

    const descriptors = bridge.describeTools(agent, 'img-sess-1')
    assert.equal(descriptors.some((d) => d.name === 'run_code'), false)
    for (const toolName of IMAGE_GEN_TOOLS) {
      assert.equal(descriptors.some((d) => d.name === toolName), true)
    }
    assert.equal(descriptors.some((d) => d.name === 'present'), true)

    // System prompt assembly produces verbatim symmetry between sections and append
    const assembled = await assembleAcpSystemPrompt(hostCtx, agent)
    assert.equal(assembled.append, assembled.sections.map((s) => s.text).join('\n\n'))
    assert.match(assembled.append ?? '', /chatgpt-sub.*FORBID.*image_size/)
    assert.match(assembled.append ?? '', /mcp_dsh_present/)
    assert.ok(assembled.forwardedContexts.includes('dsh-image-gen:default-provider'))

    // Transcode { type: 'image', attachment } -> MCP ImageContent base64
    const callRes = await bridge.callTool(
      'img-sess-1',
      agent,
      'generate_image',
      { prompt: 'cat' },
      new AbortController().signal,
    )
    assert.equal(callRes.isError, false)
    assert.equal(callRes.content[0]?.type, 'text')
    assert.deepEqual(callRes.content[1], {
      type: 'image',
      data: bytes.toString('base64'),
      mimeType: 'image/webp',
    })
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

    tracker.record({ provider: 'agy-acp', model: 'gemini-4-hydrogen-high', reasoningEffort: 'medium' })
    assert.equal(persisted.length, 0)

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
