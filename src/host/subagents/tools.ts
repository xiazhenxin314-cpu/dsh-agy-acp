/**
 * MCP tool descriptors and settlement text formatters for `@xiaoxia/dsh-agy-acp/subagents`.
 *
 * @module host/subagents/tools
 */
import type { McpBridgeCallResult, McpBridgeToolDescriptor } from '../mcp/mcp-bridge.js'

export interface SubagentResultLike {
  readonly output?: readonly { readonly type?: string; readonly text?: string }[]
  readonly structured?: unknown
  readonly diagnostic?: string
  readonly stopReason?: string
}

export const DSH_SUBAGENT_TOOL_NAMES = new Set<string>([
  'dsh_subagent_list_models',
  'dsh_subagent_spawn',
  'dsh_subagent_send_message',
  'dsh_subagent_list',
  'dsh_subagent_interrupt',
])

export const DSH_SUBAGENT_TOOL_DESCRIPTORS: readonly McpBridgeToolDescriptor[] = [
  {
    name: 'dsh_subagent_list_models',
    description:
      'List DSH ctx.llm models available for spawning DSH multi-provider subagents, together with the currently configured default subagent model.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'dsh_subagent_spawn',
    description:
      'Asynchronously spawn a DSH native subagent (ReactLoopAgent) using a DSH ctx.llm provider/model. Returns immediately with the child handle; when the subagent finishes, its result is delivered back asynchronously.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Complete self-contained task instruction for the DSH subagent.' },
        label: { type: 'string', description: 'Short task title shown in the DSH sidebar subagent tree.' },
        name: { type: 'string', description: 'Optional lowercase identifier (1-32 letters/digits/hyphens, not "lead").' },
        provider: { type: 'string', description: 'Optional DSH provider id; must be paired with `model`. Omit to use the configured default.' },
        model: { type: 'string', description: 'Optional DSH model id; requires `provider`.' },
        reasoning_effort: { type: 'string', description: 'Optional reasoning effort id for the selected model.' },
        agent_preset: { type: 'string', description: 'Optional DSH agent preset id.' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_subagent_send_message',
    description: 'Send a follow-up message or steering instruction to an existing DSH subagent in this session tree.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Subagent name (e.g. "agent-1") or child session id.' },
        message: { type: 'string', description: 'Message text to deliver to the subagent.' },
      },
      required: ['target', 'message'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_subagent_list',
    description: 'List all DSH subagents (and grandchildren) belonging to the current session tree.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'dsh_subagent_interrupt',
    description: 'Interrupt an active DSH subagent in this session tree by name or child session id.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Subagent name or child session id to interrupt.' },
      },
      required: ['target'],
      additionalProperties: false,
    },
  },
]

export function textResult(text: string, isError = false): McpBridgeCallResult {
  return { ...(isError ? { isError: true } : {}), content: [{ type: 'text', text }] }
}

export function extractResultText(result: SubagentResultLike): string {
  const parts: string[] = []
  if (Array.isArray(result.output)) {
    for (const block of result.output) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        parts.push(block.text.trim())
      }
    }
  }
  if (parts.length === 0 && result.structured !== undefined) {
    try { parts.push(JSON.stringify(result.structured, null, 2)) } catch { /* ignore */ }
  }
  if (result.diagnostic && result.diagnostic.trim()) {
    parts.push(`[diagnostic] ${result.diagnostic.trim()}`)
  }
  return parts.join('\n\n') || '(no text output)'
}

export function formatSettlementWakeup(
  childName: string,
  childId: string,
  provider: string,
  model: string,
  result: SubagentResultLike,
): string {
  const status = result.stopReason || 'completed'
  const body = extractResultText(result)
  return [
    `[DSH Subagent Settled] name=${childName} id=${childId} model=${provider}/${model} status=${status}`,
    body,
  ].join('\n\n')
}
