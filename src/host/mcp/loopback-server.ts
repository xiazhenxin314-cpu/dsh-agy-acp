/**
 * Loopback HTTP listener ownership for the MCP bridge: bounded header/request/
 * keep-alive timeouts (never disabled), `error`/`clientError` handlers that
 * cannot crash the host, tracked sockets so an awaited `close()` settles even
 * with open keep-alive connections, and stable log context that never carries
 * request headers or bearer tokens.
 *
 * Why the timeouts stay bounded: Node enforces `headersTimeout` and
 * `requestTimeout` only while a request is being received, so a long
 * `text/event-stream` response already being written is not cut by them (the
 * bridge's SSE call path additionally clears the socket idle budget for just
 * that request). `keepAliveTimeout` only applies between requests.
 *
 * @module host/mcp/loopback-server
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'

export interface LoopbackServerOptions {
  readonly onRequest: (req: IncomingMessage, res: ServerResponse) => void
  /** Stable context only; the bridge adds no headers or tokens here. */
  readonly log: (message: string) => void
  readonly label?: string
  readonly headersTimeoutMs: number
  readonly requestTimeoutMs: number
  readonly keepAliveTimeoutMs: number
}

export interface LoopbackServer {
  readonly server: Server
  readonly port: number
  /** Resolves after `server.close()` fired and tracked sockets are gone. */
  close(): Promise<void>
}

// Node's documented listener defaults; restored before a listener is closed.
const NODE_HEADERS_TIMEOUT_MS = 60_000
const NODE_REQUEST_TIMEOUT_MS = 300_000
const NODE_KEEP_ALIVE_TIMEOUT_MS = 5_000

export function describeError(error: unknown): string {
  if (error === null || typeof error !== 'object') return 'unknown'
  const record = error as { readonly code?: unknown; readonly name?: unknown }
  if (typeof record.code === 'string' && record.code.length > 0) return record.code
  if (typeof record.name === 'string' && record.name.length > 0) return record.name
  return 'error'
}

function destroySocket(socket: Socket): Promise<void> {
  if (socket.destroyed) return Promise.resolve()
  return new Promise<void>((resolve) => {
    socket.once('close', () => resolve())
    socket.destroy()
  })
}

export async function openLoopbackServer(options: LoopbackServerOptions): Promise<LoopbackServer> {
  const sockets = new Set<Socket>()
  const busy = new Map<Socket, number>()

  const markBusy = (res: ServerResponse): void => {
    const socket = res.socket
    if (!socket) return
    busy.set(socket, (busy.get(socket) ?? 0) + 1)
    // `close` fires when the response is done or the connection died.
    res.once('close', () => {
      const remaining = (busy.get(socket) ?? 1) - 1
      if (remaining > 0) busy.set(socket, remaining)
      else busy.delete(socket)
    })
  }

  const label = options.label ?? 'mcp-bridge'
  // Never an unhandled 'error' event, and never a token in the log: these
  // handlers only report a stable error code.
  const onError = (error: Error): void => {
    options.log(`${label}: server error: ${describeError(error)}`)
  }
  const onClientError = (error: NodeJS.ErrnoException, socket: Socket): void => {
    options.log(`${label}: client error: ${describeError(error)}`)
    try {
      if (socket.destroyed || !socket.writable) {
        socket.destroy()
        return
      }
      socket.end('HTTP/1.1 400 Bad Request\r\nconnection: close\r\ncontent-length: 0\r\n\r\n')
    } catch {
      socket.destroy()
    }
  }

  const server = createServer((req, res) => {
    markBusy(res)
    options.onRequest(req, res)
  })
  server.on('connection', (socket: Socket) => {
    sockets.add(socket)
    socket.once('close', () => {
      sockets.delete(socket)
      busy.delete(socket)
    })
  })
  server.on('error', onError)
  server.on('clientError', onClientError)
  server.headersTimeout = options.headersTimeoutMs
  server.requestTimeout = options.requestTimeoutMs
  server.keepAliveTimeout = options.keepAliveTimeoutMs

  const shutdown = async (): Promise<void> => {
    server.off('error', onError)
    server.off('clientError', onClientError)
    server.headersTimeout = NODE_HEADERS_TIMEOUT_MS
    server.requestTimeout = NODE_REQUEST_TIMEOUT_MS
    server.keepAliveTimeout = NODE_KEEP_ALIVE_TIMEOUT_MS
    const closed = new Promise<void>((resolve) => {
      server.close(() => resolve())
    })
    const waits: Promise<void>[] = [closed]
    // Idle keep-alive sockets are exactly why server.close() would wait.
    for (const socket of [...sockets]) {
      if ((busy.get(socket) ?? 0) === 0) waits.push(destroySocket(socket))
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
    // Responses settled meanwhile released their socket; close whatever is
    // left so shutdown always settles.
    for (const socket of [...sockets]) waits.push(destroySocket(socket))
    await Promise.all(waits)
  }

  try {
    await new Promise<void>((resolve, reject) => {
      const onListenError = (error: Error): void => reject(error)
      server.once('error', onListenError)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', onListenError)
        resolve()
      })
    })
  } catch (error) {
    await shutdown()
    throw error
  }
  const address = server.address() as AddressInfo | null
  if (!address) {
    await shutdown()
    throw new Error('McpBridge failed to resolve loopback port')
  }
  return { server, port: address.port, close: shutdown }
}
