/**
 * Bridge ACP `session/request_permission` onto DSH's native approval seam.
 *
 * P0-09 hardening: every grant this module emits is a SINGLE-SHOT grant. One
 * DSH `allowed-once` decision maps to exactly one ACP `allow_once`, and this
 * module never returns `allow_always` — not for `allowed-once`, and not for
 * Turbo / full-access auto-approval. A persistent grant is a widening the ACP
 * peer would keep after the DSH grant has been consumed, so the conservative
 * refusal is to emit `allow_once` (and, when the peer offers no single-shot
 * allow option at all, to fail closed to a rejection instead of widening).
 *
 * Auto-approval (Turbo) likewise grants ONE request at a time: each request is
 * decided from scratch, so nothing survives as an always-grant.
 *
 * @module dsh-agy-acp/host/approval/permission-bridge
 */

import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { mapAcpKindToProxyTool } from '../acp/tool-mapper.js'
import type { AgyAcpPluginConfig } from '../config.js'
import { resolveAgyToolIdentity } from '../journal/tool-identity.js'
import { getOptionalService } from '../service-lookup.js'

/**
 * Per-session auto-approval switches owned by the ACP command bridge. Kept
 * exported through the `set` / `clear` / `get` helpers below until the Stage 1
 * command-bridge refactor owns that state directly.
 */
const sessionTurboOverrides = new Map<string, boolean>()

export function setSessionTurboAutoApprove(sessionId: string, enabled: boolean): void {
  if (!sessionId) return
  sessionTurboOverrides.set(sessionId, enabled)
}

export function getSessionTurboAutoApprove(sessionId: string | undefined | null): boolean | undefined {
  if (!sessionId) return undefined
  return sessionTurboOverrides.get(sessionId)
}

export function clearSessionTurboAutoApprove(sessionId: string): void {
  sessionTurboOverrides.delete(sessionId)
}

export interface BridgeAcpPermissionOptions {
  readonly config?: Partial<AgyAcpPluginConfig>
  readonly turboAutoApprove?: boolean
}

/**
 * Where the current auto-approval came from. Only `'session-override'` is both
 * per-session and revocable, so it is the only source an operator can switch
 * back off for one running session without touching configuration.
 */
export type TurboSource = 'option' | 'session-override' | 'session-policy' | 'global-config' | 'none'

function sessionIdOf(agent: Agent | undefined | null): string | undefined {
  const id = (agent as { id?: unknown } | undefined)?.id
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

interface SessionKnobs {
  sandbox?: unknown
  approval?: unknown
}

/**
 * Fold the session's own durable knob events. Deliberately reads ONLY the two
 * knob events (`sandbox/mode`, `approval/policy`): the `permission/preset`
 * event is a label, and inferring full access from a label alone was a stale
 * untrusted fallback that this module no longer performs.
 */
function readSessionKnobs(agent: Agent | undefined | null): SessionKnobs | undefined {
  const session = (agent as { session?: { snapshotEvents?: () => readonly { type?: string; data?: Record<string, unknown> }[] } } | undefined)?.session
  if (typeof session?.snapshotEvents !== 'function') return undefined
  try {
    const knobs: SessionKnobs = {}
    for (const evt of session.snapshotEvents.call(session)) {
      if (evt.type === 'sandbox/mode') knobs.sandbox = evt.data?.mode
      else if (evt.type === 'approval/policy') knobs.approval = evt.data?.policy
    }
    return knobs
  } catch {
    return undefined
  }
}

/**
 * Resolve why auto-approval is in effect for one agent, most specific first.
 * An explicit caller decision (`turboAutoApprove`) wins outright, including an
 * explicit `false` that vetoes every configured source.
 * @param ctx - plugin context (kept for API compatibility with the Stage 1 wiring).
 * @param agent - the ACP-backed agent asking for permission.
 * @param options - caller override plus plugin config.
 * @returns the winning source, or `'none'` when the request must be asked.
 */
export function resolveTurboSource(
  ctx: Context,
  agent: Agent,
  options?: BridgeAcpPermissionOptions,
): TurboSource {
  if (options?.turboAutoApprove === true) return 'option'
  if (options?.turboAutoApprove === false) return 'none'
  const sessionId = sessionIdOf(agent)
  if (sessionId !== undefined && sessionTurboOverrides.has(sessionId)) {
    return sessionTurboOverrides.get(sessionId) === true ? 'session-override' : 'none'
  }
  const knobs = readSessionKnobs(agent)
  if (knobs?.sandbox === 'danger-full-access' && knobs.approval === 'never') return 'session-policy'
  if (options?.config?.turboAutoApprove?.get?.() === true) return 'global-config'
  return 'none'
}

export function isTurboActiveForAgent(
  ctx: Context,
  agent: Agent,
  options?: BridgeAcpPermissionOptions,
): boolean {
  return resolveTurboSource(ctx, agent, options) !== 'none'
}

type AcpPermissionOption = RequestPermissionRequest['options'][number]

const CANCELLED: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } }

function selected(optionId: string): RequestPermissionResponse {
  return { outcome: { outcome: 'selected', optionId } }
}

function pickOptionId(
  options: readonly AcpPermissionOption[],
  preferredKinds: readonly AcpPermissionOption['kind'][],
): string | undefined {
  for (const kind of preferredKinds) {
    const match = options.find((opt) => opt.kind === kind)
    if (match) return match.optionId
  }
  return undefined
}

/**
 * Deny one request. `reject_once` is preferred over `reject_always` so the
 * refusal also stays single-shot; without any reject option the request is
 * withdrawn rather than answered with something the peer might read as consent.
 */
function denied(options: readonly AcpPermissionOption[]): RequestPermissionResponse {
  const rejectId = pickOptionId(options, ['reject_once', 'reject_always'])
  return rejectId === undefined ? CANCELLED : selected(rejectId)
}

/**
 * Grant exactly one request. This is the module's only allow path: a peer that
 * offers no `allow_once` option gets a refusal, never a widened `allow_always`.
 */
function grantedOnce(options: readonly AcpPermissionOption[]): RequestPermissionResponse {
  const allowId = pickOptionId(options, ['allow_once'])
  return allowId === undefined ? denied(options) : selected(allowId)
}

function permissionOptions(req: RequestPermissionRequest): readonly AcpPermissionOption[] {
  return Array.isArray(req.options) ? req.options : []
}

function resolvePermissionToolName(toolCall: RequestPermissionRequest['toolCall']): string {
  const wireName = typeof toolCall.name === 'string' ? toolCall.name.trim() : ''
  if (wireName.length > 0) {
    return resolveAgyToolIdentity({
      name: wireName,
      kind: toolCall.kind ?? undefined,
      title: toolCall.title ?? undefined,
      rawInput: toolCall.rawInput,
    }).name
  }
  return mapAcpKindToProxyTool(toolCall.kind ?? 'other')
}

/**
 * Bridge one ACP permission request onto DSH's approval seam.
 *
 * Auto-approval short-circuits BEFORE `ctx.approval.request()`: under DSH's
 * `approval/policy: 'never'` the service rejects deterministically, so asking
 * would turn an explicit Turbo / full-access stance into a hard denial. The
 * short-circuit still grants ONE request (`allow_once`), never a persistent grant.
 *
 * All remaining paths fail closed: an absent approval service, a rejected
 * `approval.request()` (for example the pinned service throws when no turn is
 * open, or when either audit append fails), cancellation, and any unknown
 * outcome all end in a rejection or a withdrawn request — never a grant.
 *
 * @param ctx - plugin context carrying the optional `approval` service.
 * @param agent - the ACP-backed agent the decision is made for.
 * @param req - the incoming ACP permission request.
 * @param signal - lifetime of the pending ACP request.
 * @param options - caller override plus plugin config.
 * @returns the ACP response; `selected` carries a `reject_*` option on refusal.
 */
export async function bridgeAcpPermission(
  ctx: Context,
  agent: Agent,
  req: RequestPermissionRequest,
  signal: AbortSignal,
  options?: BridgeAcpPermissionOptions,
): Promise<RequestPermissionResponse> {
  const offered = permissionOptions(req)
  if (signal.aborted) return CANCELLED

  if (resolveTurboSource(ctx, agent, options) !== 'none') {
    return grantedOnce(offered)
  }

  const approval = getOptionalService<Context['approval']>(ctx, 'approval')
  if (!approval) return denied(offered)

  const toolName = resolvePermissionToolName(req.toolCall)
  const title = req.toolCall.title ?? req.toolCall.name ?? toolName
  const callId = brandString<ToolCallId>(req.toolCall.toolCallId)

  let outcome: ApprovalOutcome | undefined
  try {
    outcome = await approval.request({
      agent,
      toolName,
      callId,
      reason: `Antigravity requests permission: ${title}`,
      displayReason: {
        en: `Antigravity requests permission: ${title}`,
        zh: `Antigravity 请求执行权限：${title}`,
      },
      signal,
    })
  } catch {
    // Fail closed: a throwing ask (no open turn, audit append failure, an
    // unloaded service) must deny this request, not escape to the ACP peer.
    return denied(offered)
  }

  if (signal.aborted || outcome === 'cancelled') return CANCELLED
  if (outcome === 'allowed-once') return grantedOnce(offered)
  return denied(offered)
}
