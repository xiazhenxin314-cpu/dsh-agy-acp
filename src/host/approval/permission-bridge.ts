import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-user-approval'
import { mapAcpKindToProxyTool } from '../acp/tool-mapper.js'
import type { AgyAcpPluginConfig } from '../config.js'
import { getOptionalService } from '../service-lookup.js'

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

function pickOptionId(
  options: RequestPermissionRequest['options'],
  preferredKinds: readonly ('allow_once' | 'allow_always' | 'reject_once' | 'reject_always')[],
): string | undefined {
  for (const kind of preferredKinds) {
    const match = options.find((opt) => opt.kind === kind)
    if (match) return match.optionId
  }
  return undefined
}

function isDshFullAccessPolicyActive(ctx: Context, agent: Agent): boolean {
  const sessionId = (agent as { id?: string }).id

  // 1. Check `permissionPresets` service if available.
  const presets = getOptionalService<{ current?(session: unknown): string }>(ctx, 'permissionPresets')
  if (presets && typeof presets.current === 'function' && agent.session) {
    try {
      if (presets.current(agent.session) === 'danger-full-access') return true
    } catch {
      // ignore if projection handle not ready
    }
  }

  // 2. Fold session log events directly for `sandbox/mode` + `approval/policy` (`danger-full-access` + `never`).
  const snapshotEvents = (agent.session as { snapshotEvents?: () => readonly { type?: string; data?: Record<string, unknown> }[] } | undefined)?.snapshotEvents
  if (typeof snapshotEvents === 'function') {
    try {
      let sandbox: unknown
      let approval: unknown
      let preset: unknown
      for (const evt of snapshotEvents.call(agent.session)) {
        if (evt.type === 'sandbox/mode') sandbox = evt.data?.mode
        else if (evt.type === 'approval/policy') approval = evt.data?.policy
        else if (evt.type === 'permission/preset') preset = evt.data?.preset
      }
      if (sandbox === 'danger-full-access' && approval === 'never') return true
      if (sandbox === undefined && approval === undefined && preset === 'danger-full-access') return true
    } catch {
      // ignore snapshot errors
    }
  }

  // 3. Check `ctx.approval.config.policy` if no override on session.
  if (sessionId && sessionTurboOverrides.get(sessionId) === true) return true
  return false
}

export function isTurboActiveForAgent(
  ctx: Context,
  agent: Agent,
  options?: BridgeAcpPermissionOptions,
): boolean {
  if (options?.turboAutoApprove === true) return true
  if (options?.turboAutoApprove === false) return false
  const sessionId = (agent as { id?: string }).id
  if (sessionId && sessionTurboOverrides.has(sessionId)) {
    return sessionTurboOverrides.get(sessionId) === true
  }
  if (isDshFullAccessPolicyActive(ctx, agent)) {
    return true
  }
  return options?.config?.turboAutoApprove?.get?.() === true
}

/**
 * Bridge ACP `session/request_permission` into DSH's native `ctx.approval.request`,
 * or short-circuit with `allow_always`/`allow_once` BEFORE `approval.request()` when
 * per-session Turbo Mode (or DSH `danger-full-access` + `never`) is active.
 */
export async function bridgeAcpPermission(
  ctx: Context,
  agent: Agent,
  req: RequestPermissionRequest,
  signal: AbortSignal,
  options?: BridgeAcpPermissionOptions,
): Promise<RequestPermissionResponse> {
  if (signal.aborted) {
    return { outcome: { outcome: 'cancelled' } }
  }

  // Short-circuit BEFORE `ctx.approval.request()` so DSH's `approval/policy === 'never'`
  // never deterministically rejects requests when Turbo / full-access is enabled.
  if (isTurboActiveForAgent(ctx, agent, options)) {
    const turboAllowId = pickOptionId(req.options, ['allow_always', 'allow_once'])
    if (turboAllowId) {
      return { outcome: { outcome: 'selected', optionId: turboAllowId } }
    }
  }

  const approval = getOptionalService<Context['approval']>(ctx, 'approval')
  if (!approval) {
    // Fail closed when approval service is absent.
    const rejectId = pickOptionId(req.options, ['reject_once', 'reject_always'])
    return rejectId
      ? { outcome: { outcome: 'selected', optionId: rejectId } }
      : { outcome: { outcome: 'cancelled' } }
  }

  const toolKind = req.toolCall.kind ?? 'other'
  const toolName = mapAcpKindToProxyTool(toolKind)
  const title = req.toolCall.title ?? req.toolCall.name ?? toolName
  const callId = brandString<ToolCallId>(req.toolCall.toolCallId)

  const outcome = await approval.request({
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

  if (outcome === 'cancelled' || signal.aborted) {
    return { outcome: { outcome: 'cancelled' } }
  }

  if (outcome === 'allowed-once') {
    const allowId = pickOptionId(req.options, ['allow_once', 'allow_always'])
    if (allowId) {
      return { outcome: { outcome: 'selected', optionId: allowId } }
    }
  }

  const rejectId = pickOptionId(req.options, ['reject_once', 'reject_always'])
  if (rejectId) {
    return { outcome: { outcome: 'selected', optionId: rejectId } }
  }
  return { outcome: { outcome: 'cancelled' } }
}
