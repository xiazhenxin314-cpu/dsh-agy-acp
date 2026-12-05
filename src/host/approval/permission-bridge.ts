import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-user-approval'
import { mapAcpKindToProxyTool } from '../acp/tool-mapper.js'
import { getOptionalService } from '../service-lookup.js'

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

/**
 * Bridge ACP `session/request_permission` into DSH's native `ctx.approval.request`.
 * Must be called while an Agent turn is open (`turn/start` committed).
 */
export async function bridgeAcpPermission(
  ctx: Context,
  agent: Agent,
  req: RequestPermissionRequest,
  signal: AbortSignal,
): Promise<RequestPermissionResponse> {
  if (signal.aborted) {
    return { outcome: { outcome: 'cancelled' } }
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
    reason: `AGY ACP requests permission: ${title}`,
    displayReason: {
      en: `AGY ACP requests permission: ${title}`,
      zh: `AGY ACP 请求执行权限：${title}`,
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
