/**
 * Defensive authorization tests for the `/api/agy-acp/*` routes.
 *
 * Every case drives the registered WebServer handler directly with a synthetic
 * Peer, request, and response, and asserts the admission decisions the Host
 * relies on: owner-only entry, fail-closed session lookup, conversation
 * binding, and sanitized errors. Fixtures are synthetic; no live Host, ACP
 * process, profile, or credential is touched.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { registerAgyWebRoutes } from '../../lib/host/routes/api.js'
import { handleAgyAuthRoutes } from '../../lib/host/routes/auth-routes.js'
import { registerBridgeRuntime } from '../../lib/host/bridge-host.js'
import { registerThemesActivation } from '../../lib/host/theme-state.js'

type Peer = { principal?: { kind?: string } }

interface HarnessOptions {
  readonly body?: unknown
  readonly deps?: Record<string, unknown>
  readonly services?: Record<string, unknown>
}

function makeRequest(method: string, url: string, body?: unknown): Record<string, unknown> {
  const payload = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')]
  const iterable = {
    method,
    url,
    async *[Symbol.asyncIterator]() {
      for (const chunk of payload) yield chunk
    },
  }
  return iterable
}

function makeResponse(options: { failOnEnd?: boolean } = {}) {
  const headers: Record<string, string> = {}
  let statusCode = 200
  let raw: Buffer = Buffer.alloc(0)
  let headersSent = false
  let destroyed = false
  const res = {
    get statusCode() { return statusCode },
    set statusCode(value: number) { statusCode = value },
    get headersSent() { return headersSent },
    get writableEnded() { return false },
    setHeader(name: string, value: string) { headers[name.toLowerCase()] = value },
    end(value: unknown = "") {
      // Flushed headers first, then the write: a socket can fail mid-response.
      headersSent = true
      if (options.failOnEnd) throw new Error("socket gone")
      raw = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8')
    },
    destroy() { destroyed = true },
  }
  return {
    res,
    get status() { return statusCode },
    get headers() { return headers },
    get raw() { return raw },
    get destroyed() { return destroyed },
    json(): Record<string, any> { return JSON.parse(raw.toString("utf8")) as Record<string, any> },
  }
}

type CapturedHandler = (req: unknown, res: unknown, peer?: Peer) => Promise<void>

function register(options: HarnessOptions = {}) {
  let handler: CapturedHandler | undefined
  const webServer = {
    register(opts: { handler: CapturedHandler }) {
      handler = opts.handler
      return () => {}
    },
  }
  const services: Record<string, unknown> = { ...options.services }
  const ctx = {
    get(name: string): unknown {
      return name === 'webServer' ? webServer : services[name]
    },
  }
  const unregister = registerAgyWebRoutes({
    ctx,
    config: {},
    pool: {
      probeBinary: async () => ({ installed: false, path: null, version: null, versionWarning: null }),
      getCachedModels: () => [],
    },
    defaultsTracker: {
      getDshDefault: () => null,
      getAgyDefault: () => null,
      record: () => { throw new Error("defaults must not be recorded from a route") },
    },
    ...options.deps,
  } as never)
  assert.equal(typeof handler, "function")
  return {
    unregister,
    invoke: async (method: string, url: string, peer?: Peer, body?: unknown) => {
      const captured = makeResponse()
      await handler!(makeRequest(method, url, body), captured.res, peer)
      return captured
    },
    /** Drive the handler with a caller-built request and response pair. */
    invokeRaw: async (req: unknown, captured: unknown, peer?: Peer) => {
      await handler!(req, captured, peer)
    },
  }
}

const OWNER: Peer = { principal: { kind: 'owner' } }
const VIEWER: Peer = { principal: { kind: 'viewer' } }

