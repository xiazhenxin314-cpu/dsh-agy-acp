import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/dsh-host-webserver'
import {
  AGY_PROVIDER_ID,
  API_CONFIG_PATH,
  API_PREFIX,
  API_STATUS_PATH,
  THEME_IDS,
  type ThemePresetId,
} from '../../shared/constants.js'
import type {
  AgyStatusResponse,
  AgyThemeConfigSnapshot,
  ModelRouteRef,
  UpdateAgyConfigRequest,
} from '../../shared/contracts.js'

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
import type { AgyProcessPool } from '../acp/process-pool.js'
import type { AgyAcpPluginConfig } from '../config.js'
import type { FamilyDefaultTracker } from '../gate/rpc-gate.js'
import { getOptionalService } from '../service-lookup.js'
import { isThemesPluginEnabled } from '../theme-state.js'

export interface ApiRouteDeps {
  readonly ctx: Context
  readonly config: AgyAcpPluginConfig
  readonly pool: AgyProcessPool
  readonly defaultsTracker: FamilyDefaultTracker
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

function isThemePreset(val: unknown): val is ThemePresetId {
  return typeof val === 'string' && (THEME_IDS as readonly string[]).includes(val)
}

export function registerAgyWebRoutes(deps: ApiRouteDeps): () => void {
  const webServer = getOptionalService<Context['webServer']>(deps.ctx, 'webServer')
  if (!webServer) return () => {}

  const readThemeSnapshot = (): AgyThemeConfigSnapshot => ({
    activeTheme: deps.config.activeTheme.get(),
    agyAutoLink: deps.config.agyAutoLink.get(),
    agyAutoTheme: deps.config.agyAutoTheme.get(),
    manualOverride: deps.config.manualOverride.get(),
  })

  return webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    auth: 'required',
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const pathname = url.pathname

      if (req.method === 'GET' && pathname === API_STATUS_PATH) {
        const bin = await deps.pool.probeBinary()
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
          themeConfig: readThemeSnapshot(),
          strictSingleModelLock: deps.config.strictSingleModelLock,
        }
        sendJson(res, 200, body)
        return
      }

      if (req.method === 'POST' && pathname === API_CONFIG_PATH) {
        let payload: UpdateAgyConfigRequest
        try {
          payload = (await readJsonBody(req)) as UpdateAgyConfigRequest
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid JSON' })
          return
        }

        const nextPatch: Record<string, unknown> = {}
        if (payload.activeTheme !== undefined) {
          if (!isThemePreset(payload.activeTheme)) {
            sendJson(res, 400, { error: 'Invalid activeTheme' })
            return
          }
          nextPatch.activeTheme = payload.activeTheme
        }
        if (payload.agyAutoTheme !== undefined) {
          if (!isThemePreset(payload.agyAutoTheme)) {
            sendJson(res, 400, { error: 'Invalid agyAutoTheme' })
            return
          }
          nextPatch.agyAutoTheme = payload.agyAutoTheme
        }
        if (payload.agyAutoLink !== undefined) {
          if (typeof payload.agyAutoLink !== 'boolean') {
            sendJson(res, 400, { error: 'Invalid agyAutoLink' })
            return
          }
          nextPatch.agyAutoLink = payload.agyAutoLink
        }
        if (payload.manualOverride !== undefined) {
          if (typeof payload.manualOverride !== 'boolean') {
            sendJson(res, 400, { error: 'Invalid manualOverride' })
            return
          }
          nextPatch.manualOverride = payload.manualOverride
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
          // Graceful fallback when running without configEditor (e.g. unmanaged profile).
          if (isThemePreset(nextPatch.activeTheme)) deps.config.activeTheme.set(nextPatch.activeTheme)
          if (isThemePreset(nextPatch.agyAutoTheme)) deps.config.agyAutoTheme.set(nextPatch.agyAutoTheme)
          if (typeof nextPatch.agyAutoLink === 'boolean') deps.config.agyAutoLink.set(nextPatch.agyAutoLink)
          if (typeof nextPatch.manualOverride === 'boolean') deps.config.manualOverride.set(nextPatch.manualOverride)
        }

        sendJson(res, 200, readThemeSnapshot())
        return
      }

      sendJson(res, 404, { error: 'Not found' })
    },
  })
}
