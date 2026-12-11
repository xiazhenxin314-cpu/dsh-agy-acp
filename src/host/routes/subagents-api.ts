/** Registers `/api/agy-acp-subagents/*` HTTP routes, owned by the `./subagents` subpath plugin. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import {
  API_SUBAGENTS_CONFIG_PATH,
  API_SUBAGENTS_PREFIX,
  API_SUBAGENTS_STATUS_PATH,
} from '../../shared/constants.js'
import type { AgySubagentsStatusResponse } from '../../shared/contracts.js'
import { getOptionalService } from '../service-lookup.js'
import type { SubagentsConfigWriter } from '../subagents-config.js'
import { listSelectableSubagentModels } from '../subagents/model-resolver.js'
import { isOwnerPeer, readJsonRecord, sanitizeMessage, sendJson, type WebRoutePeer } from './helpers.js'

export interface SubagentsRouteDeps {
  readonly ctx: Context
  readonly writer: SubagentsConfigWriter
}

async function buildStatusPayload(deps: SubagentsRouteDeps): Promise<AgySubagentsStatusResponse> {
  const pool = await listSelectableSubagentModels(deps.ctx)
  return {
    enabled: true,
    defaultModel: deps.writer.snapshot(),
    selectableModels: pool.selectableModels,
    allowlistSource: pool.allowlistSource,
  }
}

async function handleConfigPost(
  req: IncomingMessage,
  res: ServerResponse,
  deps: SubagentsRouteDeps,
): Promise<void> {
  const payload = await readJsonRecord(req, res)
  if (!payload) return
  const result = await deps.writer.write(payload)
  if (result.status !== 200) {
    return sendJson(res, result.status, {
      error: sanitizeMessage(result.error, 'Failed to persist subagents config'),
    })
  }
  sendJson(res, 200, await buildStatusPayload(deps))
}

async function dispatch(
  req: IncomingMessage,
  res: ServerResponse,
  deps: SubagentsRouteDeps,
  url: URL,
): Promise<void> {
  if (req.method === 'GET' && url.pathname === API_SUBAGENTS_STATUS_PATH) {
    return sendJson(res, 200, await buildStatusPayload(deps))
  }
  if (req.method === 'POST' && url.pathname === API_SUBAGENTS_CONFIG_PATH) {
    return handleConfigPost(req, res, deps)
  }
  sendJson(res, 404, { error: 'Not found' })
}

export function registerSubagentsWebRoutes(deps: SubagentsRouteDeps): () => void {
  const webServer = getOptionalService<Context['webServer']>(deps.ctx, 'webServer')
  if (!webServer) return () => {}

  return webServer.register({
    kind: 'prefix',
    path: API_SUBAGENTS_PREFIX,
    auth: 'required',
    handler: async (req, res, peer?: WebRoutePeer) => {
      if (!isOwnerPeer(peer)) return sendJson(res, 403, { error: 'Forbidden' })
      try {
        const url = new URL(req.url ?? '/', 'http://localhost')
        return await dispatch(req, res, deps, url)
      } catch (err) {
        deps.ctx.logger?.warn?.('dsh-agy-acp-subagents: route failed:', err)
        if (res.headersSent) {
          if (!res.writableEnded) res.destroy()
          return
        }
        sendJson(res, 503, { error: 'Endpoint temporarily unavailable' })
      }
    },
  })
}
