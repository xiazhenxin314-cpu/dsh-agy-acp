/**
 * HTTP routes for `@xiaoxia/dsh-agy-acp/bridge` (`/api/agy-acp-bridge/*`).
 *
 * Owner-only (`isOwnerPeer`), keeping `src/host/routes/api.ts` under its 500-line
 * budget and mirroring `routes/provider-api.ts` and `routes/themes-api.ts`.
 *
 * @module host/routes/bridge-api
 */
import { readdir, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import {
  API_BRIDGE_CONFIG_PATH,
  API_BRIDGE_FILES_PATH,
  API_BRIDGE_PREFIX,
  API_BRIDGE_STATE_PATH,
  type BridgeFileEntry,
  type BridgeFilesResponse,
  type BridgeStateResponse,
  type UpdateBridgeConfigRequest,
} from '../../shared/bridge-contracts.js'
import type { AdapterSupervisor, ThirdPartyBridgeAdapter } from '../bridge/adapter-contract.js'
import type { BridgeConfigStore } from '../bridge/config-store.js'
import { buildBridgeContextViews } from '../bridge/context-composer.js'
import { discoverToolsForSettings } from '../bridge/tool-discovery.js'
import { getOptionalService } from '../service-lookup.js'
import { isOwnerPeer, readJsonRecord, sanitizeMessage, sendJson, type WebRoutePeer } from './helpers.js'

export interface BridgeRouteDeps {
  readonly ctx: Context
  readonly store: BridgeConfigStore
  readonly adapters: readonly ThirdPartyBridgeAdapter[]
  readonly supervisor: AdapterSupervisor
}

async function buildStatePayload(deps: BridgeRouteDeps): Promise<BridgeStateResponse> {
  const config = deps.store.getConfig()
  const discovered = await discoverToolsForSettings(deps.ctx, config, deps.adapters, deps.supervisor)
  const contextViews = await buildBridgeContextViews({
    config,
    defaultContextDir: deps.store.getDefaultContextDir(),
    activeAdapterIds: discovered.activeAdapterIds,
    adapters: deps.adapters,
  })
  return {
    enabled: true,
    dshHome: deps.store.getDshHome(),
    defaultContextDir: deps.store.getDefaultContextDir(),
    config,
    cordisTools: discovered.cordisTools,
    presets: discovered.presets,
    thirdPartyTools: discovered.thirdPartyTools,
    contextItems: contextViews.items,
    totalContextBytes: contextViews.totalBytes,
  }
}

async function listMarkdownDirectory(deps: BridgeRouteDeps, requestedDir: string | null): Promise<BridgeFilesResponse> {
  const dshHome = deps.store.getDshHome()
  const targetDir = requestedDir && requestedDir.trim()
    ? resolve(requestedDir.trim())
    : deps.store.getDefaultContextDir()
  const entries: BridgeFileEntry[] = []

  try {
    const names = await readdir(targetDir)
    for (const name of names) {
      if (name.startsWith('.')) continue
      const fullPath = join(targetDir, name)
      try {
        const info = await stat(fullPath)
        if (info.isDirectory()) {
          entries.push({ name, path: fullPath, kind: 'dir' })
        } else if (info.isFile() && /\.md$/i.test(name)) {
          entries.push({ name, path: fullPath, kind: 'file', byteSize: info.size })
        }
      } catch {
        // Ignore unreadable entries.
      }
    }
  } catch {
    // Directory may not exist yet on a fresh `$DSH_HOME`; return empty list cleanly.
  }

  entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1))
  return { dir: targetDir, dshHome, entries }
}

async function dispatch(
  req: IncomingMessage,
  res: ServerResponse,
  deps: BridgeRouteDeps,
  url: URL,
): Promise<void> {
  if (req.method === 'GET' && url.pathname === API_BRIDGE_STATE_PATH) {
    return sendJson(res, 200, await buildStatePayload(deps))
  }
  if ((req.method === 'PUT' || req.method === 'POST') && url.pathname === API_BRIDGE_CONFIG_PATH) {
    const payload = await readJsonRecord(req, res)
    if (!payload) return
    await deps.store.update(payload as UpdateBridgeConfigRequest)
    return sendJson(res, 200, await buildStatePayload(deps))
  }
  if (req.method === 'GET' && url.pathname === API_BRIDGE_FILES_PATH) {
    return sendJson(res, 200, await listMarkdownDirectory(deps, url.searchParams.get('dir')))
  }
  sendJson(res, 404, { error: 'Not found' })
}

export function registerBridgeWebRoutes(deps: BridgeRouteDeps): () => void {
  const webServer = getOptionalService<Context['webServer']>(deps.ctx, 'webServer')
  if (!webServer) return () => {}

  return webServer.register({
    kind: 'prefix',
    path: API_BRIDGE_PREFIX,
    auth: 'required',
    handler: async (req, res, peer?: WebRoutePeer) => {
      if (!isOwnerPeer(peer)) return sendJson(res, 403, { error: 'Forbidden' })
      try {
        const url = new URL(req.url ?? '/', 'http://localhost')
        await dispatch(req, res, deps, url)
      } catch (err) {
        sendJson(res, 500, { error: sanitizeMessage(err, 'Bridge API error') })
      }
    },
  })
}