test('denies every plugin endpoint without an owner Peer', async () => {
  const h = register()
  for (const peer of [undefined, VIEWER, { principal: { kind: "remote-access" } } as Peer]) {
    const status = await h.invoke('GET', '/api/agy-acp/status', peer)
    assert.equal(status.status, 403)
    assert.deepEqual(status.json(), { error: "Forbidden" })
    const engine = await h.invoke('POST', '/api/agy-acp/session-engine', peer, { sessionId: 's1', engine: 'dsh' })
    assert.equal(engine.status, 403)
    const auth = await h.invoke('GET', '/api/agy-acp/auth/status', peer)
    assert.equal(auth.status, 403)
  }
  const owner = await h.invoke('GET', '/api/agy-acp/status', OWNER)
  assert.equal(owner.status, 200)
  h.unregister()
})

test('status reads the live default selection without writing sticky state', async () => {
  const h = register({
    services: {
      agentDefaultModel: {
        currentSelection: () => ({ provider: 'deepseek', model: 'chat-pro', reasoningEffort: 'high' }),
      },
    },
  })
  const res = await h.invoke('GET', '/api/agy-acp/status', OWNER)
  assert.equal(res.status, 200)
  assert.deepEqual(res.json().defaultDshSelection, {
    provider: 'deepseek', model: 'chat-pro', reasoningEffort: 'high',
  })
  h.unregister()
})

test('status falls back to the sticky read, and ignores an agy default selection', async () => {
  const h = register({
    services: {
      agentDefaultModel: { currentSelection: () => ({ provider: 'agy-acp', model: 'gemini-3-pro' }) },
    },
    deps: {
      defaultsTracker: {
        getDshDefault: () => ({ provider: 'deepseek', model: 'basic' }),
        getAgyDefault: () => null,
        record: () => { throw new Error("defaults must not be recorded from a route") },
      },
    },
  })
  const res = await h.invoke('GET', '/api/agy-acp/status', OWNER)
  assert.deepEqual(res.json().defaultDshSelection, { provider: 'deepseek', model: 'basic' })
  h.unregister()
})

test('fails closed when the session lookup is not wired', async () => {
  const h = register()
  const transcript = '/api/agy-acp/workbench/transcript?sessionId=s1&convId=' + OWN_CONV
  const artifact = '/api/agy-acp/workbench/artifact?sessionId=s1&convId=' + OWN_CONV + '&file=a.png'
  for (const route of [
    ['GET', '/api/agy-acp/workbench?sessionId=s1'],
    ['GET', transcript],
    ['GET', artifact],
    ['GET', '/api/agy-acp/telemetry?sessionId=s1'],
    ['GET', '/api/agy-acp/session-options?sessionId=s1'],
  ] as const) {
    const res = await h.invoke(route[0], route[1], OWNER)
    assert.equal(res.status, 503, route[1])
  }
  const engine = await h.invoke('POST', '/api/agy-acp/session-engine', OWNER, { sessionId: 's1', engine: 'dsh' })
  assert.equal(engine.status, 503)
  h.unregister()
})

test('validates engine input strictly before any callback runs', async () => {
  const calls: unknown[] = []
  const h = register({
    deps: {
      authorizeSession: async () => { calls.push("authorize"); return true },
      changeSessionEngine: async () => { calls.push("change"); return { status: 200 } },
    },
  })
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ sessionId: 's1' }, 'engine'],
    [{ sessionId: 's1', engine: 'acp' }, 'engine'],
    [{ sessionId: 's1', engine: 'dsh', model: '  ' }, 'model'],
    [{ sessionId: 's1', engine: 'dsh', model: 42 }, 'model'],
    [{ sessionId: 's1', engine: 'agy-acp', provider: 'deepseek' }, 'provider'],
    [{ sessionId: 's1', engine: 'dsh', provider: 'agy-acp' }, 'provider'],
    [{ sessionId: 's1', engine: 'dsh', reasoningEffort: '   ' }, 'reasoningEffort'],
    [{ engine: 'dsh' }, 'sessionId'],
    [{ sessionId: 'x'.repeat(300), engine: 'dsh' }, 'sessionId'],
  ]
  for (const [body, field] of cases) {
    const res = await h.invoke('POST', '/api/agy-acp/session-engine', OWNER, body)
    assert.equal(res.status, 400, JSON.stringify(body))
    assert.match(String(res.json().error), new RegExp(field, "i"))
  }
  assert.deepEqual(calls, [])
  h.unregister()
})

