/** Registers `/api/agy-acp/*` HTTP routes on DSH `webServer`. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import {
  AGY_PROVIDER_ID,
  API_COMMANDS_PATH,
  API_CONFIG_PATH,
  API_PREFIX,
  API_SESSION_ENGINE_PATH,
  API_SESSION_OPTIONS_PATH,
  API_STATUS_PATH,
  API_WORKBENCH_ARTIFACT_PATH,
  API_WORKBENCH_PATH,
  API_WORKBENCH_TRANSCRIPT_PATH,
} from '../../shared/constants.js'
import type {
  AgyCommandsSnapshot,
  AgyConfigSnapshot,
  AgyStatusResponse,
  AgyThemesConfigSnapshot,
  ModelRouteRef,
  SessionOptionsResponse,
  UpdateAgyConfigRequest,
  UpdateSessionOptionsRequest,
} from '../../shared/contracts.js'
import {
  getAcpSessionAvailableModes,
  getAcpSessionMode,
  getLatestAcpCommands,
} from '../acp/agent-link.js'
import { getOptionalService } from '../service-lookup.js'
import {
  getSubmodulesStatus,
  isSessionCordisEnabled,
  setSessionCordisEnabled,
} from '../submodules/registry.js'
import { readSessionAgyTelemetry } from '../telemetry/projection.js'
import { hasThemesConfigKey, isThemesOnlyPayload } from '../themes-config.js'
import { isThemesPluginEnabled, writeThemesConfig } from '../theme-state.js'
import { isValidConvId } from '../workbench/brain-reader.js'
import { handleAgyAuthRoutes } from './auth-routes.js'
import {
  API_TELEMETRY_PATH,
  MAX_ACCOUNT_REMARK_LEN,
  emptyWorkbenchSnapshot,
  fallbackAuthStatus,
  CONFIG_ENUM_VALIDATORS,
  isOwnerPeer,
  readBoundedToken,
  readConfigSnapshot,
  readJsonRecord,
  readSessionId,
  readSharedConfigFields,
  resolveFallbackDshSelection,
  sanitizeMessage,
  sendJson,
  type ApiRouteDeps,
  type SessionEngineInput,
  type SessionEngineResult,
  type WebRoutePeer,
} from './helpers.js'
export type { ApiRouteDeps } from './helpers.js'

export type WebRouteDeps = ApiRouteDeps & {
  readonly getConfigEntry?: () => unknown
}

/** Longest accepted artifact path inside one conversation directory. */
const MAX_ARTIFACT_FILE_LEN = 512
const BOOLEAN_FIELDS = [
  'soulMemoryEnabled', 'cordisDefaultEnabled', 'presentEnabled',
  'forwardWorkspaceInstructions', 'turboAutoApprove', 'hideHeroPresetInAgy',
  'filterSidebarByEngine',
] as const
const STRING_FIELDS = [
  { key: 'accountRemark', maxLen: MAX_ACCOUNT_REMARK_LEN },
] as const
const CONFIG_SETTER_KEYS = [
  ...BOOLEAN_FIELDS, 'acpPermissionMode', 'accountRemark',
] as const

/** Whether `value` is one of the failure statuses the wiring may report. */
function isEngineFailureStatus(value: unknown): value is 400 | 404 | 409 | 503 {
  return value === 400 || value === 404 || value === 409 || value === 503
}

