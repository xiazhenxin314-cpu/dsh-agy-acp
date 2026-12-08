/** Registers `/api/agy-acp-provider/*` HTTP routes, owned by the `./provider` subpath plugin. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import {
  API_PROVIDER_CONFIG_PATH,
  API_PROVIDER_PREFIX,
  API_PROVIDER_STATUS_PATH,
} from '../../shared/constants.js'
import type { AgyProviderStatusResponse } from '../../shared/contracts.js'
import { buildAdvertisedBridgedModels, listDshCatalogModels } from '../provider-catalog.js'
import type { ProviderConfigWriter } from '../provider-config.js'
import { getOptionalService } from '../service-lookup.js'
import { isOwnerPeer, readJsonRecord, sanitizeMessage, sendJson, type WebRoutePeer } from './helpers.js'

export interface ProviderRouteDeps {
  readonly ctx: Context
  readonly writer: ProviderConfigWriter
}

async function buildStatusPayload(deps: ProviderRouteDeps): Promise<AgyProviderStatusResponse> {
  const availableDshModels = await listDshCatalogModels(deps.ctx)
  const enabledModels = deps.writer.snapshot()
  const advertisedBridgedModels = buildAdvertisedBridgedModels(availableDshModels, enabledModels)
  return {
    enabled: true,
    availableDshModels,
    enabledModels,
    advertisedBridgedModels,
  }
}

async function handleConfigPost(
  req: IncomingMessage,
  res: ServerResponse,
  deps: ProviderRouteDeps,
): Promise<void> {
  const payload = await readJsonRecord(req, res)
  if (!payload) return
  const result = await deps.writer.write(payload)
  if (result.status !== 200 || !result.enabledModels) {
    return sendJson(res, result.status, {
      error: sanitizeMessage(result.error, 'Failed to persist provider allowlist'),
    })
  }
  sendJson(res, 200, await buildStatusPayload(deps))
}

async function dispatch(
  req: IncomingMessage,
  res: ServerResponse,
  deps: ProviderRouteDeps,
  url: URL,
): Promise<void> {
  if (req.method === 'GET' && url.pathname === API_PROVIDER_STATUS_PATH) {
    return sendJson(res, 200, await buildStatusPayload(deps))
  }
  if (req.method === 'POST' && url.pathname === API_PROVIDER_CONFIG_PATH) {
    return handleConfigPost(req, res, deps)
  }
  sendJson(res, 404, { error: 'Not found' })
}

export function registerProviderWebRoutes(deps: ProviderRouteDeps): () => void {
  const webServer = getOptionalService<Context['webServer']>(deps.ctx, 'webServer')
  if (!webServer) return () => {}

  return webServer.register({
    kind: 'prefix',
    path: API_PROVIDER_PREFIX,
    auth: 'required',
    handler: async (req, res, peer?: WebRoutePeer) => {
      if (!isOwnerPeer(peer)) return sendJson(res, 403, { error: 'Forbidden' })
      try {
        const url = new URL(req.url ?? '/', 'http://localhost')
        return await dispatch(req, res, deps, url)
      } catch (err) {
        deps.ctx.logger?.warn?.('dsh-agy-acp-provider: route failed:', err)
        if (res.headersSent) {
          if (!res.writableEnded) res.destroy()
          return
        }
        sendJson(res, 503, { error: 'Endpoint temporarily unavailable' })
      }
    },
  })
}