test('engine change delegates validated input to Host wiring only', async () => {
  const authorized: string[] = []
  const changes: Array<[string, Record<string, unknown>]> = []
  const h = register({
    deps: {
      authorizeSession: async (id: string) => { authorized.push(id); return true },
      changeSessionEngine: async (id: string, input: Record<string, unknown>) => {
        changes.push([id, input])
        return { status: 200 }
      },
    },
    services: {
      agents: { get: () => { throw new Error("engine route must not read the agent registry") } },
    },
  })
  const agy = await h.invoke('POST', '/api/agy-acp/session-engine', OWNER, {
    sessionId: 's1', engine: 'agy-acp', model: 'gemini-3-pro', reasoningEffort: 'high',
  })
  assert.equal(agy.status, 200)
  assert.deepEqual(agy.json(), {
    ok: true, sessionId: 's1', engine: 'agy-acp', model: 'gemini-3-pro', reasoningEffort: 'high',
  })
  const dsh = await h.invoke('POST', '/api/agy-acp/session-engine', OWNER, {
    sessionId: 's2', engine: 'dsh', model: 'chat-pro', provider: 'deepseek',
  })
  assert.equal(dsh.status, 200)
  assert.deepEqual(authorized, ["s1", "s2"])
  assert.deepEqual(changes, [
    ['s1', { engine: 'agy-acp', model: 'gemini-3-pro', reasoningEffort: 'high' }],
    ['s2', { engine: 'dsh', model: 'chat-pro', provider: 'deepseek' }],
  ])
  h.unregister()
})

test('engine change fails closed when the session is not the owner\'s', async () => {
  let changed = 0
  const denied = register({
    deps: {
      authorizeSession: async () => false,
      changeSessionEngine: async () => { changed += 1; return { status: 200 } },
    },
  })
  const res = await denied.invoke('POST', '/api/agy-acp/session-engine', OWNER, { sessionId: 's1', engine: 'dsh' })
  assert.equal(res.status, 403)
  assert.deepEqual(res.json(), { error: "Forbidden session" })
  denied.unregister()

  const throwing = register({
    deps: {
      authorizeSession: async () => { throw new Error("lookup SECRET") },
      changeSessionEngine: async () => { changed += 1; return { status: 200 } },
    },
  })
  const failed = await throwing.invoke('POST', '/api/agy-acp/session-engine', OWNER, { sessionId: 's1', engine: 'dsh' })
  // An authorization outage is an outage, not a denial: never a 403.
  assert.equal(failed.status, 503)
  assert.deepEqual(failed.json(), { error: "Session authorization unavailable" })
  assert.equal(failed.raw.toString("utf8").includes("SECRET"), false)
  assert.equal(changed, 0)
  throwing.unregister()
})

test('an authorization failure is a 503 outage on read routes, a denial stays 403', async () => {
  const throwing = register({
    deps: { authorizeSession: async () => { throw new Error("lookup SECRET") } },
  })
  const read = await throwing.invoke('GET', '/api/agy-acp/session-options?sessionId=s1', OWNER)
  assert.equal(read.status, 503)
  assert.deepEqual(read.json(), { error: "Session authorization unavailable" })
  assert.equal(read.raw.toString("utf8").includes("SECRET"), false)
  throwing.unregister()

  const denied = register({ deps: { authorizeSession: async () => false } })
  const refusal = await denied.invoke('GET', '/api/agy-acp/session-options?sessionId=s1', OWNER)
  assert.equal(refusal.status, 403)
  assert.deepEqual(refusal.json(), { error: "Forbidden session" })
  denied.unregister()
})

