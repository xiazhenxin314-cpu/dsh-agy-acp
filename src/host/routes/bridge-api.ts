/**
 * HTTP routes for `@xiaoxia/dsh-agy-acp/bridge` (`/api/agy-acp-bridge/*`).
 *
 * Owner-only (`isOwnerPeer`), strict `$DSH_HOME` directory containment on file
 * browsing and config updates, and fail-closed payload validation (`400`).
 *
 * @module host/routes/bridge-api
 */
import { lstat, readdir, realpath } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import {
  API_BRIDGE_CONFIG_PATH,
  API_BRIDGE_FILES_PATH,
  API_BRIDGE_PREFIX,
  API_BRIDGE_STATE_PATH,
  type BridgeContextItem,
  type BridgeFileEntry,
  type BridgeFilesResponse,
  type BridgeStateResponse,
  type UpdateBridgeConfigRequest,
} from '../../shared/bridge-contracts.js'
import type { AdapterSupervisor, ThirdPartyBridgeAdapter } from '../bridge/adapter-contract.js'
import {
  isMarkdownPath,
  isPathWithinRoot,
  resolveContextFilePath,
  resolveScopedDirectoryPath,
  type BridgeConfigStore,
} from '../bridge/config-store.js'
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function validateBoolMap(raw: unknown, fieldName: string): { ok: true; value: Record<string, boolean> } | { ok: false; error: string } {
  if (!isPlainRecord(raw)) return { ok: false, error: `${fieldName} must be an object` }
  const out: Record<string, boolean> = {}
  for (const [k, v] of Object.entries(raw)) {
    const key = k.trim()
    if (!key) return { ok: false, error: `${fieldName} contains empty key` }
    if (typeof v !== 'boolean') return { ok: false, error: `${fieldName}.${key} must be a boolean` }
    out[key] = v
  }
  return { ok: true, value: out }
}

function validateUpdatePayload(
  raw: Record<string, unknown>,
  dshHome: string,
  defaultContextDir: string,
): { ok: true; value: UpdateBridgeConfigRequest } | { ok: false; error: string } {
  const out: { tools?: UpdateBridgeConfigRequest['tools']; context?: UpdateBridgeConfigRequest['context'] } = {}

  if (raw.tools !== undefined) {
    if (!isPlainRecord(raw.tools)) return { ok: false, error: 'tools must be an object' }
    const toolsOut: {
      cordisDefaultEnabled?: boolean
      selectedPresetId?: string | null
      presetTools?: Record<string, boolean>
      thirdPartyTools?: Record<string, boolean>
    } = {}
    if (raw.tools.cordisDefaultEnabled !== undefined) {
      if (typeof raw.tools.cordisDefaultEnabled !== 'boolean') {
        return { ok: false, error: 'tools.cordisDefaultEnabled must be a boolean' }
      }
      toolsOut.cordisDefaultEnabled = raw.tools.cordisDefaultEnabled
    }
    if (raw.tools.selectedPresetId !== undefined) {
      if (raw.tools.selectedPresetId !== null && typeof raw.tools.selectedPresetId !== 'string') {
        return { ok: false, error: 'tools.selectedPresetId must be a string or null' }
      }
      toolsOut.selectedPresetId = typeof raw.tools.selectedPresetId === 'string'
        ? (raw.tools.selectedPresetId.trim() || null)
        : null
    }
    if (raw.tools.presetTools !== undefined) {
      const checked = validateBoolMap(raw.tools.presetTools, 'tools.presetTools')
      if (!checked.ok) return checked
      toolsOut.presetTools = checked.value
    }
    if (raw.tools.thirdPartyTools !== undefined) {
      const checked = validateBoolMap(raw.tools.thirdPartyTools, 'tools.thirdPartyTools')
      if (!checked.ok) return checked
      toolsOut.thirdPartyTools = checked.value
    }
    out.tools = toolsOut
  }

  if (raw.context !== undefined) {
    if (!isPlainRecord(raw.context)) return { ok: false, error: 'context must be an object' }
    if (raw.context.items !== undefined) {
      if (!Array.isArray(raw.context.items)) return { ok: false, error: 'context.items must be an array' }
      const items: BridgeContextItem[] = []
      const seen = new Set<string>()
      for (let i = 0; i < raw.context.items.length; i += 1) {
        const entry = raw.context.items[i]
        if (!isPlainRecord(entry)) return { ok: false, error: `context.items[${i}] must be an object` }
        if (typeof entry.id !== 'string' || !entry.id.trim()) {
          return { ok: false, error: `context.items[${i}].id must be a non-empty string` }
        }
        const id = entry.id.trim()
        if (seen.has(id)) return { ok: false, error: `Duplicate context item id: ${id}` }
        if (typeof entry.enabled !== 'boolean') {
          return { ok: false, error: `context.items[${i}].enabled must be a boolean` }
        }
        if (typeof entry.order !== 'number' || !Number.isFinite(entry.order)) {
          return { ok: false, error: `context.items[${i}].order must be a finite number` }
        }
        const order = Math.trunc(entry.order)
        if (entry.kind === 'file') {
          if (typeof entry.filePath !== 'string' || !isMarkdownPath(entry.filePath)) {
            return { ok: false, error: `context.items[${i}].filePath must be a single .md file path` }
          }
          if (!resolveContextFilePath(dshHome, defaultContextDir, entry.filePath)) {
            return { ok: false, error: `context.items[${i}].filePath is outside $DSH_HOME` }
          }
          if (entry.label !== undefined && typeof entry.label !== 'string') {
            return { ok: false, error: `context.items[${i}].label must be a string` }
          }
          const label = typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : undefined
          seen.add(id)
          items.push({ kind: 'file', id, enabled: entry.enabled, order, filePath: entry.filePath.trim(), ...(label ? { label } : {}) })
        } else if (entry.kind === 'plugin') {
          if (typeof entry.sectionId !== 'string' || !entry.sectionId.trim()) {
            return { ok: false, error: `context.items[${i}].sectionId must be a non-empty string` }
          }
          if (typeof entry.adapterId !== 'string' || !entry.adapterId.trim()) {
            return { ok: false, error: `context.items[${i}].adapterId must be a non-empty string` }
          }
          const sourceLabel = typeof entry.sourceLabel === 'string' && entry.sourceLabel.trim()
            ? entry.sourceLabel.trim()
            : entry.adapterId.trim()
          seen.add(id)
          items.push({
            kind: 'plugin',
            id,
            enabled: entry.enabled,
            order,
            sectionId: entry.sectionId.trim(),
            adapterId: entry.adapterId.trim(),
            sourceLabel,
          })
        } else {
          return { ok: false, error: `context.items[${i}].kind must be "file" or "plugin"` }
        }
      }
      out.context = { items }
    }
  }

  return { ok: true, value: out }
}

