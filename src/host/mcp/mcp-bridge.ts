/**
 * Minimal dependency-free loopback HTTP+SSE MCP server for exposing DSH tools
 * to `agy acp` sessions over `/mcp/:tenantKey` with timing-safe bearer auth.
 *
 * Lifecycle guarantees owned here:
 * - `releaseTenant` is idempotent. Each tenant owns an AbortController fused
 *   into every `tools/call` signal, so revocation aborts in-flight DSH tool
 *   executions immediately, answers their pending SSE responses with a
 *   JSON-RPC error, and drops the tenant (later requests get 401).
 * - `close()` is awaited: it releases tenants, ends their SSE responses, and
 *   drops the tracked keep-alive sockets so `server.close()` resolves.
 * - `start()`/`close()` are race-safe through a generation counter. A close
 *   during start waits for that start and then closes its listener; a start
 *   after close opens a fresh generation.
 * - The listener installs `error`/`clientError` handlers and bounded
 *   header/request/keep-alive timeouts; bearer tokens are never logged.
 *
 * `tools/list` is answered from an immutable snapshot taken at
 * `registerTenant`, and `capabilities.tools.listChanged` is false. The driver
 * registers one tenant per turn, so a tool-set change arrives as a new tenant
 * (new URL) instead of a `notifications/tools/list_changed` push.
 *
 * @module host/mcp/mcp-bridge
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describeError, openLoopbackServer, type LoopbackServer } from './loopback-server.js'

export interface McpBridgeToolDescriptor {
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
}

export type McpBridgeContent =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly data: string; readonly mimeType: string }

export interface McpBridgeCallResult {
  readonly content: McpBridgeContent[]
  readonly isError?: boolean
}

export interface McpTenantHandler {
  listTools(): McpBridgeToolDescriptor[]
  callTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<McpBridgeCallResult>
}

export interface McpTenantRegistration {
  readonly tenantKey: string
  readonly secret: string
  readonly url: string
  readonly headers: ReadonlyArray<{ readonly name: string; readonly value: string }>
}

export interface McpBridgeOptions {
  /** SSE comment interval for long `tools/call` responses. */
  readonly keepAliveMs?: number
  /** Bounded ceiling for receiving request headers; never disabled. */
  readonly headersTimeoutMs?: number
  /** Bounded ceiling for receiving a whole request; never disabled. */
  readonly requestTimeoutMs?: number
  /** Idle keep-alive budget between requests; never disabled. */
  readonly keepAliveTimeoutMs?: number
  readonly log?: (message: string) => void
}

interface PendingCall {
  readonly res: ServerResponse
  abort(reason: Error): void
  settle(reason: Error): void
}

interface TenantRecord {
  readonly secret: string
  readonly handler: McpTenantHandler
  /** Immutable tool list advertised for this tenant (`listChanged: false`). */
  readonly tools: readonly McpBridgeToolDescriptor[]
  readonly controller: AbortController
  readonly pending: Set<PendingCall>
}

interface JsonRpcRequest {
  readonly jsonrpc?: string
  readonly id: string | number
  readonly method: string
  readonly params?: unknown
}

const DEFAULT_KEEP_ALIVE_MS = 15_000
const DEFAULT_HEADERS_TIMEOUT_MS = 30_000
const DEFAULT_REQUEST_TIMEOUT_MS = 120_000
const DEFAULT_KEEP_ALIVE_TIMEOUT_MS = 5_000
const MAX_BODY_BYTES = 2 * 1024 * 1024
const MCP_PROTOCOL_VERSION = '2025-06-18'
const TENANT_RELEASED_CODE = -32603

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isRpcRequest(value: unknown): value is JsonRpcRequest {
  return isRecord(value) && typeof value.method === 'string' && value.id !== undefined && value.id !== null
}

/**
 * Fixed-length digest comparison: `timingSafeEqual` never sees the secret
 * length, so a wrong-length token costs the same as a wrong-content token.
 */
function constantTimeTokenMatch(actual: string | undefined, expected: string): boolean {
  const actualDigest = createHash('sha256').update(actual ?? '', 'utf8').digest()
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest()
  const matched = timingSafeEqual(actualDigest, expectedDigest)
  return matched && typeof actual === 'string' && actual.length > 0
}

function extractBearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match?.[1]
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let totalBytes = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += buf.length
    if (totalBytes > MAX_BODY_BYTES) throw new Error('Request body too large')
    chunks.push(buf)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function writeSseEvent(res: ServerResponse, payload: unknown): void {
  res.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`)
}

function snapshotTools(handler: McpTenantHandler): readonly McpBridgeToolDescriptor[] {
  const tools = handler.listTools().map((tool) => Object.freeze({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }))
  return Object.freeze(tools)
}

export class McpBridge {
  private live: LoopbackServer | undefined
  private startPromise: Promise<void> | undefined
  /** Bumped by close(); an open that began under an older value self-closes. */
  private generation = 0
  private readonly keepAliveMs: number
  private readonly headersTimeoutMs: number
  private readonly requestTimeoutMs: number
  private readonly keepAliveTimeoutMs: number
  private readonly tenants = new Map<string, TenantRecord>()
  /** Split field/assignment (not a parameter property) so strip-types can load this module. */
  private readonly options: McpBridgeOptions
  constructor(options: McpBridgeOptions = {}) {
    this.options = options
    this.keepAliveMs = options.keepAliveMs ?? DEFAULT_KEEP_ALIVE_MS
    this.headersTimeoutMs = options.headersTimeoutMs ?? DEFAULT_HEADERS_TIMEOUT_MS
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    this.keepAliveTimeoutMs = options.keepAliveTimeoutMs ?? DEFAULT_KEEP_ALIVE_TIMEOUT_MS
  }

  get listening(): boolean {
    return this.live !== undefined
  }

  get url(): string {
    return `http://127.0.0.1:${this.live?.port ?? 0}/mcp`
  }

  start(): Promise<void> {
    if (this.live !== undefined) return Promise.resolve()
    const pending = this.startPromise
    if (pending !== undefined) return pending
    const start = this.openServer(this.generation).finally(() => {
      this.startPromise = undefined
    })
    this.startPromise = start
    return start
  }

  /** Awaited shutdown; a start in flight is waited for, then invalidated. */
  async close(): Promise<void> {
    const closing = this.live
    this.live = undefined
    this.generation += 1
    const pending = this.startPromise
    if (pending !== undefined) await pending.catch(() => undefined)
    this.releaseAllTenants()
    if (closing !== undefined) await closing.close()
  }

  registerTenant(handler: McpTenantHandler): McpTenantRegistration {
    const tenantKey = randomBytes(16).toString('hex')
    const secret = randomBytes(24).toString('hex')
    this.tenants.set(tenantKey, {
      secret,
      handler,
      tools: snapshotTools(handler),
      controller: new AbortController(),
      pending: new Set(),
    })
    return {
      tenantKey,
      secret,
      url: `${this.url}/${tenantKey}`,
      headers: [{ name: 'Authorization', value: `Bearer ${secret}` }],
    }
  }

  /**
   * Idempotent revocation: the tenant's fused signal aborts in-flight calls
   * (the DSH tool execution sees it), each pending SSE response is answered
   * with a JSON-RPC error, and the tenant is gone so later requests get 401.
   */
  releaseTenant(tenantKey: string | undefined): void {
    if (!tenantKey) return
    const tenant = this.tenants.get(tenantKey)
    if (tenant === undefined) return
    this.tenants.delete(tenantKey)
    const reason = new Error('MCP tenant released')
    if (!tenant.controller.signal.aborted) tenant.controller.abort(reason)
    for (const call of [...tenant.pending]) {
      tenant.pending.delete(call)
      try {
        call.abort(reason)
        call.settle(reason)
      } catch {
        call.res.destroy()
      }
    }
  }

  private releaseAllTenants(): void {
    for (const tenantKey of [...this.tenants.keys()]) this.releaseTenant(tenantKey)
  }

  private async openServer(generation: number): Promise<void> {
    const server = await openLoopbackServer({
      onRequest: (req, res) => {
        void this.handleRequest(req, res).catch((error: unknown) => {
          this.failRequest(res, error)
        })
      },
      log: (message) => this.log(message),
      headersTimeoutMs: this.headersTimeoutMs,
      requestTimeoutMs: this.requestTimeoutMs,
      keepAliveTimeoutMs: this.keepAliveTimeoutMs,
    })
    if (generation !== this.generation) {
      await server.close()
      return
    }
    this.live = server
  }

  private log(message: string): void {
    this.options.log?.(message)
  }

  private failRequest(res: ServerResponse, error: unknown): void {
    this.log(`mcp-bridge: request failed: ${describeError(error)}`)
    if (res.headersSent || res.writableEnded || res.destroyed) {
      res.destroy()
      return
    }
    try {
      writeJson(res, 500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal MCP bridge error' } })
    } catch {
      res.destroy()
    }
  }

  /**
   * A `tools/call` response is a long-lived SSE stream. Node's bounded
   * header/request timeouts only cover receiving the request, but a socket
   * idle timeout could cut a long call, so this request alone runs without
   * one and the socket's previous budget is restored when the call ends.
   */
  private extendSocketForStream(req: IncomingMessage): () => void {
    const socket = req.socket
    const previous = socket.timeout
    socket.setTimeout(0)
    return () => {
      if (socket.destroyed) return
      try {
        socket.setTimeout(previous ?? 0)
      } catch {
        // The socket is already detached from this request.
      }
    }
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    const segments = parsedUrl.pathname.split('/').filter(Boolean)
    if (segments[0] !== 'mcp' || segments.length > 2) {
      res.writeHead(404).end()
      return
    }

    const tenantKey = segments.length === 2 ? segments[1] : undefined
    const tenant = tenantKey === undefined ? undefined : this.tenants.get(tenantKey)
    if (tenant === undefined || tenant.controller.signal.aborted) {
      // A released tenant is simply unknown: 401, no secret is ever compared.
      res.writeHead(401).end()
      return
    }

    const token = extractBearerToken(req.headers.authorization)
    if (!constantTimeTokenMatch(token, tenant.secret)) {
      res.writeHead(401).end()
      return
    }

    if (req.method === 'DELETE') {
      res.writeHead(200).end()
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST, DELETE' }).end()
      return
    }

    let rawBody: string
    try {
      rawBody = await readBody(req)
    } catch {
      writeJson(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Request body too large' } })
      return
    }

    let payload: unknown
    try {
      payload = JSON.parse(rawBody)
    } catch {
      writeJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      return
    }

    // Revocation can land while the body streams in; answer like any stranger.
    if (tenant.controller.signal.aborted) { res.writeHead(401).end(); return }

    const messages = Array.isArray(payload) ? payload : [payload]
    const requests = messages.filter(isRpcRequest)
    if (requests.length === 0) {
      // JSON-RPC notifications (such as notifications/initialized) expect 202 Accepted.
      res.writeHead(202).end()
      return
    }

    const onlyCall = requests.length === 1 ? requests[0] : undefined
    if (onlyCall !== undefined && onlyCall.method === 'tools/call') {
      await this.handleToolCall(req, res, onlyCall, tenant)
      return
    }

    const replies = await Promise.all(requests.map((request) => this.answerRequest(request, tenant)))
    writeJson(res, 200, Array.isArray(payload) ? replies : replies[0])
  }

  private async answerRequest(request: JsonRpcRequest, tenant: TenantRecord): Promise<unknown> {
    const ok = (result: unknown): unknown => ({ jsonrpc: '2.0', id: request.id, result })
    switch (request.method) {
      case 'server/discover':
        return { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } }
      case 'initialize': {
        const params = isRecord(request.params) ? request.params : {}
        const protocolVersion = typeof params.protocolVersion === 'string' ? params.protocolVersion : MCP_PROTOCOL_VERSION
        return ok({
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'dsh', version: '0.1.0' },
        })
      }
      case 'notifications/initialized':
      case 'ping':
        return ok({})
      case 'tools/list':
        return ok({ tools: tenant.tools })
      case 'resources/list':
        return ok({ resources: [] })
      case 'resources/templates/list':
        return ok({ resourceTemplates: [] })
      case 'prompts/list':
        return ok({ prompts: [] })
      case 'tools/call':
        return { jsonrpc: '2.0', id: request.id, error: { code: -32600, message: 'tools/call must be sent singly' } }
      default:
        return { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } }
    }
  }

  /**
   * One `tools/call` as an SSE stream. The call signal fuses the tenant
   * controller (revocation) with a per-call controller (client disconnect),
   * so either event reaches the DSH tool execution through `signal`.
   */
  private async handleToolCall(
    req: IncomingMessage,
    res: ServerResponse,
    request: JsonRpcRequest,
    tenant: TenantRecord,
  ): Promise<void> {
    const params = isRecord(request.params) ? request.params : {}
    const name = typeof params.name === 'string' ? params.name : ''
    const args = isRecord(params.arguments) ? params.arguments : {}

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    })
    res.flushHeaders()

    const callController = new AbortController()
    const signal = AbortSignal.any([tenant.controller.signal, callController.signal])
    const releaseSocket = this.extendSocketForStream(req)

    let finalized = false
    let keepAliveTimer: ReturnType<typeof setInterval> | undefined
    const stopKeepAlive = (): void => {
      if (keepAliveTimer !== undefined) {
        clearInterval(keepAliveTimer)
        keepAliveTimer = undefined
      }
    }
    const finalize = (reply: unknown): void => {
      if (finalized) return
      finalized = true
      stopKeepAlive()
      releaseSocket()
      tenant.pending.delete(pending)
      if (res.writableEnded || res.destroyed) return
      try {
        writeSseEvent(res, reply)
        res.end()
      } catch {
        res.destroy()
      }
    }
    const pending: PendingCall = {
      res,
      abort: (reason) => callController.abort(reason),
      settle: (reason) => finalize({
        jsonrpc: '2.0',
        id: request.id,
        error: { code: TENANT_RELEASED_CODE, message: reason.message },
      }),
    }
    tenant.pending.add(pending)

    const onClose = (): void => {
      if (finalized || signal.aborted) return
      callController.abort(new Error('MCP client disconnected during tools/call'))
    }
    res.once('close', onClose)

    keepAliveTimer = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        stopKeepAlive()
        return
      }
      try {
        res.write(': keepalive\n\n')
      } catch {
        stopKeepAlive()
      }
    }, this.keepAliveMs)
    keepAliveTimer.unref?.()

    let result: McpBridgeCallResult
    try {
      result = await tenant.handler.callTool(name, args, signal)
    } catch (error) {
      result = {
        isError: true,
        content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
      }
    }
    res.off('close', onClose)
    finalize({ jsonrpc: '2.0', id: request.id, result })
    if (signal.aborted) this.log('mcp-bridge: call settled after abort')
  }
}
