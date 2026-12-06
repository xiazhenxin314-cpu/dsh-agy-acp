/**
 * Lifecycle and shutdown tests for the loopback MCP bridge (P1-07).
 *
 * These run against a real loopback listener with a synthetic SSE /
 * StreamableHTTP client: no live host, no ACP process, no credentials. They
 * assume only the public bridge contract used by the driver and routes
 * (`start`, `registerTenant`, `releaseTenant`, `close`, `url`) plus the
 * listener's own error surface, so a regression in tenant revocation, awaited
 * shutdown, or timeout handling fails here instead of in the host process.
 */
import assert from 'node:assert/strict'
import { Agent, request as httpRequest, type IncomingHttpHeaders } from 'node:http'
import { connect as netConnect, type Socket } from 'node:net'
import { registerHooks } from 'node:module'
import { afterEach, describe, it } from 'node:test'
import type { McpBridgeToolDescriptor } from '../../src/host/mcp/mcp-bridge.ts'

// The bridge imports its sibling modules with the NodeNext `./x.js` specifier
// the compiled lib uses. This test-only resolve hook lets that specifier fall
// back to the TypeScript source, so the suite runs against the current src tree
// instead of a possibly stale lib/ artifact.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('./') && specifier.endsWith('.js') && context.parentURL?.includes('/src/host/')) {
      try {
        return nextResolve(`${specifier.slice(0, -'.js'.length)}.ts`, context)
      } catch {
        // Fall through to the normal resolution below.
      }
    }
    return nextResolve(specifier, context)
  },
})

const { McpBridge } = await import('../../src/host/mcp/mcp-bridge.ts')
type Bridge = InstanceType<typeof McpBridge>

interface RawResponse {
  readonly status: number
  readonly headers: IncomingHttpHeaders
  readonly body: string
  /** Captured at response start: the socket is detached once the body ends. */
  readonly socket: Socket | undefined
}

function postJson(url: string, payload: unknown, headers: Record<string, string>, agent?: Agent): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload)
    const req = httpRequest(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body)),
        ...headers,
      },
      ...(agent === undefined ? {} : { agent }),
    }, (res) => {
      const socket = res.socket ?? req.socket
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
        socket,
      }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end(body)
  })
}

function authHeaders(secret: string): Record<string, string> {
  return { authorization: `Bearer ${secret}` }
}

function tool(name: string): McpBridgeToolDescriptor {
  return { name, description: `${name} tool`, inputSchema: { type: 'object', properties: {} } }
}

/** The first `data:` frame of an SSE body, parsed as JSON-RPC. */
function sseReply(body: string): Record<string, any> {
  const line = body.split('\n').find((entry) => entry.startsWith('data: '))
  assert.ok(line, 'expected one SSE data frame')
  return JSON.parse(line.slice('data: '.length)) as Record<string, any>
}