test('an unexpected POST failure answers the same fixed 503, never the error text', async () => {
  const h = register({
    deps: {
      authorizeSession: async () => true,
      isSessionLocked: () => { throw new Error("lock SECRET") },
    },
  })
  // An escaped throw would reach the pinned WebServer last resort and surface as
  // an empty 400, with the wiring's message only in the log.
  const res = await h.invoke('POST', '/api/agy-acp/session-options', OWNER, { sessionId: 's1', cordisEnabled: true })
  assert.equal(res.status, 503)
  assert.deepEqual(res.json(), { error: "Endpoint temporarily unavailable" })
  assert.equal(res.raw.toString("utf8").includes("SECRET"), false)
  h.unregister()
})

test('an unparseable request URL stays inside the guarded dispatch', async () => {
  const h = register({ deps: { authorizeSession: async () => true } })
  // Parsing runs inside the guard: a hostile target answers the fixed 503
  // instead of rejecting the handler promise.
  const res = await h.invoke('GET', 'http://[', OWNER)
  assert.equal(res.status, 503)
  assert.deepEqual(res.json(), { error: "Endpoint temporarily unavailable" })
  h.unregister()
})

test('a failure after the headers were sent destroys the response instead of returning silently', async () => {
  const h = register({ deps: { brainReader: workbenchReader(), authorizeSession: async () => true } })
  const captured = makeResponse({ failOnEnd: true })
  await h.invokeRaw(
    makeRequest('GET', '/api/agy-acp/workbench/artifact?sessionId=s1&convId=' + OWN_CONV + '&file=a.png'),
    captured.res,
    OWNER,
  )
  // The artifact headers and the first write already left, so a clean error body
  // is impossible: destroy the socket instead of leaving a half-written reply.
  assert.equal(captured.destroyed, true)
  assert.equal(captured.raw.length, 0)
  h.unregister()
})

test('an unexpected GET failure answers a fixed 503, never the error text', async () => {
  const h = register({
    deps: {
      authorizeSession: async () => true,
      brainReader: {
        getWorkbenchSnapshot: () => { throw new Error("brain SECRET") },
        getTranscript: () => [],
        readArtifactFile: () => null,
        ownsConversation: () => true,
      },
    },
  })
  const res = await h.invoke('GET', '/api/agy-acp/workbench?sessionId=s1', OWNER)
  assert.equal(res.status, 503)
  assert.deepEqual(res.json(), { error: "Endpoint temporarily unavailable" })
  assert.equal(res.raw.toString("utf8").includes("SECRET"), false)
  h.unregister()
})

test('the engine reply passes the wiring applied verdict through only when present', async () => {
  const applied = register({
    deps: {
      authorizeSession: async () => true,
      changeSessionEngine: async () => ({ status: 200, applied: 'deferred' }),
    },
  })
  const deferred = await applied.invoke('POST', '/api/agy-acp/session-engine', OWNER, { sessionId: 's1', engine: 'agy-acp' })
  assert.equal(deferred.status, 200)
  assert.equal(deferred.json().applied, 'deferred')
  applied.unregister()

  const plain = register({
    deps: { authorizeSession: async () => true, changeSessionEngine: async () => ({ status: 200 }) },
  })
  const absent = await plain.invoke('POST', '/api/agy-acp/session-engine', OWNER, { sessionId: 's1', engine: 'dsh' })
  assert.equal(absent.status, 200)
  assert.equal('applied' in absent.json(), false)
  plain.unregister()
})

test('config writes echo the configured flags in the response and in status', async () => {
  const flags = { turboAutoApprove: false, hideHeroPresetInAgy: true }
  const config = {
    turboAutoApprove: { get: () => flags.turboAutoApprove, set: (value: boolean) => { flags.turboAutoApprove = value } },
    hideHeroPresetInAgy: { get: () => flags.hideHeroPresetInAgy, set: (value: boolean) => { flags.hideHeroPresetInAgy = value } },
  }
  const h = register({ deps: { config } })
  const saved = await h.invoke('POST', '/api/agy-acp/config', OWNER, { turboAutoApprove: true, hideHeroPresetInAgy: false })
  assert.equal(saved.status, 200)
  assert.equal(saved.json().turboAutoApprove, true)
  assert.equal(saved.json().hideHeroPresetInAgy, false)
  const st = await h.invoke('GET', '/api/agy-acp/status', OWNER)
  assert.equal(st.status, 200)
  assert.equal(st.json().turboAutoApprove, true)
  assert.equal(st.json().hideHeroPresetInAgy, false)
  // Theme settings are served by the theme engine entry, never from the main status.
  assert.equal('themeConfig' in st.json(), false)
  assert.equal('staticVisualMode' in st.json(), false)
  assert.equal('themesEnabled' in st.json(), false)
  h.unregister()
})

