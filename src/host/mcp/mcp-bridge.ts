/**
 * Minimal dependency-free loopback HTTP+SSE MCP server for exposing DSH tools
 * to `agy acp` sessions over `/mcp/:tenantKey` with timing-safe bearer auth.
 *
 * @module host/mcp/mcp-bridge
 */

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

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
  readonly keepAliveMs?: number
  readonly log?: (message: string) => void
}

interface TenantRecord {
  readonly secret: string
  readonly handler: McpTenantHandler
}

interface JsonRpcRequest {
  readonly jsonrpc?: string
  readonly id: string | number
  readonly method: string
  readonly params?: unknown
}

const DEFAULT_KEEP_ALIVE_MS = 15_000
const MAX_BODY_BYTES = 2 * 1024 * 1024
const MCP_PROTOCOL_VERSION = '2025-06-18'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isRpcRequest(value: unknown): value is JsonRpcRequest {
  return isRecord(value) && typeof value.method === 'string' && value.id !== undefined && value.id !== null
}

function constantTimeTokenMatch(actual: string | undefined, expected: string): boolean {
  if (typeof actual !== 'string' || actual.length === 0) return false
  const a = Buffer.from(actual, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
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
    if (totalBytes > MAX_BODY_BYTES) {
      throw new Error('Request body too large')
    }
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

export class McpBridge {
  private server: Server | undefined
  private startPromise: Promise<void> | undefined
  private closed = false
  private port = 0
  private readonly keepAliveMs: number
  private readonly tenants = new Map<string, TenantRecord>()
  private readonly openResponses = new Set<ServerResponse>()

  constructor(private readonly options: McpBridgeOptions = {}) {
    this.keepAliveMs = options.keepAliveMs ?? DEFAULT_KEEP_ALIVE_MS
  }

  get listening(): boolean {
    return this.server !== undefined
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}/mcp`
  }

  async start(): Promise<void> {
    if (this.server !== undefined) return
    if (this.startPromise) return this.startPromise
    this.closed = false

    this.startPromise = (async () => {
      const server = createServer((req, res) => {
        void this.handleRequest(req, res).catch((err) => {
          this.options.log?.(`mcp-bridge: unhandled request error: ${err instanceof Error ? err.message : String(err)}`)
          if (!res.headersSent && !res.writableEnded && !res.destroyed) {
            try {
              res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Internal MCP bridge error' }))
            } catch {
              res.destroy()
            }
          } else if (!res.destroyed) {
            res.destroy()
          }
        })
      })
      server.keepAliveTimeout = 0
      server.requestTimeout = 0
      server.headersTimeout = 0

      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => {
          server.off('error', reject)
          resolve()
        })
      })

      if (this.closed) {
        await new Promise<void>((resolve) => server.close(() => resolve()))
        return
      }

      const addr = server.address() as AddressInfo | null
      if (!addr) {
        server.close()
        throw new Error('McpBridge failed to resolve loopback port')
      }
      this.port = addr.port
      this.server = server
    })().finally(() => {
      this.startPromise = undefined
    })

    return this.startPromise
  }

  registerTenant(handler: McpTenantHandler): McpTenantRegistration {
    const tenantKey = randomBytes(16).toString('hex')
    const secret = randomBytes(24).toString('hex')
    this.tenants.set(tenantKey, { secret, handler })
    return {
      tenantKey,
      secret,
      url: `${this.url}/${tenantKey}`,
      headers: [{ name: 'Authorization', value: `Bearer ${secret}` }],
    }
  }

  releaseTenant(tenantKey: string | undefined): void {
    if (!tenantKey) return
    this.tenants.delete(tenantKey)
  }

  async close(): Promise<void> {
    this.closed = true
    const server = this.server
    this.server = undefined
    this.port = 0
    this.tenants.clear()
    for (const res of this.openResponses) {
      res.destroy()
    }
    this.openResponses.clear()
    if (server !== undefined) {
      await new Promise<void>((resolve) => server.close(() => resolve()))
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
    const tenant = tenantKey ? this.tenants.get(tenantKey) : undefined
    if (!tenant) {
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

    const messages = Array.isArray(payload) ? payload : [payload]
    const requests = messages.filter(isRpcRequest)
    if (requests.length === 0) {
      // JSON-RPC notifications (such as notifications/initialized) expect 202 Accepted.
      res.writeHead(202).end()
      return
    }

    const firstCall = requests.find((r) => r.method === 'tools/call')
    if (firstCall && requests.length === 1) {
      await this.handleToolCall(res, firstCall, tenant.handler)
      return
    }

    const replies = await Promise.all(requests.map((r) => this.answerRequest(r, tenant.handler)))
    writeJson(res, 200, Array.isArray(payload) ? replies : replies[0])
  }

  private async answerRequest(request: JsonRpcRequest, handler: McpTenantHandler): Promise<unknown> {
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
        return ok({ tools: handler.listTools() })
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

  private async handleToolCall(res: ServerResponse, request: JsonRpcRequest, handler: McpTenantHandler): Promise<void> {
    const params = isRecord(request.params) ? request.params : {}
    const name = typeof params.name === 'string' ? params.name : ''
    const args = isRecord(params.arguments) ? params.arguments : {}

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    })
    res.flushHeaders()
    this.openResponses.add(res)

    const controller = new AbortController()
    let settled = false
    let keepAliveTimer: ReturnType<typeof setInterval> | undefined
    const stopKeepAlive = (): void => {
      if (keepAliveTimer !== undefined) {
        clearInterval(keepAliveTimer)
        keepAliveTimer = undefined
      }
    }
    const onClose = (): void => {
      stopKeepAlive()
      this.openResponses.delete(res)
      if (!settled) {
        controller.abort(new Error('MCP client disconnected during tools/call'))
      }
    }
    res.on('close', onClose)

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
      result = await handler.callTool(name, args, controller.signal)
    } catch (err) {
      result = {
        isError: true,
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
      }
    } finally {
      settled = true
      stopKeepAlive()
    }

    if (!res.writableEnded && !res.destroyed) {
      writeSseEvent(res, { jsonrpc: '2.0', id: request.id, result })
      res.end()
    }
    this.openResponses.delete(res)
    res.off('close', onClose)
    if (controller.signal.aborted) {
      this.options.log?.(`mcp-bridge: call "${name}" settled after client disconnect`)
    }
  }
}
