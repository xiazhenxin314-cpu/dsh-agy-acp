/**
 * Local loopback Gemini REST HTTP server (`127.0.0.1:0`) for `./provider`.
 * Each active bridged `(provider, model)` route receives an unguessable
 * `/r/<routeToken>` prefix and matching `x-goog-api-key` token, eliminating
 * cross-session bleed and delegating inference directly to DSH `ctx.llm.stream`.
 *
 * @module host/provider/loopback-server
 */
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock, GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { getOptionalService } from '../service-lookup.js'
import {
  createGeminiStreamState,
  dshChunkToGeminiPayloads,
  estimateCountTokens,
  geminiRequestToDshOptions,
  isBackgroundTitleRequest,
  toGeminiErrorEnvelope,
  type CachedAssistantReplay,
  type GeminiGenerateRequest,
  type InlineImageResolver,
  type TranslationTarget,
} from './gemini-translator.js'

const MAX_BODY_BYTES = 32 * 1024 * 1024
const MAX_REPLAY_ENTRIES_PER_ROUTE = 64

interface LlmStreamService {
  stream(options: GenerateOptions): AsyncIterable<StreamChunk>
}

interface AttachmentSaveService {
  saveImages?(inputs: readonly { bytes: Uint8Array; mediaType: string }[]): Promise<readonly ImageAttachmentRef[]>
}

export interface BridgedRouteHandle {
  readonly routeToken: string
  readonly baseUrl: string
  updateTarget(target: TranslationTarget): void
  release(): void
}

interface RouteState {
  target: TranslationTarget
  readonly replayByToolCallId: Map<string, CachedAssistantReplay>
}

function readBoundedBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Request body exceeds 32 MiB limit'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sendJsonError(res: ServerResponse, status: number, message: string): void {
  if (res.headersSent) {
    if (!res.writableEnded) res.end()
    return
  }
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(toGeminiErrorEnvelope(status, message)))
}

function extractFailureStatus(failure: unknown): { readonly status: number; readonly message: string } {
  const rec = failure && typeof failure === 'object' ? (failure as Record<string, unknown>) : {}
  const rawStatus = typeof rec.status === 'number'
    ? rec.status
    : typeof rec.statusCode === 'number'
      ? rec.statusCode
      : undefined
  const message = typeof rec.message === 'string' && rec.message.trim().length > 0
    ? rec.message
    : failure instanceof Error
      ? failure.message
      : String(failure || 'Upstream DSH model error')
  if (rawStatus !== undefined && rawStatus >= 400 && rawStatus <= 599) {
    return { status: rawStatus, message }
  }
  // Fail fast with 400 on non-retryable client/validation errors so `agy` does not spin in retry loops.
  const retryable = rec.retryable === true
  return { status: retryable ? 503 : 400, message }
}

function rememberReplay(
  cache: Map<string, CachedAssistantReplay>,
  toolCallIds: readonly string[],
  reasoningBlocks: readonly ContentBlock[],
  replayState: unknown,
): void {
  if (toolCallIds.length === 0) return
  if (reasoningBlocks.length === 0 && replayState === undefined) return
  const entry: CachedAssistantReplay = {
    reasoningBlocks,
    ...(replayState !== undefined ? { replayState } : {}),
  }
  for (const id of toolCallIds) {
    if (cache.size >= MAX_REPLAY_ENTRIES_PER_ROUTE) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    cache.set(id, entry)
  }
}

export class GeminiLoopbackServer {
  private server: Server | undefined
  private startPromise: Promise<number> | undefined
  private port: number | undefined
  private readonly routes = new Map<string, RouteState>()

  constructor(private readonly ctx: Context) {}