test('theme payloads on the main config entry are delegated, or refused while the engine is off', async () => {
  const payload = { staticVisualMode: true, heroTitle: ' Studio ', heroBadge: 'PRO' }

  // A disabled theme engine is an explicit refusal, never a silent main-entry write.
  const off = register({ deps: { config: {} } })
  const refused = await off.invoke('POST', '/api/agy-acp/config', OWNER, payload)
  assert.equal(refused.status, 409)
  assert.deepEqual(refused.json(), { error: 'Theme engine is disabled' })
  off.unregister()

  const snapshot = {
    dshTheme: 'dsh-native',
    agyTheme: 'gemini-optical',
    activeTheme: 'dsh-native',
    agyAutoTheme: 'gemini-optical',
    agyAutoLink: true,
    manualOverride: false,
    staticVisualMode: true,
    heroAsciiEnabled: true,
    heroAsciiLayout: 'twins-diagonal',
    heroAsciiColorMode: 'mono-tint',
    heroAsciiCellSize: 10,
    heroTitle: 'Studio',
    heroBadge: 'PRO',
  }
  const forwarded: Array<Record<string, unknown>> = []
  const release = registerThemesActivation({
    snapshot: () => snapshot,
    write: async (body) => {
      forwarded.push(body)
      return { status: 200, snapshot }
    },
  })
  try {
    const h = register({ deps: { config: {} } })
    const saved = await h.invoke('POST', '/api/agy-acp/config', OWNER, payload)
    assert.equal(saved.status, 200)
    // The main entry forwards the payload untouched: the engine owns its validation.
    assert.deepEqual(forwarded, [payload])
    // The reply is the flat theme snapshot the engine wrote, not the main config.
    assert.equal('enabled' in saved.json(), false)
    assert.equal('themeConfig' in saved.json(), false)
    assert.equal(saved.json().staticVisualMode, true)
    assert.equal(saved.json().heroTitle, 'Studio')
    h.unregister()
  } finally {
    release()
  }

  // A refusal coming back from the engine keeps its status and message.
  const rejecting = registerThemesActivation({
    snapshot: () => snapshot,
    write: async () => ({ status: 400, error: 'Invalid heroAsciiCellSize' }),
  })
  try {
    const h = register({ deps: { config: {} } })
    const refusedByEngine = await h.invoke('POST', '/api/agy-acp/config', OWNER, { heroAsciiCellSize: 9 })
    assert.equal(refusedByEngine.status, 400)
    assert.deepEqual(refusedByEngine.json(), { error: 'Invalid heroAsciiCellSize' })
    h.unregister()
  } finally {
    rejecting()
  }
})

test('the main config entry refuses a mixed theme payload instead of writing it', async () => {
  const flags = { turboAutoApprove: false }
  const config = {
    turboAutoApprove: { get: () => flags.turboAutoApprove, set: (value: boolean) => { flags.turboAutoApprove = value } },
  }
  const h = register({ deps: { config } })
  const mixed = await h.invoke('POST', '/api/agy-acp/config', OWNER, { staticVisualMode: true, turboAutoApprove: true })
  assert.equal(mixed.status, 400)
  assert.deepEqual(mixed.json(), { error: 'Theme settings are owned by the theme engine' })
  // Nothing of the payload reached the main entry's own setters.
  assert.equal(flags.turboAutoApprove, false)
  h.unregister()
})

