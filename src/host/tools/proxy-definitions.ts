import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { ACP_PROXY_TOOL_NAMES, type AcpProxyToolName } from '../../shared/constants.js'
import type { AcpToolPresentationMeta } from '../../shared/contracts.js'
import type { TurnBridgeManager } from '../acp/turn-bridge.js'

const DESCRIPTIONS: Record<AcpProxyToolName, string> = {
  acp_read: 'Read-only file inspection executed natively by Antigravity ACP.',
  acp_edit: 'File modification or patch executed natively by Antigravity ACP.',
  acp_execute: 'Shell or process command executed natively by Antigravity ACP.',
  acp_search: 'Codebase or symbol search executed natively by Antigravity ACP.',
  acp_fetch: 'Web or external resource fetch executed natively by Antigravity ACP.',
  acp_think: 'Structured reasoning step executed natively by Antigravity ACP.',
  acp_other: 'General agent action executed natively by Antigravity ACP.',
}

interface ProxyOutputValue {
  readonly ok: boolean
  readonly meta: AcpToolPresentationMeta
}

export function createAcpProxyTools(turnBridge: TurnBridgeManager): ToolDefinition[] {
  return ACP_PROXY_TOOL_NAMES.map((toolName): ToolDefinition => ({
    name: toolName,
    description: DESCRIPTIONS[toolName],
    parameters: {
      type: 'object',
      properties: {
        acpToolCallId: { type: 'string', description: 'ACP toolCallId correlation id.' },
        title: { type: 'string', description: 'Human-readable action summary.' },
        input: { description: 'Raw input payload from ACP tool_call.' },
      },
      required: ['acpToolCallId'],
      additionalProperties: true,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          meta: { type: 'object', additionalProperties: true },
        },
        required: ['ok', 'meta'],
        additionalProperties: true,
      },
      render(_args, value) {
        const v = value as unknown as ProxyOutputValue | undefined
        const meta = v?.meta
        if (!meta) return [{ type: 'text', text: `[${toolName}] settled` }]
        const statusPrefix = meta.status === 'failed' ? '[failed] ' : ''
        const header = `${statusPrefix}${meta.title}`
        const body = meta.outputText?.trim()
        return [{ type: 'text', text: body ? `${header}\n${body}` : header }]
      },
      presentationMeta(_args, value) {
        const v = value as unknown as ProxyOutputValue | undefined
        return (v?.meta ?? {}) as unknown as JsonValue
      },
    },
    isConcurrencySafe() {
      return true
    },
    async execute(args, exec): Promise<ProxyOutputValue> {
      if (!exec.agent) {
        throw new Error(`ACP proxy tool "${toolName}" requires an active agent context`)
      }
      const parsed = (args && typeof args === 'object' ? args : {}) as { acpToolCallId?: string }
      const acpToolCallId = typeof parsed.acpToolCallId === 'string' ? parsed.acpToolCallId : String(exec.callId)
      const meta = await turnBridge.awaitToolSettlement(exec.agent.id, acpToolCallId, exec.signal)
      return {
        ok: meta.status !== 'failed',
        meta,
      }
    },
  }))
}
