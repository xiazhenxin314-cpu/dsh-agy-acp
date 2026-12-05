import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/dsh-host-webserver'
import {
  AGY_PROVIDER_ID,
  API_AUTH_CALLBACK_PATH,
  API_AUTH_LOGIN_PATH,
  API_AUTH_LOGOUT_PATH,
  API_AUTH_STATUS_PATH,
  API_CONFIG_PATH,
  API_PREFIX,
  API_SESSION_OPTIONS_PATH,
  API_STATUS_PATH,
  THEME_IDS,
  type ThemePresetId,
} from '../../shared/constants.js'
import type {
  AgyAuthStatus,
  AgyConfigSnapshot,
  AgyStatusResponse,
  AuthCallbackRequest,
  ModelRouteRef,
  SessionOptionsResponse,
  UpdateAgyConfigRequest,
  UpdateSessionOptionsRequest,
} from '../../shared/contracts.js'
import { AuthCallbackValidationError, type AgyAuthManager } from '../acp/auth-manager.js'
import type { AgyProcessPool } from '../acp/process-pool.js'
import type { AgyAcpPluginConfig } from '../config.js'
import type { FamilyDefaultTracker } from '../gate/rpc-gate.js'
import { getOptionalService } from '../service-lookup.js'
import {
  getSubmodulesStatus,
  isSessionCordisEnabled,
  setSessionCordisEnabled,
} from '../submodules/registry.js'
import { isThemesPluginEnabled } from '../theme-state.js'

const MAX_ACCOUNT_REMARK_LEN = 200
const MAX_HERO_TITLE_LEN = 80
const MAX_HERO_BADGE_LEN = 32

async function resolveFallbackDshSelection(ctx: Context): Promise<ModelRouteRef | null> {
  try {
    const llm = getOptionalService<{
      listProviders?: () => readonly { id: string }[]
      listModels?: (provider: string) => Promise<readonly { id: string }[]>
    }>(ctx, 'llm')
    if (!llm?.listProviders || !llm?.listModels) return null
    for (const p of llm.listProviders()) {
      if (p.id === AGY_PROVIDER_ID) continue
      const models = await llm.listModels(p.id).catch(() => [])
      const first = models[0]
      if (first) return { provider: p.id, model: first.id }
    }
  } catch {
    // ignore catalog discovery errors
  }
  return null
}

export interface ApiRouteDeps {
  readonly ctx: Context
  readonly config: AgyAcpPluginConfig
  readonly pool: AgyProcessPool
  readonly defaultsTracker: FamilyDefaultTracker
  readonly authManager?: AgyAuthManager
  readonly isSessionLocked?: (sessionId: string) => boolean
  readonly listAgySessionIds?: () => readonly string[]
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > 64 * 1024) throw new Error('Request body too large')
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  return raw ? JSON.parse(raw) : {}
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === 'object' && !Array.isArray(val)
}

function isThemePreset(val: unknown): val is ThemePresetId {
  return typeof val === 'string' && (THEME_IDS as readonly string[]).includes(val)
}

function fallbackAuthStatus(remark: string): AgyAuthStatus {
  return {
    signedIn: false,
    accountEmail: null,
    tierName: null,
    tierId: null,
    quotaGroups: [],
    remark,
    loginState: 'idle',
    authUrl: null,
    loginError: null,
  }
}

