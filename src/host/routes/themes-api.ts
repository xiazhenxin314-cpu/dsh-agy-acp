/** Registers `/api/agy-acp-themes/*` HTTP routes, owned by the `./themes` subpath plugin. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import {
  API_THEMES_CONFIG_PATH,
  API_THEMES_PREFIX,
  API_THEMES_STATUS_PATH,
} from '../../shared/constants.js'
import type { AgyThemesConfigSnapshot, AgyThemesStatusResponse } from '../../shared/contracts.js'
import { getOptionalService } from '../service-lookup.js'
import type { ThemesConfigWriter } from '../themes-config.js'
import { isOwnerPeer, readJsonRecord, sanitizeMessage, sendJson, type WebRoutePeer } from './helpers.js'

export interface ThemesRouteDeps {
  readonly ctx: Context
  /** The theme engine's own writer: validation, persistence, and application live there. */
  readonly writer: ThemesConfigWriter
}

function sendStatus(res: ServerResponse, deps: ThemesRouteDeps): void {
  const body: AgyThemesStatusResponse = { ...deps.writer.snapshot(), enabled: true }
  sendJson(res, 200, body)
}

async function handleConfigPost(req: IncomingMessage, res: ServerResponse, deps: ThemesRouteDeps): Promise<void> {
  const payload = await readJsonRecord(req, res)
  if (!payload) return
  const result = await deps.writer.write(payload)
  if (result.status !== 200 || !result.snapshot) {
    return sendJson(res, result.status, { error: sanitizeMessage(result.error, 'Failed to persist theme config') })
  }
  // A config reply is the flat snapshot; only the status route marks the engine live.
  const body: AgyThemesConfigSnapshot = { ...result.snapshot }
  sendJson(res, 200, body)
}

async function dispatch(
  req: IncomingMessage,
  res: ServerResponse,
  deps: ThemesRouteDeps,
  url: URL,
): Promise<void> {
  if (req.method === 'GET' && url.pathname === API_THEMES_STATUS_PATH) return sendStatus(res, deps)
  if (req.method === 'POST' && url.pathname === API_THEMES_CONFIG_PATH) return handleConfigPost(req, res, deps)
  sendJson(res, 404, { error: 'Not found' })
}

export function registerThemesWebRoutes(deps: ThemesRouteDeps): () => void {
  const webServer = getOptionalService<Context['webServer']>(deps.ctx, 'webServer')
  if (!webServer) return () => {}

  return webServer.register({
    kind: 'prefix',
    path: API_THEMES_PREFIX,
    auth: 'required',
    handler: async (req, res, peer?: WebRoutePeer) => {
      // Same admission as every plugin endpoint: the local owner only.
      if (!isOwnerPeer(peer)) return sendJson(res, 403, { error: 'Forbidden' })
      try {
        const url = new URL(req.url ?? '/', 'http://localhost')
        return await dispatch(req, res, deps, url)
      } catch (err) {
        deps.ctx.logger?.warn?.('dsh-agy-acp-themes: route failed:', err)
        if (res.headersSent) {
          if (!res.writableEnded) res.destroy()
          return
        }
        sendJson(res, 503, { error: 'Endpoint temporarily unavailable' })
      }
    },
  })
}