async function buildStatePayload(deps: BridgeRouteDeps): Promise<BridgeStateResponse> {
  const config = await deps.store.load()
  const discovered = await discoverToolsForSettings(deps.ctx, config, deps.adapters, deps.supervisor)
  const contextViews = await buildBridgeContextViews({
    config,
    dshHome: deps.store.getDshHome(),
    defaultContextDir: deps.store.getDefaultContextDir(),
    activeAdapterIds: discovered.activeAdapterIds,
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

async function listMarkdownDirectory(
  deps: BridgeRouteDeps,
  requestedDir: string | null,
): Promise<{ status: 200; body: BridgeFilesResponse } | { status: 403; body: { error: string } }> {
  const dshHome = deps.store.getDshHome()
  const targetDir = resolveScopedDirectoryPath(dshHome, deps.store.getDefaultContextDir(), requestedDir)
  if (!targetDir) {
    return { status: 403, body: { error: 'Directory is outside $DSH_HOME' } }
  }

  let realRoot: string
  try {
    realRoot = await realpath(dshHome)
  } catch {
    realRoot = resolve(dshHome)
  }

  const entries: BridgeFileEntry[] = []
  try {
    const realTargetDir = await realpath(targetDir)
    if (!isPathWithinRoot(realRoot, realTargetDir)) {
      return { status: 403, body: { error: 'Directory symlink escapes $DSH_HOME' } }
    }
    const names = await readdir(realTargetDir)
    for (const name of names) {
      if (name.startsWith('.')) continue
      const fullPath = join(realTargetDir, name)
      try {
        const entryReal = await realpath(fullPath)
        if (!isPathWithinRoot(realRoot, entryReal)) continue
        const info = await lstat(entryReal)
        if (info.isDirectory()) {
          entries.push({ name, path: fullPath, kind: 'dir' })
        } else if (info.isFile() && isMarkdownPath(name) && isMarkdownPath(entryReal)) {
          entries.push({ name, path: fullPath, kind: 'file', byteSize: info.size })
        }
      } catch {
        // Ignore unreadable or broken entries.
      }
    }
  } catch {
    // Directory may not exist yet on a fresh `$DSH_HOME`; return empty list cleanly.
  }

  entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1))
  return { status: 200, body: { dir: targetDir, dshHome, entries } }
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
    const validated = validateUpdatePayload(payload, deps.store.getDshHome(), deps.store.getDefaultContextDir())
    if (!validated.ok) return sendJson(res, 400, { error: validated.error })
    await deps.store.update(validated.value)
    return sendJson(res, 200, await buildStatePayload(deps))
  }
  if (req.method === 'GET' && url.pathname === API_BRIDGE_FILES_PATH) {
    const result = await listMarkdownDirectory(deps, url.searchParams.get('dir'))
    return sendJson(res, result.status, result.body)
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
        const rawMessage = err instanceof Error ? err.message : String(err)
        deps.ctx.logger?.warn(`dsh-agy-acp/bridge API error: ${rawMessage}`)
        if (!res.headersSent) {
          sendJson(res, 500, { error: sanitizeMessage(rawMessage, 'Bridge API error') })
        }
      }
    },
  })
}