test('engine failures map to public statuses and sanitized errors', async () => {
  const locked = register({
    deps: {
      authorizeSession: async () => true,
      changeSessionEngine: async () => ({ status: 409, error: "Session engine is locked after Turn 1." }),
    },
  })
  const conflict = await locked.invoke('POST', '/api/agy-acp/session-engine', OWNER, { sessionId: 's1', engine: 'agy-acp' })
  assert.equal(conflict.status, 409)
  assert.deepEqual(conflict.json(), { error: "Session engine is locked after Turn 1." })
  locked.unregister()

  const odd = register({
    deps: { authorizeSession: async () => true, changeSessionEngine: async () => ({ status: 418 }) },
  })
  const unsupported = await odd.invoke('POST', '/api/agy-acp/session-engine', OWNER, { sessionId: 's1', engine: 'dsh' })
  assert.equal(unsupported.status, 503)
  assert.deepEqual(unsupported.json(), { error: "Engine change rejected" })
  odd.unregister()

  const boom = register({
    deps: {
      authorizeSession: async () => true,
      changeSessionEngine: async () => { throw new Error("ACP SECRET") },
    },
  })
  const crashed = await boom.invoke('POST', '/api/agy-acp/session-engine', OWNER, { sessionId: 's1', engine: 'dsh' })
  assert.equal(crashed.status, 503)
  assert.equal(crashed.raw.toString("utf8").includes("SECRET"), false)
  boom.unregister()
})

/** Conversation ids accepted by the brain reader's id grammar (hex digits and dashes). */
const OWN_CONV = '0a1b2c3d-0000-4000-8000-000000000001'
const OTHER_CONV = '0a1b2c3d-0000-4000-8000-000000000002'

function workbenchReader() {
  return {
    getWorkbenchSnapshot: (sessionId: string) => ({
      sessionId, acpSessionId: 'acp-1', coordinatorConversationId: null, mode: 'idle',
      swarmTitle: 'Swarm', plan: null, members: [], board: [], subagents: [], updatedAt: 1,
    }),
    getTranscript: (convId: string) => [{ type: "user", text: "hi", convId }],
    readArtifactFile: (convId: string, file: string) => {
      if (file.startsWith("/") || file.includes("..") || file.includes("\\") || file.includes("%")) return "forbidden"
      if (file === "a.svg") return { buffer: Buffer.from("<svg onload=alert(1)></svg>"), mimeType: "image/svg+xml", filename: "a.svg" }
      if (file === "a.png") return { buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]), mimeType: "image/png", filename: "a.png" }
      return null
    },
    ownsConversation: (sessionId: string, convId: string) => sessionId === 's1' && convId === OWN_CONV,
  }
}

test('workbench reads require session authorization and conversation binding', async () => {
  const reader = workbenchReader()
  const denied = register({ deps: { brainReader: reader, authorizeSession: async () => false } })
  assert.equal((await denied.invoke('GET', '/api/agy-acp/workbench?sessionId=s1', OWNER)).status, 403)
  denied.unregister()

  const h = register({ deps: { brainReader: reader, authorizeSession: async () => true } })
  assert.equal((await h.invoke('GET', '/api/agy-acp/workbench', OWNER)).status, 400)
  const snapshot = await h.invoke('GET', '/api/agy-acp/workbench?sessionId=s1', OWNER)
  assert.equal(snapshot.status, 200)
  assert.equal(snapshot.json().swarmTitle, "Swarm")
  assert.equal((await h.invoke('GET', '/api/agy-acp/workbench/transcript?convId=' + OWN_CONV, OWNER)).status, 400)
  const foreign = await h.invoke('GET', '/api/agy-acp/workbench/transcript?sessionId=s1&convId=' + OTHER_CONV, OWNER)
  assert.equal(foreign.status, 403)
  assert.deepEqual(foreign.json(), { error: "Forbidden conversation" })
  const own = await h.invoke('GET', '/api/agy-acp/workbench/transcript?sessionId=s1&convId=' + OWN_CONV, OWNER)
  assert.equal(own.status, 200)
  assert.equal(own.json().entries.length, 1)
  h.unregister()
})

