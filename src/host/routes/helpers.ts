/** Shared HTTP JSON helpers, validators, and response builders for `/api/agy-acp/*` routes. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import {
  ACP_SESSION_MODES,
  AGY_PROVIDER_ID,
  API_PREFIX,
  HERO_ASCII_CELL_SIZES,
  HERO_ASCII_COLOR_MODES,
  HERO_ASCII_LAYOUTS,
  THEME_IDS,
  type AcpSessionMode,
  type HeroAsciiCellSize,
  type HeroAsciiColorMode,
  type HeroAsciiLayout,
  type ThemePresetId,
} from '../../shared/constants.js'
import type {
  AgyAuthStatus,
  AgyConfigSnapshot,
  AgyTelemetryProjectionState,
  AgyWorkbenchSnapshot,
  ModelRouteRef,
} from '../../shared/contracts.js'
import type { AgyAuthManager } from '../acp/auth-manager.js'
import type { AgyProcessPool } from '../acp/process-pool.js'
import type { AcpSessionStore } from '../acp/session-store.js'
import type { AgyAcpPluginConfig } from '../config.js'
import type { FamilyDefaultTracker } from '../gate/family-defaults.js'
import { getOptionalService } from '../service-lookup.js'
import type { AgyBrainReader } from '../workbench/brain-reader.js'

export const MAX_ACCOUNT_REMARK_LEN = 200
export const MAX_HERO_TITLE_LEN = 80
export const MAX_HERO_BADGE_LEN = 32
/** Longest accepted engine, model, provider, or reasoning-effort token. */
export const MAX_ENGINE_FIELD_LEN = 200
/** Longest accepted `sessionId` value. */
export const MAX_SESSION_ID_LEN = 200
export const API_TELEMETRY_PATH = `${API_PREFIX}/telemetry`

/** Control characters that never belong in a token, header, or log line. */
const UNSAFE_TEXT = /[\u0000-\u001f\u007f]/g

/**
 * Owner-only admission shape of a Host Peer: the caller identity is fixed by
 * the connection layer and no wire field can set it. Structural, so the route
 * reader never depends on the full PeerScope.
 */
export interface WebRoutePeer {
  readonly principal?: { readonly kind?: string } | undefined
}

/** Whether this Peer is the local owner; a missing Peer or any other Principal is denied. */
export function isOwnerPeer(peer: WebRoutePeer | undefined): boolean {
  return peer?.principal?.kind === 'owner'
}

/**
 * Public message safe to return to the Client or write to a header: strips
 * control characters, bounds the length, and falls back when unusable.
 */
export function sanitizeMessage(value: unknown, fallback: string, maxLen = 200): string {
  if (typeof value !== 'string') return fallback
  const text = value.replace(UNSAFE_TEXT, ' ').trim()
  if (!text) return fallback
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text
}

/** Trimmed, bounded, control-free token; `undefined` for anything else. */
export function readBoundedToken(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text || text.length > MAX_ENGINE_FIELD_LEN || /[\u0000-\u001f\u007f]/.test(text)) return undefined
  return text
}

/** Trimmed, bounded, control-free session id; `undefined` for anything else. */
export function readSessionId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text || text.length > MAX_SESSION_ID_LEN || /[\u0000-\u001f\u007f]/.test(text)) return undefined
  return text
}