export function registerAgyWebRoutes(deps: ApiRouteDeps): () => void {
  const webServer = getOptionalService<Context['webServer']>(deps.ctx, 'webServer')
  if (!webServer) return () => {}

  const readConfigSnapshot = (): AgyConfigSnapshot => {
    const dshTheme = deps.config.dshTheme?.get?.() ?? deps.config.activeTheme?.get?.() ?? 'dsh-native'
    const agyTheme = deps.config.agyTheme?.get?.() ?? deps.config.agyAutoTheme?.get?.() ?? 'gemini-optical'
    return {
      dshTheme,
      agyTheme,
      activeTheme: dshTheme,
      agyAutoLink: true,
      agyAutoTheme: agyTheme,
      manualOverride: false,
      soulMemoryEnabled: deps.config.soulMemoryEnabled?.get?.() ?? true,
      cordisDefaultEnabled: deps.config.cordisDefaultEnabled?.get?.() ?? false,
      presentEnabled: deps.config.presentEnabled?.get?.() ?? true,
      hideHeroPresetInAgy: deps.config.hideHeroPresetInAgy?.get?.() ?? true,
      filterSidebarByEngine: deps.config.filterSidebarByEngine?.get?.() ?? true,
      staticVisualMode: deps.config.staticVisualMode?.get?.() ?? false,
      heroTitle: deps.config.heroTitle?.get?.() ?? '',
      heroBadge: deps.config.heroBadge?.get?.() ?? '',
      accountRemark: deps.config.accountRemark?.get?.() ?? '',
    }
  }

  return webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    auth: 'required',
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const pathname = url.pathname

      if (req.method === 'GET' && pathname === API_STATUS_PATH) {
        const cfg = readConfigSnapshot()
        const [bin, authStatus] = await Promise.all([
          deps.pool.probeBinary(),
          deps.authManager ? deps.authManager.getStatus() : Promise.resolve(fallbackAuthStatus(cfg.accountRemark)),
        ])
        const models = deps.pool.getCachedModels()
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
          availableAgyModels: models,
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
          soulMemoryEnabled: cfg.soulMemoryEnabled,
          cordisDefaultEnabled: cfg.cordisDefaultEnabled,
          presentEnabled: cfg.presentEnabled,
          hideHeroPresetInAgy: cfg.hideHeroPresetInAgy,
          filterSidebarByEngine: cfg.filterSidebarByEngine,
          staticVisualMode: cfg.staticVisualMode,
          heroTitle: cfg.heroTitle,
          heroBadge: cfg.heroBadge,
          accountRemark: cfg.accountRemark,
          authStatus,
          submodules: getSubmodulesStatus(),
          agySessionIds: deps.listAgySessionIds ? [...deps.listAgySessionIds()] : [],
        }
        sendJson(res, 200, body)
        return
      }

      if (req.method === 'POST' && pathname === API_CONFIG_PATH) {
        let rawBody: unknown
        try {
          rawBody = await readJsonBody(req)
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid JSON' })
          return
        }
        if (!isPlainRecord(rawBody)) {
          sendJson(res, 400, { error: 'Request body must be a JSON object' })
          return
        }

        const payload = rawBody as UpdateAgyConfigRequest
        const nextPatch: Record<string, unknown> = {}

        const themeFields = ['dshTheme', 'agyTheme', 'activeTheme', 'agyAutoTheme'] as const
        for (const field of themeFields) {
          const val = payload[field]
          if (val !== undefined) {
            if (!isThemePreset(val)) {
              sendJson(res, 400, { error: `Invalid ${field}` })
              return
            }
            nextPatch[field] = val
          }
        }
        if (nextPatch.dshTheme !== undefined && nextPatch.activeTheme === undefined) {
          nextPatch.activeTheme = nextPatch.dshTheme
        } else if (nextPatch.activeTheme !== undefined && nextPatch.dshTheme === undefined) {
          nextPatch.dshTheme = nextPatch.activeTheme
        }
        if (nextPatch.agyTheme !== undefined && nextPatch.agyAutoTheme === undefined) {
          nextPatch.agyAutoTheme = nextPatch.agyTheme
        } else if (nextPatch.agyAutoTheme !== undefined && nextPatch.agyTheme === undefined) {
          nextPatch.agyTheme = nextPatch.agyAutoTheme
        }

        const booleanFields = [
          'agyAutoLink',
          'manualOverride',
          'soulMemoryEnabled',
          'cordisDefaultEnabled',
          'presentEnabled',
          'hideHeroPresetInAgy',
          'filterSidebarByEngine',
          'staticVisualMode',
        ] as const
        for (const field of booleanFields) {
          const val = payload[field]
          if (val !== undefined) {
            if (typeof val !== 'boolean') {
              sendJson(res, 400, { error: `Invalid ${field}` })
              return
            }
            nextPatch[field] = val
          }
        }

        const stringFields = [
          { key: 'accountRemark', maxLen: MAX_ACCOUNT_REMARK_LEN },
          { key: 'heroTitle', maxLen: MAX_HERO_TITLE_LEN },
          { key: 'heroBadge', maxLen: MAX_HERO_BADGE_LEN },
        ] as const
        for (const { key, maxLen } of stringFields) {
          const val = payload[key]
          if (val !== undefined) {
            if (typeof val !== 'string') {
              sendJson(res, 400, { error: `Invalid ${key}` })
              return
            }
            const trimmed = val.trim()
            if (trimmed.length > maxLen) {
              sendJson(res, 400, { error: `Invalid ${key}` })
              return
            }
            nextPatch[key] = trimmed
          }
        }

        const editor = getOptionalService<{
          edit(entry: unknown, fn: (c: Record<string, unknown>) => Record<string, unknown>): Promise<void>
        }>(deps.ctx, 'configEditor')
        const entry = deps.ctx.fiber?.entry

        if (editor && entry !== undefined) {
          try {
            await editor.edit(entry, (current) => ({ ...current, ...nextPatch }))
          } catch (err) {
            sendJson(res, 500, { error: err instanceof Error ? err.message : 'Failed to persist config' })
            return
          }
        } else {
          if (isThemePreset(nextPatch.dshTheme)) deps.config.dshTheme?.set?.(nextPatch.dshTheme)
          if (isThemePreset(nextPatch.agyTheme)) deps.config.agyTheme?.set?.(nextPatch.agyTheme)
          if (isThemePreset(nextPatch.activeTheme)) deps.config.activeTheme?.set?.(nextPatch.activeTheme)
          if (isThemePreset(nextPatch.agyAutoTheme)) deps.config.agyAutoTheme?.set?.(nextPatch.agyAutoTheme)
          if (typeof nextPatch.agyAutoLink === 'boolean') deps.config.agyAutoLink?.set?.(nextPatch.agyAutoLink)
          if (typeof nextPatch.manualOverride === 'boolean') deps.config.manualOverride?.set?.(nextPatch.manualOverride)
          if (typeof nextPatch.soulMemoryEnabled === 'boolean') {
            deps.config.soulMemoryEnabled?.set?.(nextPatch.soulMemoryEnabled)
          }
          if (typeof nextPatch.cordisDefaultEnabled === 'boolean') {
            deps.config.cordisDefaultEnabled?.set?.(nextPatch.cordisDefaultEnabled)
          }
          if (typeof nextPatch.presentEnabled === 'boolean') {
            deps.config.presentEnabled?.set?.(nextPatch.presentEnabled)
          }
          if (typeof nextPatch.hideHeroPresetInAgy === 'boolean') {
            deps.config.hideHeroPresetInAgy?.set?.(nextPatch.hideHeroPresetInAgy)
          }
          if (typeof nextPatch.filterSidebarByEngine === 'boolean') {
            deps.config.filterSidebarByEngine?.set?.(nextPatch.filterSidebarByEngine)
          }
          if (typeof nextPatch.staticVisualMode === 'boolean') {
            deps.config.staticVisualMode?.set?.(nextPatch.staticVisualMode)
          }
          if (typeof nextPatch.heroTitle === 'string') {
            deps.config.heroTitle?.set?.(nextPatch.heroTitle)
          }
          if (typeof nextPatch.heroBadge === 'string') {
            deps.config.heroBadge?.set?.(nextPatch.heroBadge)
          }
          if (typeof nextPatch.accountRemark === 'string') {
            deps.config.accountRemark?.set?.(nextPatch.accountRemark)
          }
        }

        sendJson(res, 200, readConfigSnapshot())
        return
      }

      if (req.method === 'GET' && pathname === API_SESSION_OPTIONS_PATH) {
        const sessionId = url.searchParams.get('sessionId')?.trim()
        if (!sessionId) {
          sendJson(res, 400, { error: 'sessionId is required' })
          return
        }
        const defaultEnabled = deps.config.cordisDefaultEnabled?.get?.() ?? false
        const body: SessionOptionsResponse = {
          sessionId,
          cordisEnabled: isSessionCordisEnabled(sessionId, defaultEnabled),
        }
        sendJson(res, 200, body)
        return
      }

      if (req.method === 'POST' && pathname === API_SESSION_OPTIONS_PATH) {
        let rawBody: unknown
        try {
          rawBody = await readJsonBody(req)
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid JSON' })
          return
        }
        if (!isPlainRecord(rawBody)) {
          sendJson(res, 400, { error: 'Request body must be a JSON object' })
          return
        }

        const payload = rawBody as Partial<UpdateSessionOptionsRequest>
        const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : ''
        if (!sessionId) {
          sendJson(res, 400, { error: 'sessionId is required' })
          return
        }
        if (typeof payload.cordisEnabled !== 'boolean') {
          sendJson(res, 400, { error: 'Invalid cordisEnabled' })
          return
        }
        if (deps.isSessionLocked?.(sessionId)) {
          sendJson(res, 409, { error: 'Session is locked after Turn 1; Cordis option cannot be changed.' })
          return
        }

        setSessionCordisEnabled(sessionId, payload.cordisEnabled)
        const defaultEnabled = deps.config.cordisDefaultEnabled?.get?.() ?? false
        const body: SessionOptionsResponse = {
          sessionId,
          cordisEnabled: isSessionCordisEnabled(sessionId, defaultEnabled),
        }
        sendJson(res, 200, body)
        return
      }

      if (req.method === 'GET' && pathname === API_AUTH_STATUS_PATH) {
        if (!deps.authManager) {
          sendJson(res, 200, fallbackAuthStatus(readConfigSnapshot().accountRemark))
          return
        }
        const force = url.searchParams.get('refresh') === '1' || url.searchParams.get('force') === 'true'
        const status = await deps.authManager.getStatus(force)
        sendJson(res, 200, status)
        return
      }

      if (req.method === 'POST' && pathname === API_AUTH_LOGIN_PATH) {
        if (!deps.authManager) {
          sendJson(res, 503, { error: 'Auth manager unavailable' })
          return
        }
        const status = await deps.authManager.startLogin()
        sendJson(res, 200, status)
        return
      }

      if (req.method === 'POST' && pathname === API_AUTH_CALLBACK_PATH) {
        if (!deps.authManager) {
          sendJson(res, 503, { error: 'Auth manager unavailable' })
          return
        }
        let rawBody: unknown
        try {
          rawBody = await readJsonBody(req)
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid JSON' })
          return
        }
        const payload = isPlainRecord(rawBody) ? (rawBody as unknown as AuthCallbackRequest) : null
        const codeOrUrl = typeof payload?.code === 'string'
          ? payload.code
          : typeof payload?.callbackUrl === 'string'
            ? payload.callbackUrl
            : ''
        if (!codeOrUrl.trim()) {
          sendJson(res, 400, { error: 'Authorization code or callbackUrl is required' })
          return
        }
        try {
          const status = await deps.authManager.submitCallbackUrl(codeOrUrl)
          sendJson(res, 200, status)
        } catch (err) {
          if (err instanceof AuthCallbackValidationError) {
            sendJson(res, 400, { error: err.message })
            return
          }
          sendJson(res, 502, { error: err instanceof Error ? err.message : 'Failed to complete OAuth callback' })
        }
        return
      }

      if (req.method === 'POST' && pathname === API_AUTH_LOGOUT_PATH) {
        if (!deps.authManager) {
          sendJson(res, 503, { error: 'Auth manager unavailable' })
          return
        }
        try {
          const status = await deps.authManager.logout()
          sendJson(res, 200, status)
        } catch (err) {
          sendJson(res, 500, { error: err instanceof Error ? err.message : 'Logout failed' })
        }
        return
      }

      sendJson(res, 404, { error: 'Not found' })
    },
  })
}