test('an unbound brain reader fails closed instead of serving transcripts', async () => {
  const h = register({
    deps: {
      brainReader: { getTranscript: () => [{ type: "user", text: "hi" }] },
      authorizeSession: async () => true,
    },
  })
  const res = await h.invoke('GET', '/api/agy-acp/workbench/transcript?sessionId=s1&convId=' + OWN_CONV, OWNER)
  assert.equal(res.status, 403)
  assert.deepEqual(res.json(), { error: "Forbidden conversation" })
  h.unregister()
})

test('artifact reads reject SVG, honor ownership, and set defensive headers', async () => {
  const h = register({ deps: { brainReader: workbenchReader(), authorizeSession: async () => true } })
  const svg = await h.invoke('GET', '/api/agy-acp/workbench/artifact?sessionId=s1&convId=' + OWN_CONV + '&file=a.svg', OWNER)
  assert.equal(svg.status, 403)
  assert.deepEqual(svg.json(), { error: "Forbidden artifact type" })
  assert.equal(svg.raw.toString("utf8").includes("onload"), false)
  const traversal = await h.invoke('GET', '/api/agy-acp/workbench/artifact?sessionId=s1&convId=' + OWN_CONV + '&file=../x.png', OWNER)
  assert.equal(traversal.status, 403)
  const foreign = await h.invoke('GET', '/api/agy-acp/workbench/artifact?sessionId=s1&convId=' + OTHER_CONV + '&file=a.png', OWNER)
  assert.equal(foreign.status, 403)
  const png = await h.invoke('GET', '/api/agy-acp/workbench/artifact?sessionId=s1&convId=' + OWN_CONV + '&file=a.png', OWNER)
  assert.equal(png.status, 200)
  assert.equal(png.headers["content-type"], "image/png")
  assert.equal(png.headers["x-content-type-options"], "nosniff")
  assert.match(png.headers["content-security-policy"] ?? "", /sandbox/)
  assert.equal(png.raw.length, 4)
  h.unregister()
})

test('auth routes sanitize thrown failures', async () => {
  const authManager = {
    getStatus: async () => { throw new Error("access_token=SECRET") },
    startLogin: async () => ({ signedIn: false, loginState: "pending" }),
    submitCallbackUrl: async () => { throw new Error("refresh_token=SECRET") },
    logout: async () => { throw new Error("refresh_token=SECRET") },
  }
  const h = register({ deps: { authManager } })
  const status = await h.invoke('GET', '/api/agy-acp/auth/status', OWNER)
  assert.equal(status.status, 502)
  assert.deepEqual(status.json(), { error: "Auth status unavailable" })
  assert.equal(status.raw.toString("utf8").includes("SECRET"), false)
  const login = await h.invoke('POST', '/api/agy-acp/auth/login', OWNER)
  assert.equal(login.status, 200)
  const callback = await h.invoke('POST', '/api/agy-acp/auth/callback', OWNER, { code: 'abc' })
  assert.equal(callback.status, 502)
  assert.deepEqual(callback.json(), { error: "Failed to complete OAuth callback" })
  assert.equal(callback.raw.toString("utf8").includes("SECRET"), false)
  const missing = await h.invoke('POST', '/api/agy-acp/auth/callback', OWNER, {})
  assert.equal(missing.status, 400)
  const logout = await h.invoke('POST', '/api/agy-acp/auth/logout', OWNER)
  assert.equal(logout.status, 500)
  assert.deepEqual(logout.json(), { error: "Logout failed" })
  assert.equal(logout.raw.toString("utf8").includes("SECRET"), false)
  h.unregister()
})

