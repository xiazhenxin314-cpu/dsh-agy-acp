/** Shared HTTP JSON helpers, validators, and response builders for `/api/agy-acp/*` routes. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import {
  ACP_SESSION_MODES,
  AGY_PROVIDER_ID,
  API_AUTH_CALLBACK_PATH,
  API_AUTH_LOGIN_PATH,
  API_AUTH_LOGOUT_PATH,
  API_AUTH_STATUS_PATH,
  API_COMMANDS_PATH,
  API_CONFIG_PATH,
  API_PREFIX,
  API_SESSION_OPTIONS_PATH,
  API_STATUS_PATH,
  API_WORKBENCH_ARTIFACT_PATH,
  API_WORKBENCH_PATH,
  API_WORKBENCH_TRANSCRIPT_PATH,
  THEME_IDS,
  type AcpSessionMode,
  type ThemePresetId,
} from '../../shared/constants.js'
import type {
  AgyAuthStatus,
  AgyCommandsSnapshot,
  AgyConfigSnapshot,
  AgyStatusResponse,
  AgyTelemetryProjectionState,
  AgyWorkbenchSnapshot,
  AuthCallbackRequest,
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
import { AuthCallbackValidationError, type AgyAuthManager } from '../acp/auth-manager.js'
import type { AgyProcessPool } from '../acp/process-pool.js'
import type { AcpSessionStore } from '../acp/session-store.js'
import type { AgyAcpPluginConfig } from '../config.js'
import type { FamilyDefaultTracker } from '../gate/rpc-gate.js'
import { getOptionalService } from '../service-lookup.js'
import {
  getSubmodulesStatus,
  isSessionCordisEnabled,
  setSessionCordisEnabled,
} from '../submodules/registry.js'
import { readSessionAgyTelemetry } from '../telemetry/projection.js'
import { isThemesPluginEnabled } from '../theme-state.js'
import { isValidConvId, type AgyBrainReader } from '../workbench/brain-reader.js'


export const MAX_ACCOUNT_REMARK_LEN = 200
export const MAX_HERO_TITLE_LEN = 80
export const MAX_HERO_BADGE_LEN = 32
export const API_TELEMETRY_PATH = `${API_PREFIX}/telemetry`

export async function resolveFallbackDshSelection(ctx: Context): Promise<ModelRouteRef | null> {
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
  readonly sessionStore?: AcpSessionStore
  readonly brainReader?: AgyBrainReader
  readonly getTelemetryProjectionHandle?: () => ProjectionHandle<AgyTelemetryProjectionState> | undefined
  readonly getDesiredModeForSession?: (sessionId: string) => AcpSessionMode
  readonly isSessionLocked?: (sessionId: string) => boolean
  readonly listAgySessionIds?: () => readonly string[]
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

export async function readJsonBody(req: IncomingMessage): Promise<unknown> {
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

export function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === 'object' && !Array.isArray(val)
}

export function isThemePreset(val: unknown): val is ThemePresetId {
  return typeof val === 'string' && (THEME_IDS as readonly string[]).includes(val)
}

export function isAcpSessionMode(val: unknown): val is AcpSessionMode {
  return typeof val === 'string' && (ACP_SESSION_MODES as readonly string[]).includes(val)
}

export function fallbackAuthStatus(remark: string): AgyAuthStatus {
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

export function emptyWorkbenchSnapshot(sessionId: string, acpSessionId: string | null): AgyWorkbenchSnapshot {
  return {
    sessionId,
    acpSessionId,
    coordinatorConversationId: null,
    mode: 'idle',
    swarmTitle: null,
    plan: null,
    members: [],
    board: [],
    subagents: [],
    updatedAt: Date.now(),
  }
}

