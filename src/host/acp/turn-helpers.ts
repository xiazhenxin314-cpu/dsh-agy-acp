/** Usage parsing and content-block helpers shared by the v3 ACP driver recorder. */
import type { ContentBlock, PromptResponse, ToolCallUpdate } from '@agentclientprotocol/sdk'
import { createToolState, type MergedAcpToolState } from './tool-mapper.js'

export interface AcpParsedTurnUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedReadTokens: number
  readonly cachedWriteTokens: number
  readonly thoughtTokens: number
  readonly totalTokens: number
}

export function parsePromptResponseUsage(response: PromptResponse): AcpParsedTurnUsage | undefined {
  const raw = (response as { usage?: unknown }).usage
  if (!raw || typeof raw !== 'object') return undefined
  const u = raw as Record<string, unknown>
  const hasAny =
    typeof u.inputTokens === 'number'
    || typeof u.outputTokens === 'number'
    || typeof u.totalTokens === 'number'
  if (!hasAny) return undefined

  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
  const inputTokens = num(u.inputTokens)
  const outputTokens = num(u.outputTokens)
  const cachedReadTokens = num(u.cachedReadTokens)
  const cachedWriteTokens = num(u.cachedWriteTokens)
  const thoughtTokens = num(u.thoughtTokens)
  const totalTokens = typeof u.totalTokens === 'number' && Number.isFinite(u.totalTokens) && u.totalTokens >= 0
    ? u.totalTokens
    : inputTokens + cachedReadTokens + cachedWriteTokens + outputTokens

  return { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, thoughtTokens, totalTokens }
}

export function parseUsageUpdate(update: unknown): { used: number; size: number } | undefined {
  const u = update as { used?: unknown; size?: unknown } | undefined
  if (
    typeof u?.used === 'number' && Number.isFinite(u.used) && u.used >= 0
    && typeof u.size === 'number' && Number.isFinite(u.size) && u.size > 0
  ) {
    return { used: Math.floor(u.used), size: Math.floor(u.size) }
  }
  return undefined
}

export function isSubagentOrSwarmTool(state: MergedAcpToolState): boolean {
  const name = (state.name ?? '').trim()
  return name === 'invoke_subagent' || name === 'swarm'
}

export function extractContentText(content: ContentBlock): string {
  if (content.type === 'text') return content.text
  if (content.type === 'resource_link') return `[resource: ${content.name ?? content.uri}]`
  if (content.type === 'resource' && 'text' in content.resource) return content.resource.text
  return ''
}

export function createFallbackToolState(upd: ToolCallUpdate): MergedAcpToolState {
  return createToolState({
    toolCallId: upd.toolCallId,
    title: upd.title ?? upd.name ?? 'ACP Tool',
    kind: upd.kind ?? 'other',
    status: upd.status ?? 'in_progress',
    ...(upd.name ? { name: upd.name } : {}),
    ...(upd.content ? { content: upd.content } : {}),
    ...(upd.locations ? { locations: upd.locations } : {}),
    ...(upd.rawInput !== undefined ? { rawInput: upd.rawInput } : {}),
    ...(upd.rawOutput !== undefined ? { rawOutput: upd.rawOutput } : {}),
  })
}
