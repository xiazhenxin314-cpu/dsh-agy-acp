import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import {
  encodeBridgedModelId,
  isBridgedModelId,
  parseBridgedModelId,
} from '../../lib/shared/constants.js'
import {
  buildAdvertisedBridgedModels,
  listDshCatalogModels,
} from '../../lib/host/provider-catalog.js'
import {
  createProviderWriter,
  parseEnabledModelsInput,
} from '../../lib/host/provider-config.js'
import {
  PLACEHOLDER_THOUGHT_SIGNATURE,
  createGeminiStreamState,
  dshChunkToGeminiPayloads,
  geminiRequestToDshOptions,
  mapThinkingConfigToEffort,
  normalizeGeminiToolSchema,
} from '../../lib/host/provider/gemini-translator.js'
import { GeminiLoopbackServer } from '../../lib/host/provider/loopback-server.js'

describe('dsh-agy-acp/provider bridge', () => {
  it('encodes and parses bridged model ids strictly', () => {
    const id = encodeBridgedModelId('subq', 'subq-savant-latest')
    assert.equal(id, 'dsh-bridge:subq/subq-savant-latest')
    assert.equal(isBridgedModelId(id), true)
    assert.deepEqual(parseBridgedModelId(id), { provider: 'subq', model: 'subq-savant-latest' })
    assert.equal(parseBridgedModelId('gemini-4-neon'), null)
    assert.equal(parseBridgedModelId('dsh-bridge:/missing-provider'), null)
    assert.equal(parseBridgedModelId('dsh-bridge:subq/'), null)
  })

  it('normalizes Gemini tool schemas and extracts cross-role functionResponse turns', async () => {
    const schema = normalizeGeminiToolSchema({
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'OBJECT',
      properties: {
        path: { type: 'STRING', minLength: '1' },
        meta: { type: 'OBJECT' },
      },
    })
    assert.equal('$schema' in schema, false)
    assert.equal(schema.type, 'object')
    assert.equal((schema.properties as Record<string, Record<string, unknown>>).path!.type, 'string')
    assert.equal((schema.properties as Record<string, Record<string, unknown>>).path!.minLength, 1)
    assert.deepEqual((schema.properties as Record<string, Record<string, unknown>>).meta!.properties, {})

    const opts = await geminiRequestToDshOptions(
      {
        systemInstruction: { parts: [{ text: 'System prompt' }] },
        contents: [
          { role: 'user', parts: [{ text: 'Read file' }] },
          { role: 'model', parts: [{ functionCall: { name: 'read_file', args: { Path: '/a.txt' } } }] },
          // Antigravity places functionResponse inside role:"model"
          { role: 'model', parts: [{ functionResponse: { name: 'read_file', response: { output: 'ALPHA-7749' } } }] },
        ],
        tools: [{ functionDeclarations: [{ name: 'read_file', description: 'Read', parameters: { type: 'OBJECT' } }] }],
        generationConfig: { thinkingConfig: { includeThoughts: true, thinkingBudget: -1 } },
      },
      { provider: 'subq', model: 'subq-savant-latest', supportsImages: true, supportedEfforts: ['low', 'high', 'max'] },
    )

    assert.equal(opts.system, 'System prompt')
    assert.equal(opts.reasoningEffort, 'high')
    assert.equal(opts.tools?.length, 1)
    assert.equal(opts.messages.length, 3)
    const assistantMsg = opts.messages[1] as unknown as { role: string; content: Array<{ type: string; id: string }> }
    const toolMsg = opts.messages[2] as unknown as { role: string; toolCallId: string; content: Array<{ text: string }> }
    assert.equal(assistantMsg.role, 'assistant')
    assert.equal(toolMsg.role, 'tool')
    assert.equal(toolMsg.toolCallId, assistantMsg.content[0]!.id)
    assert.equal(toolMsg.content[0]!.text, 'ALPHA-7749')
  })

  it('omits inline images gracefully for text-only DSH models and maps thinkingConfig edges', async () => {
    const opts = await geminiRequestToDshOptions(
      {
        contents: [{
          role: 'user',
          parts: [
            { inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } },
            { text: 'What color?' },
          ],
        }],
      },
      { provider: 'deepseek', model: 'deepseek-chat', supportsImages: false },
    )
    const userMsg = opts.messages[0] as unknown as { content: Array<{ type: string; text?: string }> }
    assert.equal(userMsg.content[0]!.type, 'text')
    assert.match(userMsg.content[0]!.text!, /does not support image input/)

    assert.equal(mapThinkingConfigToEffort({ thinkingBudget: 0 }, { supportedEfforts: ['low', 'high'] }), undefined)
    assert.equal(mapThinkingConfigToEffort({ thinkingBudget: 1024 }, { supportedEfforts: ['low', 'high'] }), 'low')
    assert.equal(mapThinkingConfigToEffort({ thinkingLevel: 'xhigh' }, { supportedEfforts: ['low', 'high'] }), 'high')
  })

  it('emits canonical base64 thoughtSignature on tool calls and usageMetadata on finish', () => {
    const state = createGeminiStreamState()
    const tcPayloads = dshChunkToGeminiPayloads(
      {
        type: 'block-end',
        index: 0,
        block: { type: 'tool-call', id: 'call_1' as never, name: 'read_file', arguments: 'not-valid-json' },
      },
      state,
    )
    assert.equal(tcPayloads.length, 1)
    const part = ((tcPayloads[0]!.candidates as Array<{ content: { parts: Array<Record<string, unknown>> } }>)[0]!.content.parts[0]!)
    assert.equal(part.thoughtSignature, PLACEHOLDER_THOUGHT_SIGNATURE)
    assert.deepEqual((part.functionCall as { args: unknown }).args, {})

    dshChunkToGeminiPayloads({ type: 'usage', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }, state)
    const finishPayloads = dshChunkToGeminiPayloads({ type: 'finish', reason: { kind: 'stop' } }, state)
    assert.equal((finishPayloads[0]!.usageMetadata as { totalTokenCount: number }).totalTokenCount, 15)
  })

  it('serves real loopback SSE, short-circuits flash-lite titles, and defers 200 on empty stream', async () => {
    let streamMode: 'ok' | 'empty' = 'ok'
    let llmCalls = 0
    const fakeCtx = {
      llm: {
        stream: async function* (_opts: GenerateOptions): AsyncIterable<StreamChunk> {
          llmCalls += 1
          if (streamMode === 'empty') return
          yield { type: 'reasoning-delta', index: 0, text: 'thinking...' }
          yield { type: 'text-delta', index: 1, text: '391' }
          yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 4, totalTokens: 24 } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      },
    } as unknown as Context

    const server = new GeminiLoopbackServer(fakeCtx)
    try {
      const route = await server.registerRoute({
        provider: 'subq',
        model: 'subq-savant-latest',
        supportsImages: true,
      })

      // 1. Auth rejection on wrong key
      const unauth = await fetch(`${route.baseUrl}/v1beta/models`, { headers: { 'x-goog-api-key': 'wrong' } })
      assert.equal(unauth.status, 403)

      // 2. Local countTokens
      const countRes = await fetch(`${route.baseUrl}/v1beta/models/gemini-3.1-pro:countTokens`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': route.routeToken },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'hello world' }] }] }),
      })
      assert.equal(countRes.status, 200)
      const countJson = (await countRes.json()) as { totalTokens: number }
      assert.ok(countJson.totalTokens >= 1)

      // 3. Background flash-lite title short-circuit does not call ctx.llm.stream
      const titleRes = await fetch(`${route.baseUrl}/v1beta/models/gemini-3.1-flash-lite-preview:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': route.routeToken },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: 'You are a conversation title generator.' }] },
          contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
        }),
      })
      assert.equal(titleRes.status, 200)
      assert.equal(llmCalls, 0)

      // 4. Live SSE streaming
      const sseRes = await fetch(`${route.baseUrl}/v1beta/models/gemini-3.1-pro-preview:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': route.routeToken },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: '17*23' }] }] }),
      })
      assert.equal(sseRes.status, 200)
      const sseText = await sseRes.text()
      assert.match(sseText, /"thought":true/)
      assert.match(sseText, /"text":"391"/)
      assert.equal(llmCalls, 1)

      // 5. Deferred 200 commit: empty upstream returns 502 Gemini error envelope
      streamMode = 'empty'
      const emptyRes = await fetch(`${route.baseUrl}/v1beta/models/gemini-3.1-pro-preview:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': route.routeToken },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'empty' }] }] }),
      })
      assert.equal(emptyRes.status, 502)
      const emptyJson = (await emptyRes.json()) as { error: { code: number; status: string } }
      assert.equal(emptyJson.error.status, 'UNAVAILABLE')
    } finally {
      await server.dispose()
    }
  })

  it('enumerates only existing DSH ctx.llm models and projects allowlist entries', async () => {
    const fakeCtx = {
      llm: {
        listProviders: () => [
          { id: 'subq', name: 'SubQ.AI' },
          { id: 'agy-acp', name: 'Antigravity' },
        ],
        listModels: async (provider: string) => provider === 'subq'
          ? [{ provider: 'subq', id: 'subq-savant-latest', name: 'SubQ Savant Latest', inputModalities: ['text', 'image'] }]
          : [],
        resolveModelInfo: async () => ({
          provider: 'subq',
          id: 'subq-savant-latest',
          name: 'SubQ Savant Latest',
          inputModalities: ['text', 'image'],
          context: { maxInputTokens: 4_000_000 },
          reasoning: {
            efforts: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }],
            defaultEffort: 'low',
          },
        }),
      },
    } as unknown as Context

    const catalog = await listDshCatalogModels(fakeCtx)
    assert.equal(catalog.length, 1)
    assert.equal(catalog[0]!.provider, 'subq')
    assert.equal(catalog[0]!.supportsImages, true)
    assert.equal(catalog[0]!.efforts.length, 2)

    const advertised = buildAdvertisedBridgedModels(catalog, [{ provider: 'subq', model: 'subq-savant-latest' }])
    assert.equal(advertised.length, 1)
    assert.equal(advertised[0]!.id, 'dsh-bridge:subq/subq-savant-latest')
    assert.equal(advertised[0]!.source, 'dsh')

    assert.equal(parseEnabledModelsInput('invalid'), null)
    let stored: Array<{ provider: string; model: string }> = []
    const writer = createProviderWriter({
      config: {
        enabledModels: {
          get: () => stored,
          set: (next) => { stored = next },
        } as never,
      },
      getEntry: () => undefined,
      getEditor: () => undefined,
    })
    const res = await writer.write({
      enabledModels: [
        { provider: 'subq', model: 'subq-savant-latest' },
        { provider: 'subq', model: 'subq-savant-latest' },
      ],
    })
    assert.equal(res.status, 200)
    assert.equal(res.enabledModels?.length, 1)
  })
})