describe('McpBridge lifecycle', () => {
  const bridges: McpBridge[] = []

  function bridge(options: ConstructorParameters<typeof McpBridge>[0] = {}): McpBridge {
    const created = new McpBridge({ keepAliveMs: 20, ...options })
    bridges.push(created)
    return created
  }

  afterEach(async () => {
    for (const created of bridges.splice(0)) await created.close()
  })

  it('aborts an in-flight tool call on tenant revocation and settles its SSE response', async () => {
    const logs: string[] = []
    const instance = bridge({ log: (message) => logs.push(message) })
    await instance.start()

    let observed: AbortSignal | undefined
    let markStarted: () => void = () => {}
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const reg = instance.registerTenant({
      listTools: () => [tool('hang')],
      callTool: (_name, _args, signal) => new Promise((_resolve, reject) => {
        observed = signal
        signal.addEventListener('abort', () => reject(new Error('synthetic tool aborted')), { once: true })
        markStarted()
      }),
    })

    const response = await fetch(reg.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaders(reg.secret) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'hang', arguments: {} } }),
    })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/)
    await started

    instance.releaseTenant(reg.tenantKey)
    // The DSH tool execution observes the abort through the signal it was given.
    assert.equal(observed?.aborted, true)
    assert.equal(observed?.reason instanceof Error, true)

    const reply = sseReply(await response.text())
    assert.equal(reply.id, 11)
    assert.equal(reply.error.code, -32603)
    assert.match(reply.error.message, /tenant released/)

    // Idempotent: a second release is a no-op, and the tenant is gone.
    instance.releaseTenant(reg.tenantKey)
    const after = await postJson(reg.url, { jsonrpc: '2.0', id: 12, method: 'tools/list' }, authHeaders(reg.secret))
    assert.equal(after.status, 401)
    assert.equal(logs.some((entry) => entry.includes(reg.secret)), false)
  })

  it('resolves close() while an idle keep-alive socket is still open', async () => {
    const instance = bridge({ keepAliveTimeoutMs: 60_000 })
    await instance.start()
    const reg = instance.registerTenant({ listTools: () => [tool('list_only')], callTool: async () => ({ content: [] }) })

    const agent = new Agent({ keepAlive: true, maxSockets: 1 })
    const first = await postJson(reg.url, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, authHeaders(reg.secret), agent)
    assert.equal(first.status, 200)
    // The pooled connection stays open after the exchange: exactly what would
    // hold server.close() pending if close() did not destroy idle sockets.
    const keptSocket = first.socket
    assert.ok(keptSocket, 'expected the response to expose its client socket')
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(keptSocket.destroyed, false)

    await instance.close()
    assert.equal(instance.listening, false)
    assert.equal(keptSocket.destroyed, true)
    agent.destroy()
  })

  it('settles close() while a call is still hanging by revoking the tenant', async () => {
    const instance = bridge()
    await instance.start()
    let markStarted: () => void = () => {}
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const reg = instance.registerTenant({
      listTools: () => [tool('hang_close')],
      callTool: () => new Promise(() => { markStarted() }),
    })

    const response = await fetch(reg.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaders(reg.secret) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'hang_close', arguments: {} } }),
    })
    assert.equal(response.status, 200)
    await started

    const began = Date.now()
    await instance.close()
    assert.ok(Date.now() - began < 3_000, 'close() must not wait for the hanging tool')
    const reply = sseReply(await response.text())
    assert.equal(reply.id, 21)
    assert.equal(reply.error.code, -32603)
  })

  it('survives a start/close race and restarts as a fresh generation', async () => {
    const instance = bridge()
    const starting = instance.start()
    const closing = instance.close()
    await Promise.all([starting, closing])
    assert.equal(instance.listening, false)

    // Nothing may still be listening on the raced port.
    await assert.rejects(fetch(`${instance.url}/probe`, { method: 'POST', body: '{}' }))

    await instance.start()
    assert.equal(instance.listening, true)
    const reg = instance.registerTenant({ listTools: () => [tool('after_races')], callTool: async () => ({ content: [] }) })
    const listed = await postJson(reg.url, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, authHeaders(reg.secret))
    assert.equal(listed.status, 200)
    assert.deepEqual(JSON.parse(listed.body).result.tools.map((entry: any) => entry.name), ['after_races'])
  })

  it('closes a listener that finishes starting after close() was requested', async () => {
    const instance = bridge()
    const starting = instance.start()
    await instance.close()
    await starting
    assert.equal(instance.listening, false)
    await assert.rejects(fetch(`${instance.url}/probe`, { method: 'POST', body: '{}' }))
  })

  it('logs synthetic server and client errors without crashing or leaking the token', async () => {
    const logs: string[] = []
    const instance = bridge({ log: (message) => logs.push(message) })
    await instance.start()
    const reg = instance.registerTenant({ listTools: () => [tool('survivor')], callTool: async () => ({ content: [] }) })

    // The listener owns the server; a synthetic 'error' must find its handler.
    const listener = (instance as unknown as { live?: { server: { emit(event: string, error: Error): boolean } } }).live
    assert.ok(listener, 'expected a live listener')
    listener.server.emit('error', new Error('synthetic loopback error'))
    assert.equal(logs.some((entry) => entry.includes('server error')), true)

    // A malformed HTTP exchange reaches the clientError handler.
    const port = Number(new URL(instance.url).port)
    await new Promise<void>((resolve) => {
      const socket = netConnect(port, () => socket.end('GARBAGE\r\n\r\n'))
      // Drain the 400 response so 'end'/'close' can fire, and cap the probe.
      socket.on('data', () => {})
      socket.on('error', () => resolve())
      socket.on('close', () => resolve())
      socket.setTimeout(5_000, () => socket.destroy())
    })

    const stillAlive = await postJson(reg.url, { jsonrpc: '2.0', id: 3, method: 'tools/list' }, authHeaders(reg.secret))
    assert.equal(stillAlive.status, 200)
    assert.equal(logs.some((entry) => entry.includes('client error')), true)
    for (const entry of logs) {
      assert.equal(entry.includes(reg.secret), false)
      assert.equal(/authorization/i.test(entry), false)
    }
  })

  it('advertises listChanged false and serves the registration-time tool snapshot', async () => {
    const instance = bridge()
    await instance.start()
    let current: McpBridgeToolDescriptor[] = [tool('frozen')]
    const reg = instance.registerTenant({ listTools: () => current, callTool: async () => ({ content: [] }) })

    current = [tool('late_change')]
    const listed = await postJson(reg.url, { jsonrpc: '2.0', id: 4, method: 'tools/list' }, authHeaders(reg.secret))
    assert.deepEqual(JSON.parse(listed.body).result.tools.map((entry: any) => entry.name), ['frozen'])

    const init = await postJson(reg.url, { jsonrpc: '2.0', id: 5, method: 'initialize', params: {} }, authHeaders(reg.secret))
    assert.equal(JSON.parse(init.body).result.capabilities.tools.listChanged, false)
  })
})