  async start(): Promise<number> {
    if (this.port !== undefined) return this.port
    if (this.startPromise) return this.startPromise

    this.startPromise = new Promise<number>((resolve, reject) => {
      const srv = createServer((req, res) => {
        void this.handleRequest(req, res)
      })
      srv.once('error', reject)
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address()
        if (!addr || typeof addr === 'string') {
          reject(new Error('dsh-agy-acp/provider: failed to bind loopback port'))
          return
        }
        this.server = srv
        this.port = addr.port
        resolve(addr.port)
      })
    }).finally(() => {
      this.startPromise = undefined
    })

    return this.startPromise
  }

  async registerRoute(initialTarget: TranslationTarget): Promise<BridgedRouteHandle> {
    const port = await this.start()
    const routeToken = randomBytes(24).toString('hex')
    this.routes.set(routeToken, {
      target: initialTarget,
      replayByToolCallId: new Map(),
    })
    return {
      routeToken,
      baseUrl: `http://127.0.0.1:${port}/r/${routeToken}`,
      updateTarget: (next) => {
        const state = this.routes.get(routeToken)
        if (state) state.target = next
      },
      release: () => {
        this.routes.delete(routeToken)
      },
    }
  }

  async dispose(): Promise<void> {
    this.routes.clear()
    const srv = this.server
    this.server = undefined
    this.port = undefined
    if (!srv) return
    await new Promise<void>((resolve) => { srv.close(() => resolve()) })
  }

  private createImageResolver(): InlineImageResolver | undefined {
    const attachment = getOptionalService<AttachmentSaveService>(this.ctx, 'attachment')
    if (!attachment || typeof attachment.saveImages !== 'function') return undefined
    return async (bytes, mimeType) => {
      try {
        const saved = await attachment.saveImages!([{ bytes, mediaType: mimeType }])
        return saved[0] ?? null
      } catch {
        return null
      }
    }
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const match = url.pathname.match(/^\/r\/([a-f0-9]+)(\/.*)$/)
    if (!match) return sendJsonError(res, 404, 'Unknown bridge route')

    const [, routeToken, subPath] = match
    const routeState = this.routes.get(routeToken!)
    if (!routeState) return sendJsonError(res, 404, 'Bridge route expired')
    const target = routeState.target

    const headerKey = String(req.headers['x-goog-api-key'] ?? '')
    const queryKey = url.searchParams.get('key') ?? ''
    if (headerKey !== routeToken && queryKey !== routeToken) {
      return sendJsonError(res, 403, 'Invalid bridge route key')
    }

    if (req.method === 'GET' && (subPath === '/v1beta/models' || subPath === '/v1/models' || subPath === '/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        models: [{
          name: `models/${target.model}`,
          displayName: target.model,
          supportedGenerationMethods: ['generateContent', 'streamGenerateContent', 'countTokens'],
        }],
      }))
      return
    }

    if (req.method !== 'POST') return sendJsonError(res, 405, 'Method not allowed')

    let rawBody: string
    try {
      rawBody = await readBoundedBody(req)
    } catch (err) {
      return sendJsonError(res, 413, err instanceof Error ? err.message : 'Payload too large')
    }

    let body: GeminiGenerateRequest
    try {
      body = (rawBody.trim() ? JSON.parse(rawBody) : {}) as GeminiGenerateRequest
    } catch {
      return sendJsonError(res, 400, 'Malformed JSON request body')
    }

    if (subPath!.includes(':countTokens')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ totalTokens: estimateCountTokens(body) }))
      return
    }

    const isStream = subPath!.includes(':streamGenerateContent')
    const wantSse = isStream && (url.searchParams.get('alt') === 'sse' || String(req.headers.accept ?? '').includes('text/event-stream'))

    // Short-circuit Antigravity background title generation so it never burns a primary model turn.
    if (isBackgroundTitleRequest(subPath!, body)) {
      const payload = {
        candidates: [{ content: { role: 'model', parts: [{ text: 'Antigravity Session' }] }, finishReason: 'STOP', index: 0 }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2, totalTokenCount: 3 },
      }
      if (wantSse) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
        res.end(`data: ${JSON.stringify(payload)}\n\n`)
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(isStream ? [payload] : payload))
      }
      return
    }

    const llm = getOptionalService<LlmStreamService>(this.ctx, 'llm')
    if (!llm || typeof llm.stream !== 'function') {
      return sendJsonError(res, 503, 'DSH ctx.llm service unavailable')
    }

    // Listen on `res` (not `req`): in Node 18+, `req` emits 'close' as soon as its body finishes reading.
    const controller = new AbortController()
    const onClose = () => { if (!res.writableEnded) controller.abort() }
    res.once('close', onClose)

    let headersCommitted = false
    let emittedCount = 0
    const streamState = createGeminiStreamState()
    const bufferedPayloads: Record<string, unknown>[] = []
    const emittedToolCallIds: string[] = []
    const completedReasoningBlocks: ContentBlock[] = []
    let reasoningDeltaFallback = ''
    let terminalError: { readonly status: number; readonly message: string } | undefined

    const commitStreamHeaders = (): void => {
      if (headersCommitted) return
      headersCommitted = true
      if (wantSse) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no',
        })
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' })
      }
    }

    try {
      const options = await geminiRequestToDshOptions(
        body,
        target,
        this.createImageResolver(),
        (callId) => routeState.replayByToolCallId.get(callId),
      )
      const stream = llm.stream({ ...options, signal: controller.signal })

      for await (const chunk of stream) {
        if (chunk.type === 'reasoning-delta' && chunk.text) {
          reasoningDeltaFallback += chunk.text
        } else if (chunk.type === 'block-end') {
          if (chunk.block.type === 'reasoning') completedReasoningBlocks.push(chunk.block)
          else if (chunk.block.type === 'tool-call') emittedToolCallIds.push(String(chunk.block.id))
        } else if (chunk.type === 'finish') {
          if (chunk.reason.kind === 'error') {
            terminalError = extractFailureStatus(chunk.reason.failure)
            this.ctx.logger?.warn?.(`dsh-agy-acp/provider: upstream DSH stream error (${target.provider}/${target.model}): ${terminalError.message}`)
            break
          }
          if (chunk.reason.kind === 'aborted') {
            if (!res.writableEnded) res.end()
            return
          }
          const reasoningBlocks: readonly ContentBlock[] = completedReasoningBlocks.length > 0
            ? completedReasoningBlocks
            : (reasoningDeltaFallback.length > 0 ? [{ type: 'reasoning', text: reasoningDeltaFallback }] : [])
          rememberReplay(routeState.replayByToolCallId, emittedToolCallIds, reasoningBlocks, chunk.replayState)
        }

        const payloads = dshChunkToGeminiPayloads(chunk, streamState)
        for (const payload of payloads) {
          emittedCount += 1
          if (wantSse) {
            commitStreamHeaders()
            res.write(`data: ${JSON.stringify(payload)}\n\n`)
          } else {
            bufferedPayloads.push(payload)
          }
        }
      }

      if (terminalError) {
        return sendJsonError(res, terminalError.status, terminalError.message)
      }
      if (emittedCount === 0) {
        return sendJsonError(res, 502, 'Upstream DSH provider returned an empty stream')
      }
      if (wantSse) {
        res.end()
      } else {
        commitStreamHeaders()
        res.end(JSON.stringify(isStream ? bufferedPayloads : bufferedPayloads[bufferedPayloads.length - 1]))
      }
    } catch (err) {
      if (controller.signal.aborted) {
        if (!res.writableEnded) res.end()
        return
      }
      const { status, message } = extractFailureStatus(err)
      this.ctx.logger?.warn?.(`dsh-agy-acp/provider: bridge request failed (${target.provider}/${target.model}): ${message}`)
      sendJsonError(res, status, message)
    } finally {
      res.off('close', onClose)
    }
  }
}
