import assert from 'node:assert/strict'
import { request as httpRequest } from 'node:http'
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
import { registerAgyBinResolver, resolveAgyBin } from '../../lib/host/provider-state.js'
import { BridgedAcpPool } from '../../lib/host/provider/bridged-pool.js'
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

  it('normalizes Gemini tool schemas and builds native DSH AssistantMessage and ToolResultMessage', async () => {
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
          { role: 'model', parts: [{ functionCall: { id: 'call_read_1', name: 'read_file', args: { Path: '/a.txt' } } }] },
          // Antigravity places functionResponse inside role:"model"
          { role: 'model', parts: [{ functionResponse: { id: 'call_read_1', name: 'read_file', response: { output: 'ALPHA-7749' } } }] },
        ],
        tools: [{ functionDeclarations: [{ name: 'read_file', description: 'Read', parameters: { type: 'OBJECT' } }] }],
        generationConfig: { thinkingConfig: { includeThoughts: true, thinkingBudget: -1 } },
      },
      { provider: 'deepseek-official', model: 'DeepSeek-V4.1-Flash', supportsImages: false, supportedEfforts: ['low', 'high'] },
      undefined,
      (callId) => callId === 'call_read_1'
        ? { reasoningBlocks: [{ type: 'reasoning', text: 'Need to inspect /a.txt' }], replayState: { v: 1 } }
        : undefined,
    )

    assert.equal(opts.system, 'System prompt')
    assert.equal(opts.reasoningEffort, 'high')
    assert.equal(opts.tools?.length, 1)
    assert.equal(opts.messages.length, 3)

    const assistantMsg = opts.messages[1] as unknown as {
      id: string
      role: string
      source: { kind: string; provider: string; model: string; replayState?: unknown }
      content: Array<{ type: string; id?: string; text?: string }>
    }
    const toolMsg = opts.messages[2] as unknown as {
      id: string
      role: string
      source: { kind: string; callId: string }
      toolCallId: string
      isError: boolean
      content: Array<{ text: string }>
    }
    assert.ok(assistantMsg.id)
    assert.equal(assistantMsg.role, 'assistant')
    assert.equal(assistantMsg.source.kind, 'model')
    assert.equal(assistantMsg.source.provider, 'deepseek-official')
    assert.equal(assistantMsg.source.model, 'DeepSeek-V4.1-Flash')
    assert.deepEqual(assistantMsg.source.replayState, { v: 1 })
    assert.equal(assistantMsg.content[0]!.type, 'reasoning')
    assert.equal(assistantMsg.content[0]!.text, 'Need to inspect /a.txt')
    assert.equal(assistantMsg.content[1]!.type, 'tool-call')
    assert.equal(assistantMsg.content[1]!.id, 'call_read_1')

    assert.ok(toolMsg.id)
    assert.equal(toolMsg.role, 'tool')
    assert.equal(toolMsg.source.kind, 'tool')
    assert.equal(toolMsg.source.callId, 'call_read_1')
    assert.equal(toolMsg.toolCallId, 'call_read_1')
    assert.equal(toolMsg.isError, false)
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

    dshChunkToGeminiPayloads({ type: 'usage', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, reasoningTokens: 3 } }, state)
    const finishPayloads = dshChunkToGeminiPayloads({ type: 'finish', reason: { kind: 'stop' } }, state)
    assert.equal((finishPayloads[0]!.usageMetadata as { totalTokenCount: number; thoughtsTokenCount: number }).totalTokenCount, 15)
    assert.equal((finishPayloads[0]!.usageMetadata as { thoughtsTokenCount: number }).thoughtsTokenCount, 3)

    // Terminal error finish must not synthesize a STOP chunk.
    const errPayloads = dshChunkToGeminiPayloads(
      { type: 'finish', reason: { kind: 'error', failure: { message: 'bad request' } as never } },
      state,
    )
    assert.equal(errPayloads.length, 0)
  })

  it('replays cached reasoning+replayState across tool turns and surfaces terminal LlmRuntime errors as 400', async () => {
    let streamMode: 'tool-turn-1' | 'tool-turn-2' | 'empty' | 'error' = 'tool-turn-1'
    let capturedTurn2Options: GenerateOptions | undefined
    let llmCalls = 0
    const fakeCtx = {
      llm: {
        stream: async function* (opts: GenerateOptions): AsyncIterable<StreamChunk> {
          llmCalls += 1
          if (streamMode === 'empty') return
          if (streamMode === 'error') {
            yield { type: 'finish', reason: { kind: 'error', failure: { message: 'Missing reasoning_content', retryable: false } as never } }
            return
          }
          if (streamMode === 'tool-turn-1') {
            yield { type: 'reasoning-delta', index: 0, text: 'Plan to run echo' }
            yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'Plan to run echo' } }
            yield {
              type: 'block-end',
              index: 1,
              block: { type: 'tool-call', id: 'call_echo_1' as never, name: 'run_command', arguments: '{"CommandLine":"echo ok"}' },
            }
            yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 4, totalTokens: 24 } }
            yield { type: 'finish', reason: { kind: 'tool-calls' }, replayState: { token: 'r1' } as never }
            return
          }
          capturedTurn2Options = opts
          yield { type: 'text-delta', index: 0, text: '391' }
          yield { type: 'usage', usage: { inputTokens: 30, outputTokens: 2, totalTokens: 32 } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      },
    } as unknown as Context

    const server = new GeminiLoopbackServer(fakeCtx)
    try {
      const route = await server.registerRoute({
        provider: 'deepseek-official',
        model: 'DeepSeek-V4.1-Flash',
        supportsImages: false,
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

      // 4. Turn 1 tool call caches reasoning + replayState
      const turn1Res = await fetch(`${route.baseUrl}/v1beta/models/gemini-3.1-pro-preview:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': route.routeToken },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'run echo' }] }] }),
      })
      assert.equal(turn1Res.status, 200)
      const turn1Sse = await turn1Res.text()
      assert.match(turn1Sse, /"thought":true/)
      assert.match(turn1Sse, /"call_echo_1"/)

      // 5. Turn 2 (agy strips thought part from contents[1]): loopback restores cached reasoning + replayState
      streamMode = 'tool-turn-2'
      const turn2Res = await fetch(`${route.baseUrl}/v1beta/models/gemini-3.1-pro-preview:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': route.routeToken },
        body: JSON.stringify({
          contents: [
            { role: 'user', parts: [{ text: 'run echo' }] },
            { role: 'model', parts: [{ functionCall: { id: 'call_echo_1', name: 'run_command', args: { CommandLine: 'echo ok' } } }] },
            { role: 'model', parts: [{ functionResponse: { id: 'call_echo_1', name: 'run_command', response: { output: 'ok' } } }] },
          ],
        }),
      })
      assert.equal(turn2Res.status, 200)
      assert.match(await turn2Res.text(), /"text":"391"/)
      const turn2Assistant = capturedTurn2Options?.messages[1] as unknown as {
        source: { replayState?: unknown }
        content: Array<{ type: string; text?: string }>
      }
      assert.equal(turn2Assistant.content[0]!.type, 'reasoning')
      assert.equal(turn2Assistant.content[0]!.text, 'Plan to run echo')
      assert.deepEqual(turn2Assistant.source.replayState, { token: 'r1' })

      // 6. Terminal LlmRuntime error finish surfaces fast as 400 INVALID_ARGUMENT (never 502 retry loop)
      streamMode = 'error'
      const errRes = await fetch(`${route.baseUrl}/v1beta/models/gemini-3.1-pro-preview:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': route.routeToken },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'err' }] }] }),
      })
      assert.equal(errRes.status, 400)
      const errJson = (await errRes.json()) as { error: { code: number; status: string; message: string } }
      assert.equal(errJson.error.status, 'INVALID_ARGUMENT')
      assert.match(errJson.error.message, /Missing reasoning_content/)

      // 7. Empty upstream returns 502 Gemini error envelope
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

  it('hardens loopback malformed URLs, mid-stream SSE errors, serialized writer, bin resolver, and pool abort isolation', async () => {
    // 1. agyBin resolver registers and restores cleanly
    const prevEnvBin = process.env.AGY_BIN
    delete process.env.AGY_BIN
    assert.equal(resolveAgyBin(), 'agy')
    const disposeBin = registerAgyBinResolver(() => '/custom/bin/agy')
    assert.equal(resolveAgyBin(), '/custom/bin/agy')
    disposeBin()
    assert.equal(resolveAgyBin(), 'agy')
    if (prevEnvBin !== undefined) process.env.AGY_BIN = prevEnvBin

    // 2. createProviderWriter serializes concurrent writes in invocation order
    let stored: Array<{ provider: string; model: string }> = []
    let releaseFirstEdit: (() => void) | undefined
    let editCalls = 0
    const writer = createProviderWriter({
      config: {
        enabledModels: {
          get: () => stored,
          set: (next) => { stored = next },
        } as never,
      },
      getEntry: () => ({ id: 'agy-acp-provider' }),
      getEditor: () => ({
        edit: async (_entry, fn) => {
          editCalls += 1
          if (editCalls === 1) {
            await new Promise<void>((resolve) => { releaseFirstEdit = resolve })
          }
          const updated = fn({ enabledModels: stored })
          stored = updated.enabledModels as Array<{ provider: string; model: string }>
        },
      }),
    })
    const firstWrite = writer.write({ enabledModels: [{ provider: 'p1', model: 'm1' }] })
    const secondWrite = writer.write({ enabledModels: [{ provider: 'p2', model: 'm2' }] })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(editCalls, 1)
    releaseFirstEdit?.()
    await Promise.all([firstWrite, secondWrite])
    assert.deepEqual(writer.snapshot(), [{ provider: 'p2', model: 'm2' }])

    // 3. Loopback handles malformed URL (400), mid-stream SSE error chunk, and fast keep-alive close
    const sseErrCtx = {
      llm: {
        stream: async function* (): AsyncIterable<StreamChunk> {
          yield { type: 'text-delta', index: 0, text: 'partial' }
          yield { type: 'finish', reason: { kind: 'error', failure: { message: 'mid-stream boom', retryable: false } as never } }
        },
      },
    } as unknown as Context
    const server = new GeminiLoopbackServer(sseErrCtx)
    try {
      const route = await server.registerRoute({
        provider: 'deepseek-official',
        model: 'DeepSeek-V4.1-Flash',
        supportsImages: false,
      })
      const port = Number(new URL(route.baseUrl).port)
      const malformedStatus = await new Promise<number>((resolve, reject) => {
        const req = httpRequest({ host: '127.0.0.1', port, path: 'http://[::1', method: 'GET' }, (res) => {
          res.resume()
          res.on('end', () => resolve(res.statusCode ?? 0))
        })
        req.on('error', reject)
        req.end()
      })
      assert.equal(malformedStatus, 400)

      const sseRes = await fetch(`${route.baseUrl}/v1beta/models/gemini-3.1-pro-preview:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': route.routeToken },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'go' }] }] }),
      })
      assert.equal(sseRes.status, 200)
      const sseText = await sseRes.text()
      assert.match(sseText, /"text":"partial"/)
      assert.match(sseText, /"message":"mid-stream boom"/)
    } finally {
      await server.dispose()
    }

    // 4. BridgedAcpPool rejects pre-aborted signals before resolving target or spawning
    const pool = new BridgedAcpPool(
      {} as Context,
      new GeminiLoopbackServer({} as Context),
      () => 'agy',
      async () => {
        throw new Error('resolveTarget should not run on pre-aborted signal')
      },
    )
    const ac = new AbortController()
    ac.abort(new Error('caller cancelled'))
    await assert.rejects(
      () => pool.ensureLink({ provider: 'p', model: 'm' }, undefined, ac.signal),
      /caller cancelled/,
    )
    await pool.dispose()
  })
})