/** Validated engine change, or the public 400 reason it was refused. */
function readEngineInput(body: Record<string, unknown>): { input?: SessionEngineInput; error?: string } {
  const engine = body.engine
  if (engine !== AGY_PROVIDER_ID && engine !== 'dsh') return { error: 'Invalid engine' }

  const model = body.model === undefined ? undefined : readBoundedToken(body.model)
  if (body.model !== undefined && model === undefined) return { error: 'Invalid model' }
  const provider = body.provider === undefined ? undefined : readBoundedToken(body.provider)
  if (body.provider !== undefined && provider === undefined) return { error: 'Invalid provider' }
  const providerFitsEngine = engine === AGY_PROVIDER_ID
    ? provider === undefined || provider === AGY_PROVIDER_ID
    : provider !== AGY_PROVIDER_ID
  if (!providerFitsEngine) return { error: 'Invalid provider for engine' }

  let reasoningEffort: string | null | undefined
  if (body.reasoningEffort === null) reasoningEffort = null
  else if (body.reasoningEffort !== undefined) {
    const effort = readBoundedToken(body.reasoningEffort)
    if (effort === undefined) return { error: 'Invalid reasoningEffort' }
    reasoningEffort = effort
  }

  return {
    input: {
      engine,
      ...(model ? { model } : {}),
      ...(provider ? { provider } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    },
  }
}

/**
 * Authoritative session admission. Fails closed: a missing callback answers
 * 503, a thrown lookup answers 503 (an outage is not a denial), a genuine
 * non-owner answers 403, and only a literal `true` admits.
 */
async function requireSessionAccess(
  res: ServerResponse,
  deps: WebRouteDeps,
  sessionId: string,
): Promise<boolean> {
  const authorize = deps.authorizeSession
  if (typeof authorize !== 'function') {
    sendJson(res, 503, { error: 'Session authorization unavailable' })
    return false
  }
  let allowed: boolean
  try {
    allowed = (await authorize(sessionId)) === true
  } catch (err) {
    deps.ctx.logger?.warn?.('dsh-agy-acp: authorizeSession failed:', err)
    sendJson(res, 503, { error: 'Session authorization unavailable' })
    return false
  }
  if (!allowed) sendJson(res, 403, { error: 'Forbidden session' })
  return allowed
}

/** Brain reader that may additionally bind a conversation to its owning session. */
type ConversationOwnership = {
  ownsConversation?(sessionId: string, convId: string): boolean | Promise<boolean>
}

/**
 * Conversation binding for workbench transcripts and artifacts. Fails closed:
 * an absent reader answers 404, a missing or throwing binding answers 403.
 */
async function requireConversationOwnership(
  res: ServerResponse,
  deps: WebRouteDeps,
  sessionId: string,
  convId: string,
): Promise<boolean> {
  const reader = deps.brainReader as ConversationOwnership | undefined
  if (!reader) {
    sendJson(res, 404, { error: 'Workbench reader unavailable' })
    return false
  }
  const owns = reader.ownsConversation
  let allowed = false
  if (typeof owns === 'function') {
    try {
      allowed = (await owns.call(reader, sessionId, convId)) === true
    } catch {
      allowed = false
    }
  }
  if (!allowed) sendJson(res, 403, { error: 'Forbidden conversation' })
  return allowed
}

/**
 * Read-only default DSH model for the status payload: the live
 * `agentDefaultModel` selection when this Host provides one.
 */
function readAgentDefaultSelection(deps: WebRouteDeps): ModelRouteRef | null {
  const svc = getOptionalService<{
    currentSelection?: () => { provider?: unknown; model?: unknown; reasoningEffort?: unknown } | undefined
  }>(deps.ctx, 'agentDefaultModel')
  let selection: { provider?: unknown; model?: unknown; reasoningEffort?: unknown } | undefined
  try {
    selection = svc?.currentSelection?.()
  } catch {
    selection = undefined
  }
  const provider = typeof selection?.provider === 'string' ? selection.provider : ''
  const model = typeof selection?.model === 'string' ? selection.model : ''
  if (!provider || !model || provider === AGY_PROVIDER_ID) return null
  const effort = typeof selection?.reasoningEffort === 'string' ? selection.reasoningEffort : ''
  return { provider, model, ...(effort ? { reasoningEffort: effort } : {}) }
}

async function handleSessionEnginePost(req: IncomingMessage, res: ServerResponse, deps: WebRouteDeps): Promise<void> {
  const body = await readJsonRecord(req, res)
  if (!body) return
  const sessionId = readSessionId(body.sessionId)
  if (!sessionId) return sendJson(res, 400, { error: 'Missing sessionId' })
  const parsed = readEngineInput(body)
  if (!parsed.input) return sendJson(res, 400, { error: parsed.error ?? 'Invalid engine request' })

  const change = deps.changeSessionEngine
  if (typeof change !== 'function') return sendJson(res, 503, { error: 'Engine change unavailable' })
  if (!(await requireSessionAccess(res, deps, sessionId))) return

  const input = parsed.input
  let result: SessionEngineResult | undefined
  try {
    result = await change(sessionId, input)
  } catch (err) {
    deps.ctx.logger?.warn?.('dsh-agy-acp: changeSessionEngine failed:', err)
  }
  if (result?.status !== 200) {
    const status = isEngineFailureStatus(result?.status) ? result.status : 503
    return sendJson(res, status, { error: sanitizeMessage(result?.error, 'Engine change rejected') })
  }
  // Whether the change reached a live peer is the wiring's verdict, never the route's.
  const applied = result.applied
  sendJson(res, 200, {
    ok: true,
    sessionId,
    engine: input.engine,
    ...(input.model ? { model: input.model } : {}),
    ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
    ...(applied === 'live' || applied === 'deferred' ? { applied } : {}),
  })
}

/**
 * Hand a pure-theme payload to the theme engine, which owns the keys, their
 * validation, the composer settings' row, and the durable write. A disabled
 * engine rejects the request instead of reporting a change it cannot persist.
 */
async function handleThemeConfigCompat(
  res: ServerResponse,
  payload: Record<string, unknown>,
): Promise<void> {
  if (!isThemesPluginEnabled()) return sendJson(res, 409, { error: 'Theme engine is disabled' })
  const result = await writeThemesConfig(payload)
  if (result.status !== 200 || !result.snapshot) {
    return sendJson(res, result.status, { error: sanitizeMessage(result.error, 'Failed to persist theme config') })
  }
  const body: AgyThemesConfigSnapshot = { ...result.snapshot }
  sendJson(res, 200, body)
}

async function handleConfigPost(req: IncomingMessage, res: ServerResponse, deps: WebRouteDeps): Promise<void> {
  const rawBody = await readJsonRecord(req, res)
  if (!rawBody) return
  // Compatibility address for clients built before the split: a payload of theme
  // keys and nothing else belongs to the theme entry end to end.
  if (isThemesOnlyPayload(rawBody)) return handleThemeConfigCompat(res, rawBody)
  // The main entry keeps no theme field, no theme validation, and no theme write path.
  if (hasThemesConfigKey(rawBody)) {
    return sendJson(res, 400, { error: 'Theme settings are owned by the theme engine' })
  }

  const payload = rawBody as UpdateAgyConfigRequest
  const nextPatch: Record<string, unknown> = {}
  for (const [key, check] of CONFIG_ENUM_VALIDATORS) {
    const val = payload[key]
    if (val === undefined) continue
    if (!check(val)) return sendJson(res, 400, { error: `Invalid ${key}` })
    nextPatch[key] = val
  }
  for (const field of BOOLEAN_FIELDS) {
    const val = payload[field]
    if (val === undefined) continue
    if (typeof val !== 'boolean') return sendJson(res, 400, { error: `Invalid ${field}` })
    nextPatch[field] = val
  }
  for (const { key, maxLen } of STRING_FIELDS) {
    const val = payload[key]
    if (val === undefined) continue
    if (typeof val !== 'string' || val.trim().length > maxLen) return sendJson(res, 400, { error: `Invalid ${key}` })
    nextPatch[key] = val.trim()
  }

  const editor = getOptionalService<{
    edit(entry: unknown, fn: (c: Record<string, unknown>) => Record<string, unknown>): Promise<void>
  }>(deps.ctx, 'configEditor')
  const entry = deps.getConfigEntry?.() ?? deps.ctx.fiber?.entry
  if (editor && entry !== undefined) {
    try {
      await editor.edit(entry, (current) => ({ ...current, ...nextPatch }))
    } catch (err) {
      return sendJson(res, 500, { error: sanitizeMessage(err instanceof Error ? err.message : '', 'Failed to persist config') })
    }
  } else {
    for (const key of CONFIG_SETTER_KEYS) {
      if (nextPatch[key] !== undefined) {
        (deps.config[key] as { set?(value: unknown): void } | undefined)?.set?.(nextPatch[key])
      }
    }
  }
  sendJson(res, 200, readConfigSnapshot(deps))
}

/** One GET dispatch; its caller turns any unexpected failure into a fixed 503. */
async function dispatchGet(
  req: IncomingMessage,
  res: ServerResponse,
  deps: WebRouteDeps,
  url: URL,
  peer: WebRoutePeer | undefined,
): Promise<void> {
  const pathname = url.pathname
  if (pathname === API_STATUS_PATH) {
    const cfg = readConfigSnapshot(deps)
    const [bin, authStatus] = await Promise.all([
      deps.pool.probeBinary(),
      deps.authManager
        ? (typeof deps.authManager.getCachedStatus === 'function'
            ? Promise.resolve(deps.authManager.getCachedStatus())
            : deps.authManager.getStatus())
        : Promise.resolve(fallbackAuthStatus(cfg.accountRemark)),
    ])
    // Status is a read: the live default selection first, then the sticky
    // tracker, then catalog discovery — never a write or a cache update.
    const defaultDsh = readAgentDefaultSelection(deps)
      ?? deps.defaultsTracker.getDshDefault()
      ?? await resolveFallbackDshSelection(deps.ctx)
    const body: AgyStatusResponse = {
      agyInstalled: bin.installed,
      agyPath: bin.path,
      agyVersion: bin.version,
      versionWarning: bin.versionWarning,
      defaultDshSelection: defaultDsh,
      defaultAgySelection: deps.defaultsTracker.getAgyDefault(),
      availableAgyModels: deps.pool.getCachedModels(),
      // Theme and Hero copy settings are served by GET /api/agy-acp-themes/status.
      strictSingleModelLock: deps.config.strictSingleModelLock,
      ...readSharedConfigFields(deps),
      authStatus,
      submodules: getSubmodulesStatus(),
      agySessionIds: deps.listAgySessionIds ? [...deps.listAgySessionIds()] : [],
    }
    return sendJson(res, 200, body)
  }
  if (pathname === API_TELEMETRY_PATH) {
    const sessionId = readSessionId(url.searchParams.get('sessionId'))
    if (!sessionId) return sendJson(res, 400, { error: 'sessionId is required' })
    if (!(await requireSessionAccess(res, deps, sessionId))) return
    return sendJson(res, 200, await readSessionAgyTelemetry(sessionId, deps.ctx, deps.getTelemetryProjectionHandle?.()))
  }
  if (pathname === API_COMMANDS_PATH) {
    const rawSession = url.searchParams.get('sessionId')
    const sessionId = rawSession === null ? '' : readSessionId(rawSession)
    if (sessionId === undefined) return sendJson(res, 400, { error: 'Invalid sessionId' })
    if (sessionId && !(await requireSessionAccess(res, deps, sessionId))) return
    const acpSessionId = sessionId ? (deps.sessionStore?.get(sessionId)?.acpSessionId ?? null) : null
    const mode = acpSessionId
      ? getAcpSessionMode(acpSessionId)
      : sessionId && deps.getDesiredModeForSession
        ? deps.getDesiredModeForSession(sessionId)
        : (deps.config.acpPermissionMode?.get?.() ?? 'default')
    const body: AgyCommandsSnapshot = {
      sessionId,
      acpSessionId,
      commands: getLatestAcpCommands(acpSessionId ?? undefined),
      mode,
      availableModes: getAcpSessionAvailableModes(acpSessionId ?? undefined),
    }
    return sendJson(res, 200, body)
  }
  if (pathname === API_WORKBENCH_PATH) {
    const sessionId = readSessionId(url.searchParams.get('sessionId'))
    if (!sessionId) return sendJson(res, 400, { error: 'sessionId is required' })
    if (!(await requireSessionAccess(res, deps, sessionId))) return
    const acpSessionId = deps.sessionStore?.get(sessionId)?.acpSessionId ?? null
    return sendJson(res, 200, deps.brainReader ? await deps.brainReader.getWorkbenchSnapshot(sessionId) : emptyWorkbenchSnapshot(sessionId, acpSessionId))
  }
  if (pathname === API_WORKBENCH_TRANSCRIPT_PATH) {
    const sessionId = readSessionId(url.searchParams.get('sessionId'))
    if (!sessionId) return sendJson(res, 400, { error: 'sessionId is required' })
    const convId = url.searchParams.get('convId')?.trim() ?? ''
    if (!convId || !isValidConvId(convId)) return sendJson(res, 400, { error: 'Valid convId is required' })
    if (!(await requireSessionAccess(res, deps, sessionId))) return
    if (!(await requireConversationOwnership(res, deps, sessionId, convId))) return
    return sendJson(res, 200, { convId, entries: await deps.brainReader!.getTranscript(convId) })
  }
  if (pathname === API_WORKBENCH_ARTIFACT_PATH) {
    const sessionId = readSessionId(url.searchParams.get('sessionId'))
    if (!sessionId) return sendJson(res, 400, { error: 'sessionId is required' })
    const convId = url.searchParams.get('convId')?.trim() ?? ''
    const file = url.searchParams.get('file')?.trim() ?? ''
    if (!convId || !file) return sendJson(res, 400, { error: 'convId and file are required' })
    if (!isValidConvId(convId)) return sendJson(res, 400, { error: 'Valid convId is required' })
    if (file.length > MAX_ARTIFACT_FILE_LEN || /[\u0000-\u001f\u007f]/.test(file)) return sendJson(res, 400, { error: 'Invalid file' })
    if (!(await requireSessionAccess(res, deps, sessionId))) return
    if (!(await requireConversationOwnership(res, deps, sessionId, convId))) return
    const result = await deps.brainReader!.readArtifactFile(convId, file)
    if (result === 'forbidden') return sendJson(res, 403, { error: 'Forbidden artifact path' })
    if (result === null) return sendJson(res, 404, { error: 'Artifact not found' })
    // Brain artifacts are peer-supplied: never hand the browser active
    // content such as SVG, even behind the read guards above.
    if (result.mimeType === 'image/svg+xml' || result.filename.toLowerCase().endsWith('.svg')) {
      return sendJson(res, 403, { error: 'Forbidden artifact type' })
    }
    res.statusCode = 200
    res.setHeader('Content-Type', result.mimeType)
    res.setHeader('Cache-Control', 'private, max-age=60')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.end(result.buffer)
    return
  }
  if (pathname === API_SESSION_OPTIONS_PATH) {
    const sessionId = readSessionId(url.searchParams.get('sessionId'))
    if (!sessionId) return sendJson(res, 400, { error: 'sessionId is required' })
    if (!(await requireSessionAccess(res, deps, sessionId))) return
    const defaultEnabled = deps.config.cordisDefaultEnabled?.get?.() ?? false
    const body: SessionOptionsResponse = { sessionId, cordisEnabled: isSessionCordisEnabled(sessionId, defaultEnabled) }
    return sendJson(res, 200, body)
  }
  if (await handleAgyAuthRoutes(req, res, pathname, url, deps, peer)) return
  sendJson(res, 404, { error: 'Not found' })
}

/**
 * One request dispatch: URL parsing, every GET route, every POST route, and the
 * auth sub-routes. The caller owns the single failure fallback.
 */
async function dispatchRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: WebRouteDeps,
  peer: WebRoutePeer | undefined,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost')
  if (req.method === 'GET') return dispatchGet(req, res, deps, url, peer)
  const pathname = url.pathname
  if (req.method === 'POST' && pathname === API_SESSION_ENGINE_PATH) {
    return handleSessionEnginePost(req, res, deps)
  }
  if (req.method === 'POST' && pathname === API_CONFIG_PATH) {
    return handleConfigPost(req, res, deps)
  }
  if (req.method === 'POST' && pathname === API_SESSION_OPTIONS_PATH) {
    const rawBody = await readJsonRecord(req, res)
    if (!rawBody) return
    const payload = rawBody as Partial<UpdateSessionOptionsRequest>
    const sessionId = readSessionId(payload.sessionId)
    if (!sessionId) return sendJson(res, 400, { error: 'sessionId is required' })
    if (typeof payload.cordisEnabled !== 'boolean') return sendJson(res, 400, { error: 'Invalid cordisEnabled' })
    if (!(await requireSessionAccess(res, deps, sessionId))) return
    if (deps.isSessionLocked?.(sessionId)) {
      return sendJson(res, 409, { error: 'Session is locked after Turn 1; Cordis option cannot be changed.' })
    }
    setSessionCordisEnabled(sessionId, payload.cordisEnabled)
    const defaultEnabled = deps.config.cordisDefaultEnabled?.get?.() ?? false
    return sendJson(res, 200, { sessionId, cordisEnabled: isSessionCordisEnabled(sessionId, defaultEnabled) })
  }
  if (await handleAgyAuthRoutes(req, res, pathname, url, deps, peer)) return
  sendJson(res, 404, { error: 'Not found' })
}

export function registerAgyWebRoutes(deps: WebRouteDeps): () => void {
  const webServer = getOptionalService<Context['webServer']>(deps.ctx, 'webServer')
  if (!webServer) return () => {}

  return webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    auth: 'required',
    handler: async (req, res, peer?: WebRoutePeer) => {
      // Conservative admission for every plugin endpoint: the local owner only.
      // A missing Peer or any other Principal (remote access, viewer) is denied.
      if (!isOwnerPeer(peer)) return sendJson(res, 403, { error: 'Forbidden' })
      // One guarded dispatch for every method and URL: a request failure answers a
      // fixed 503 instead of the pinned WebServer last resort rewriting an escaping
      // throw into an empty 400. Parsing the URL is inside the guard on purpose.
      try {
        return await dispatchRequest(req, res, deps, peer)
      } catch (err) {
        deps.ctx.logger?.warn?.('dsh-agy-acp: route failed:', err)
        // A failure after the headers left cannot become a clean error body:
        // destroy the response rather than leave a half-written reply.
        if (res.headersSent) {
          if (!res.writableEnded) res.destroy()
          return
        }
        sendJson(res, 503, { error: 'Endpoint temporarily unavailable' })
      }
    },
  })
}