/** Read one JSON object body, answering the public 400 when the shape is wrong. */
export async function readJsonRecord(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<Record<string, unknown> | undefined> {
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

/** Config flags shared by the status payload and the POST /config response. */
export function readSharedConfigFields(deps: ApiRouteDeps) {
  return {
    soulMemoryEnabled: deps.config.soulMemoryEnabled?.get?.() ?? true,
    cordisDefaultEnabled: deps.config.cordisDefaultEnabled?.get?.() ?? false,
    presentEnabled: deps.config.presentEnabled?.get?.() ?? true,
    forwardWorkspaceInstructions: deps.config.forwardWorkspaceInstructions?.get?.() ?? true,
    acpPermissionMode: deps.config.acpPermissionMode?.get?.() ?? 'default',
    turboAutoApprove: deps.config.turboAutoApprove?.get?.() ?? false,
    hideHeroPresetInAgy: deps.config.hideHeroPresetInAgy?.get?.() ?? true,
    filterSidebarByEngine: deps.config.filterSidebarByEngine?.get?.() ?? false,
    staticVisualMode: deps.config.staticVisualMode?.get?.() ?? false,
    heroAsciiEnabled: deps.config.heroAsciiEnabled?.get?.() ?? true,
    heroAsciiLayout: deps.config.heroAsciiLayout?.get?.() ?? 'twins-diagonal',
    heroAsciiColorMode: deps.config.heroAsciiColorMode?.get?.() ?? 'mono-tint',
    heroAsciiCellSize: deps.config.heroAsciiCellSize?.get?.() ?? 10,
    heroTitle: deps.config.heroTitle?.get?.() ?? '',
    heroBadge: deps.config.heroBadge?.get?.() ?? '',
    accountRemark: deps.config.accountRemark?.get?.() ?? '',
  }
}

/** The configured snapshot every config-changing route echoes, never a fixed literal. */
export function readConfigSnapshot(deps: ApiRouteDeps): AgyConfigSnapshot {
  const dshTheme = deps.config.dshTheme?.get?.() ?? deps.config.activeTheme?.get?.() ?? 'dsh-native'
  const agyTheme = deps.config.agyTheme?.get?.() ?? deps.config.agyAutoTheme?.get?.() ?? 'gemini-optical'
  return {
    dshTheme,
    agyTheme,
    activeTheme: dshTheme,
    agyAutoLink: deps.config.agyAutoLink?.get?.() ?? true,
    agyAutoTheme: agyTheme,
    manualOverride: deps.config.manualOverride?.get?.() ?? false,
    ...readSharedConfigFields(deps),
  }
}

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
  /**
   * Authoritative session lookup plus ownership check for this Peer. Absent or
   * throwing means every session-scoped route fails closed.
   */
  readonly authorizeSession?: (sessionId: string) => Promise<boolean>
  /**
   * Host-owned engine switch: lock gate, sticky defaults, ACP link sync, and
   * persistence all live in the wiring, never in the route.
   */
  readonly changeSessionEngine?: (sessionId: string, input: SessionEngineInput) => Promise<SessionEngineResult>
}

/** Validated engine change the route hands to the Host wiring. */
export interface SessionEngineInput {
  readonly engine: 'dsh' | 'agy-acp'
  readonly model?: string
  readonly provider?: string
  readonly reasoningEffort?: string | null
}

/** Outcome the Host wiring reports for one engine change. */
export interface SessionEngineResult {
  readonly status: 200 | 400 | 404 | 409 | 503
  readonly error?: string
  /** 'live' when the choice reached a live peer, 'deferred' when only recorded. */
  readonly applied?: 'live' | 'deferred'
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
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

export function isHeroAsciiLayout(value: unknown): value is HeroAsciiLayout {
  return typeof value === 'string' && (HERO_ASCII_LAYOUTS as readonly string[]).includes(value)
}

export function isHeroAsciiColorMode(value: unknown): value is HeroAsciiColorMode {
  return typeof value === 'string' && (HERO_ASCII_COLOR_MODES as readonly string[]).includes(value)
}

export function isHeroAsciiCellSize(value: unknown): value is HeroAsciiCellSize {
  return typeof value === 'number' && (HERO_ASCII_CELL_SIZES as readonly number[]).includes(value)
}

export const CONFIG_ENUM_VALIDATORS = [
  ['acpPermissionMode', isAcpSessionMode],
  ['heroAsciiLayout', isHeroAsciiLayout],
  ['heroAsciiColorMode', isHeroAsciiColorMode],
  ['heroAsciiCellSize', isHeroAsciiCellSize],
] as const