test('session option routes authorize before any mutation', async () => {
  const denied = register({ deps: { authorizeSession: async () => false } })
  assert.equal((await denied.invoke('GET', '/api/agy-acp/session-options?sessionId=s1', OWNER)).status, 403)
  const rejected = await denied.invoke('POST', '/api/agy-acp/session-options', OWNER, { sessionId: 's1', cordisEnabled: true })
  assert.equal(rejected.status, 403)
  denied.unregister()

  const locked = register({
    deps: { authorizeSession: async () => true, isSessionLocked: () => true, config: {} },
  })
  const conflict = await locked.invoke('POST', '/api/agy-acp/session-options', OWNER, { sessionId: 'lock-1', cordisEnabled: true })
  assert.equal(conflict.status, 409)
  locked.unregister()

  const overrides = new Map<string, boolean>()
  const disposeBridge = registerBridgeRuntime({
    describeTools: () => [],
    callTool: async () => ({ content: [], isError: false }),
    assembleContext: async () => ({ sections: [], exemptRuntimePrefixes: [], exemptCompactionMarkers: [] }),
    getExemptRuntimePrefixes: () => [],
    getExemptCompactionMarkers: () => [],
    getUnwrapToolNames: () => new Set(),
    getCordisDefaultEnabled: () => false,
    isSessionCordisEnabled: (id) => (id ? overrides.get(id) ?? false : false),
    setSessionCordisEnabled: (id, enabled) => { overrides.set(id, enabled) },
    clearSession: (id) => { overrides.delete(id) },
  })
  const open = register({ deps: { authorizeSession: async () => true, isSessionLocked: () => false } })
  try {
    const saved = await open.invoke('POST', '/api/agy-acp/session-options', OWNER, { sessionId: 'routes-auth-unlocked', cordisEnabled: true })
    assert.equal(saved.status, 200)
    assert.equal(overrides.get('routes-auth-unlocked'), true)
    const read = await open.invoke('GET', '/api/agy-acp/session-options?sessionId=routes-auth-unlocked', OWNER)
    assert.equal(read.status, 200)
    assert.equal(read.json().sessionId, 'routes-auth-unlocked')
    assert.equal(read.json().cordisEnabled, true)
  } finally {
    open.unregister()
    disposeBridge()
  }
})

test('telemetry reads require an authorized session', async () => {
  const h = register({ deps: { authorizeSession: async () => true } })
  const res = await h.invoke('GET', '/api/agy-acp/telemetry?sessionId=s1', OWNER)
  assert.equal(res.status, 200)
  const missing = await h.invoke('GET', '/api/agy-acp/telemetry', OWNER)
  assert.equal(missing.status, 400)
  h.unregister()
})

test('the exported auth handler denies on its own without an owner peer', async () => {
  const pathname = '/api/agy-acp/auth/status'
  const url = new URL("http://localhost" + pathname)
  const deps = { ctx: {}, config: {} } as never

  const denied = makeResponse()
  const handled = await handleAgyAuthRoutes(
    makeRequest("GET", pathname) as never,
    denied.res as never,
    pathname,
    url,
    deps,
  )
  assert.equal(handled, true)
  assert.equal(denied.status, 403)
  assert.deepEqual(denied.json(), { error: "Forbidden" })

  const admitted = makeResponse()
  await handleAgyAuthRoutes(
    makeRequest("GET", pathname) as never,
    admitted.res as never,
    pathname,
    url,
    deps,
    OWNER,
  )
  assert.equal(admitted.status, 200)
  assert.equal(admitted.json().signedIn, false)
})

test('config POST persists via root getConfigEntry even when scoped ctx.fiber.entry is absent', async () => {
  const rootEntry = { id: 'agy-acp', options: { name: '@xiaoxia/dsh-agy-acp' } }
  const edits: Array<{ entry: unknown; next: Record<string, unknown> }> = []
  const configEditor = {
    async edit(entry: unknown, fn: (current: Record<string, unknown>) => Record<string, unknown>) {
      const next = fn({ turboAutoApprove: false })
      edits.push({ entry, next })
    },
  }
  const h = register({
    services: { configEditor },
    deps: {
      getConfigEntry: () => rootEntry,
      config: {
        turboAutoApprove: { get: () => true, set: () => { throw new Error('should persist via configEditor') } },
      },
    },
  })
  const res = await h.invoke('POST', '/api/agy-acp/config', OWNER, { turboAutoApprove: true })
  assert.equal(res.status, 200)
  assert.equal(edits.length, 1)
  assert.equal(edits[0]!.entry, rootEntry)
  assert.equal(edits[0]!.next.turboAutoApprove, true)
  h.unregister()
})
