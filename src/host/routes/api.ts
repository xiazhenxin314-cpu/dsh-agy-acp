/** Registers `/api/agy-acp/*` HTTP routes on DSH `webServer`. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import {
  AGY_ENGINE_EVENT_TYPE,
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
  SessionOptionsResponse,
  UpdateAgyConfigRequest,
  UpdateSessionOptionsRequest,
} from '../../shared/contracts.js'
import { familyOfProvider, type RuntimeFamily } from '../../shared/family.js'
import {
  getAcpSessionAvailableModes,
  getAcpSessionMode,
  getActiveAcpLink,
  getLatestAcpCommands,
  type AcpAgentLink,
} from '../acp/agent-link.js'
import type { AgyRuntimeProjectionState } from '../gate/projection.js'
import { getOptionalService } from '../service-lookup.js'
import {
  getSubmodulesStatus,
  isSessionCordisEnabled,
  setSessionCordisEnabled,
} from '../submodules/registry.js'
import { readSessionAgyTelemetry } from '../telemetry/projection.js'
import { isThemesPluginEnabled } from '../theme-state.js'
import { isValidConvId } from '../workbench/brain-reader.js'
import { handleAgyAuthRoutes } from './auth-routes.js'
import {
  API_TELEMETRY_PATH,
  MAX_ACCOUNT_REMARK_LEN,
  MAX_HERO_BADGE_LEN,
  MAX_HERO_TITLE_LEN,
  emptyWorkbenchSnapshot,
  fallbackAuthStatus,
  isAcpSessionMode,
  isPlainRecord,
  isThemePreset,
  readJsonBody,
  resolveFallbackDshSelection,
  sendJson,
  type ApiRouteDeps,
} from './helpers.js'
export type { ApiRouteDeps } from './helpers.js'

export type WebRouteDeps = ApiRouteDeps & {
  readonly getRuntimeProjectionHandle?: () => ProjectionHandle<AgyRuntimeProjectionState> | undefined
}

type SessionAgentLike = {
  session?: { append?(t: string, d: unknown, o?: { ignorable?: boolean }): unknown }
  model?: { current?(): { provider?: string } | undefined }
}

const THEME_FIELDS = ['dshTheme', 'agyTheme', 'activeTheme', 'agyAutoTheme'] as const
const BOOLEAN_FIELDS = [
  'agyAutoLink', 'manualOverride', 'soulMemoryEnabled', 'cordisDefaultEnabled',
  'presentEnabled', 'forwardWorkspaceInstructions', 'turboAutoApprove',
  'hideHeroPresetInAgy', 'filterSidebarByEngine', 'staticVisualMode',
] as const
const STRING_FIELDS = [
  { key: 'accountRemark', maxLen: MAX_ACCOUNT_REMARK_LEN },
  { key: 'heroTitle', maxLen: MAX_HERO_TITLE_LEN },
  { key: 'heroBadge', maxLen: MAX_HERO_BADGE_LEN },
] as const
const CONFIG_SETTER_KEYS = [
  ...THEME_FIELDS, ...BOOLEAN_FIELDS, 'acpPermissionMode', 'heroTitle', 'heroBadge', 'accountRemark',
] as const

async function readJsonRecord(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | undefined> {
  let raw: unknown
  try {
    raw = await readJsonBody(req)
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid JSON' })
    return undefined
  }
  if (!isPlainRecord(raw)) {
    sendJson(res, 400, { error: 'Request body must be a JSON object' })
    return undefined
  }
  return raw
}

function readSharedConfigFields(deps: WebRouteDeps) {
  return {
    soulMemoryEnabled: deps.config.soulMemoryEnabled?.get?.() ?? true,
    cordisDefaultEnabled: deps.config.cordisDefaultEnabled?.get?.() ?? false,
    presentEnabled: deps.config.presentEnabled?.get?.() ?? true,
    forwardWorkspaceInstructions: deps.config.forwardWorkspaceInstructions?.get?.() ?? true,
    acpPermissionMode: deps.config.acpPermissionMode?.get?.() ?? 'default',
    turboAutoApprove: deps.config.turboAutoApprove?.get?.() ?? false,
    hideHeroPresetInAgy: deps.config.hideHeroPresetInAgy?.get?.() ?? true,
    filterSidebarByEngine: deps.config.filterSidebarByEngine?.get?.() ?? true,
    staticVisualMode: deps.config.staticVisualMode?.get?.() ?? false,
    heroTitle: deps.config.heroTitle?.get?.() ?? '',
    heroBadge: deps.config.heroBadge?.get?.() ?? '',
    accountRemark: deps.config.accountRemark?.get?.() ?? '',
  }
}

function readConfigSnapshot(deps: WebRouteDeps): AgyConfigSnapshot {
  const dshTheme = deps.config.dshTheme?.get?.() ?? deps.config.activeTheme?.get?.() ?? 'dsh-native'
  const agyTheme = deps.config.agyTheme?.get?.() ?? deps.config.agyAutoTheme?.get?.() ?? 'gemini-optical'
  return {
    dshTheme,
    agyTheme,
    activeTheme: dshTheme,
    agyAutoLink: true,
    agyAutoTheme: agyTheme,
    manualOverride: false,
    ...readSharedConfigFields(deps),
  }
}

function readRuntimeForSession(deps: WebRouteDeps, agent: SessionAgentLike | undefined): AgyRuntimeProjectionState | undefined {
  if (!agent?.session) return undefined
  try {
    return deps.getRuntimeProjectionHandle?.()?.stateOf(agent.session as never)
  } catch {
    return undefined
  }
}

async function handleSessionEnginePost(req: IncomingMessage, res: ServerResponse, deps: WebRouteDeps): Promise<void> {
  const body = await readJsonRecord(req, res)
  if (!body) return
  if (typeof body.sessionId !== 'string' || !body.sessionId.trim()) {
    sendJson(res, 400, { error: 'Missing sessionId' })
    return
  }

  const sessionId = body.sessionId.trim()
  const engine = body.engine === AGY_PROVIDER_ID ? AGY_PROVIDER_ID : 'dsh'
  const targetFamily: RuntimeFamily = engine === AGY_PROVIDER_ID ? 'agy-acp' : 'dsh'
  const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined
  const reasoningEffort = typeof body.reasoningEffort === 'string' && body.reasoningEffort.trim()
    ? body.reasoningEffort.trim()
    : undefined

  const agentsSvc = getOptionalService<{ get?(id: unknown): SessionAgentLike | undefined }>(deps.ctx, 'agents')
  const agent = agentsSvc?.get?.(sessionId)
  const runtimeState = readRuntimeForSession(deps, agent)
  const isLocked = Boolean(runtimeState?.locked || runtimeState?.turnStarted || deps.isSessionLocked?.(sessionId))
  const lockedFamily: RuntimeFamily | null =
    runtimeState?.family
    ?? (runtimeState?.lockedProvider ? familyOfProvider(runtimeState.lockedProvider) : null)
    ?? (runtimeState?.pendingProvider ? familyOfProvider(runtimeState.pendingProvider) : null)
    ?? (agent?.model?.current?.()?.provider ? familyOfProvider(agent.model.current()!.provider!) : null)
    ?? (deps.sessionStore?.get(sessionId) ? 'agy-acp' : null)

  if (isLocked && (lockedFamily !== targetFamily || targetFamily !== 'agy-acp' || deps.config.strictSingleModelLock)) {
    sendJson(res, 409, { error: 'Session engine is locked after Turn 1.' })
    return
  }

  if (agent?.session && typeof agent.session.append === 'function') {
    agent.session.append(
      AGY_ENGINE_EVENT_TYPE,
      { engine, ...(model ? { model } : {}), ...(reasoningEffort ? { reasoningEffort } : {}) },
      { ignorable: true },
    )
  }

  if (engine === AGY_PROVIDER_ID) {
    const stickyModel = model ?? runtimeState?.lockedModel ?? runtimeState?.pendingModel ?? deps.defaultsTracker.getAgyDefault()?.model
    if (model || (reasoningEffort && stickyModel)) {
      deps.defaultsTracker.record({
        provider: AGY_PROVIDER_ID,
        model: model ?? stickyModel!,
        ...(reasoningEffort ? { reasoningEffort } : {}),
      })
    }
  } else if (model) {
    const dshProvider = typeof body.provider === 'string' && body.provider.trim() && body.provider.trim() !== AGY_PROVIDER_ID
      ? body.provider.trim()
      : (deps.defaultsTracker.getDshDefault()?.provider ?? 'dsh')
    deps.defaultsTracker.record({ provider: dshProvider, model, ...(reasoningEffort ? { reasoningEffort } : {}) })
  }

  const saved = deps.sessionStore?.get(sessionId)
  if (engine === AGY_PROVIDER_ID && saved?.acpSessionId) {
    const poolAny = deps.pool as unknown as {
      getActiveLink?: () => AcpAgentLink | undefined
      mainLink?: AcpAgentLink | undefined
    }
    const link = poolAny?.getActiveLink?.()
      ?? (poolAny?.mainLink && !poolAny.mainLink.closed ? poolAny.mainLink : undefined)
      ?? getActiveAcpLink()
    if (link && !link.closed && typeof link.setConfigOption === 'function') {
      if (model && link.catalog?.modelOptionId) {
        await link.setConfigOption(saved.acpSessionId, link.catalog.modelOptionId, model).catch((err) => {
          deps.ctx.logger?.warn?.('dsh-agy-acp: session-engine setConfigOption(model) failed:', err)
        })
      }
      if (reasoningEffort && link.catalog?.thoughtOptionId) {
        await link.setConfigOption(saved.acpSessionId, link.catalog.thoughtOptionId, reasoningEffort).catch((err) => {
          deps.ctx.logger?.warn?.('dsh-agy-acp: session-engine setConfigOption(thought) failed:', err)
        })
      }
    }
    if (model || reasoningEffort) {
      await Promise.resolve(deps.sessionStore?.set(sessionId, {
        ...saved,
        ...(model ? { currentModel: model } : {}),
        ...(reasoningEffort ? { currentEffort: reasoningEffort } : {}),
      })).catch(() => {})
    }
  }

  sendJson(res, 200, {
    ok: true,
    sessionId,
    engine,
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
  })
}

async function handleConfigPost(req: IncomingMessage, res: ServerResponse, deps: WebRouteDeps): Promise<void> {
  const rawBody = await readJsonRecord(req, res)
  if (!rawBody) return
  const payload = rawBody as UpdateAgyConfigRequest
  const nextPatch: Record<string, unknown> = {}

  for (const field of THEME_FIELDS) {
    const val = payload[field]
    if (val === undefined) continue
    if (!isThemePreset(val)) return sendJson(res, 400, { error: `Invalid ${field}` })
    nextPatch[field] = val
  }
  if (nextPatch.dshTheme !== undefined && nextPatch.activeTheme === undefined) nextPatch.activeTheme = nextPatch.dshTheme
  else if (nextPatch.activeTheme !== undefined && nextPatch.dshTheme === undefined) nextPatch.dshTheme = nextPatch.activeTheme
  if (nextPatch.agyTheme !== undefined && nextPatch.agyAutoTheme === undefined) nextPatch.agyAutoTheme = nextPatch.agyTheme
  else if (nextPatch.agyAutoTheme !== undefined && nextPatch.agyTheme === undefined) nextPatch.agyTheme = nextPatch.agyAutoTheme

  if (payload.acpPermissionMode !== undefined) {
    if (!isAcpSessionMode(payload.acpPermissionMode)) return sendJson(res, 400, { error: 'Invalid acpPermissionMode' })
    nextPatch.acpPermissionMode = payload.acpPermissionMode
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
  const entry = deps.ctx.fiber?.entry
  if (editor && entry !== undefined) {
    try {
      await editor.edit(entry, (current) => ({ ...current, ...nextPatch }))
    } catch (err) {
      return sendJson(res, 500, { error: err instanceof Error ? err.message : 'Failed to persist config' })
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

export function registerAgyWebRoutes(deps: WebRouteDeps): () => void {
  const webServer = getOptionalService<Context['webServer']>(deps.ctx, 'webServer')
  if (!webServer) return () => {}

  return webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    auth: 'required',
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const pathname = url.pathname

      if (req.method === 'POST' && pathname === API_SESSION_ENGINE_PATH) {
        return handleSessionEnginePost(req, res, deps)
      }
      if (req.method === 'GET' && pathname === API_STATUS_PATH) {
        const cfg = readConfigSnapshot(deps)
        const [bin, authStatus] = await Promise.all([
          deps.pool.probeBinary(),
          deps.authManager
            ? (typeof deps.authManager.getCachedStatus === 'function'
                ? Promise.resolve(deps.authManager.getCachedStatus())
                : deps.authManager.getStatus())
            : Promise.resolve(fallbackAuthStatus(cfg.accountRemark)),
        ])
        let defaultDsh = deps.defaultsTracker.getDshDefault()
        if (!defaultDsh) {
          defaultDsh = await resolveFallbackDshSelection(deps.ctx)
          if (defaultDsh) deps.defaultsTracker.record(defaultDsh)
        }
        const body: AgyStatusResponse = {
          agyInstalled: bin.installed,
          agyPath: bin.path,
          agyVersion: bin.version,
          versionWarning: bin.versionWarning,
          defaultDshSelection: defaultDsh,
          defaultAgySelection: deps.defaultsTracker.getAgyDefault(),
          availableAgyModels: deps.pool.getCachedModels(),
          themesEnabled: isThemesPluginEnabled(),
          themeConfig: {
            dshTheme: cfg.dshTheme,
            agyTheme: cfg.agyTheme,
            activeTheme: cfg.dshTheme,
            agyAutoLink: true,
            agyAutoTheme: cfg.agyTheme,
            manualOverride: false,
          },
          strictSingleModelLock: deps.config.strictSingleModelLock,
          ...readSharedConfigFields(deps),
          authStatus,
          submodules: getSubmodulesStatus(),
          agySessionIds: deps.listAgySessionIds ? [...deps.listAgySessionIds()] : [],
        }
        return sendJson(res, 200, body)
      }
      if (req.method === 'POST' && pathname === API_CONFIG_PATH) {
        return handleConfigPost(req, res, deps)
      }
      if (req.method === 'GET' && pathname === API_TELEMETRY_PATH) {
        const sessionId = url.searchParams.get('sessionId')?.trim()
        if (!sessionId) return sendJson(res, 400, { error: 'sessionId is required' })
        return sendJson(res, 200, await readSessionAgyTelemetry(sessionId, deps.ctx, deps.getTelemetryProjectionHandle?.()))
      }
      if (req.method === 'GET' && pathname === API_COMMANDS_PATH) {
        const sessionId = url.searchParams.get('sessionId')?.trim() ?? ''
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
      if (req.method === 'GET' && pathname === API_WORKBENCH_PATH) {
        const sessionId = url.searchParams.get('sessionId')?.trim()
        if (!sessionId) return sendJson(res, 400, { error: 'sessionId is required' })
        const acpSessionId = deps.sessionStore?.get(sessionId)?.acpSessionId ?? null
        return sendJson(res, 200, deps.brainReader ? deps.brainReader.getWorkbenchSnapshot(sessionId) : emptyWorkbenchSnapshot(sessionId, acpSessionId))
      }
      if (req.method === 'GET' && pathname === API_WORKBENCH_TRANSCRIPT_PATH) {
        const convId = url.searchParams.get('convId')?.trim() ?? ''
        if (!convId || !isValidConvId(convId)) return sendJson(res, 400, { error: 'Valid convId is required' })
        return sendJson(res, 200, { convId, entries: deps.brainReader ? deps.brainReader.getTranscript(convId) : [] })
      }
      if (req.method === 'GET' && pathname === API_WORKBENCH_ARTIFACT_PATH) {
        const convId = url.searchParams.get('convId')?.trim() ?? ''
        const file = url.searchParams.get('file')?.trim() ?? ''
        if (!convId || !file) return sendJson(res, 400, { error: 'convId and file are required' })
        if (!deps.brainReader) return sendJson(res, 404, { error: 'Workbench reader unavailable' })
        const result = deps.brainReader.readArtifactFile(convId, file)
        if (result === 'forbidden') return sendJson(res, 403, { error: 'Forbidden artifact path' })
        if (result === null) return sendJson(res, 404, { error: 'Artifact not found' })
        res.statusCode = 200
        res.setHeader('Content-Type', result.mimeType)
        res.setHeader('Cache-Control', 'private, max-age=60')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.end(result.buffer)
        return
      }
      if (req.method === 'GET' && pathname === API_SESSION_OPTIONS_PATH) {
        const sessionId = url.searchParams.get('sessionId')?.trim()
        if (!sessionId) return sendJson(res, 400, { error: 'sessionId is required' })
        const defaultEnabled = deps.config.cordisDefaultEnabled?.get?.() ?? false
        const body: SessionOptionsResponse = { sessionId, cordisEnabled: isSessionCordisEnabled(sessionId, defaultEnabled) }
        return sendJson(res, 200, body)
      }
      if (req.method === 'POST' && pathname === API_SESSION_OPTIONS_PATH) {
        const rawBody = await readJsonRecord(req, res)
        if (!rawBody) return
        const payload = rawBody as Partial<UpdateSessionOptionsRequest>
        const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : ''
        if (!sessionId) return sendJson(res, 400, { error: 'sessionId is required' })
        if (typeof payload.cordisEnabled !== 'boolean') return sendJson(res, 400, { error: 'Invalid cordisEnabled' })
        if (deps.isSessionLocked?.(sessionId)) {
          return sendJson(res, 409, { error: 'Session is locked after Turn 1; Cordis option cannot be changed.' })
        }
        setSessionCordisEnabled(sessionId, payload.cordisEnabled)
        const defaultEnabled = deps.config.cordisDefaultEnabled?.get?.() ?? false
        return sendJson(res, 200, { sessionId, cordisEnabled: isSessionCordisEnabled(sessionId, defaultEnabled) })
      }
      if (await handleAgyAuthRoutes(req, res, pathname, url, deps)) return
      sendJson(res, 404, { error: 'Not found' })
    },
  })
}
