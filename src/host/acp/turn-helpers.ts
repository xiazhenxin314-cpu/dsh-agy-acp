/** Usage parsing and content-block helpers shared by the ACP driver recorder. */
import type { ContentBlock, PromptResponse, ToolCallUpdate } from '@agentclientprotocol/sdk'
import { createToolState, type MergedAcpToolState } from './tool-mapper.js'

/**
 * The exact prompt accounting one ACP `PromptResponse` reported.
 *
 * `inputTokens`/`outputTokens`/`totalTokens` are authoritative and present together.
 * A cache or reasoning bucket is present only when the peer reported a valid count:
 * an absent bucket is unknown, never a claimed zero.
 */
export interface AcpParsedTurnUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly totalTokens: number
  readonly cachedReadTokens?: number
  readonly cachedWriteTokens?: number
  readonly thoughtTokens?: number
}

/** One non-negative safe-integer count, or `undefined` for anything else. */
function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

/** Sum counts without ever leaving the safe-integer range. */
function safeSum(values: readonly number[]): number | undefined {
  let total = 0
  for (const value of values) {
    total += value
    if (!Number.isSafeInteger(total)) return undefined
  }
  return total
}

/**
 * Fold one ACP prompt response into exact turn accounting, or `undefined`.
 *
 * ACP reports the authoritative per-turn counters on the prompt response, so a
 * missing or contradictory payload must stay unknown instead of becoming zeros:
 * input and output are required, a reported total must cover the reported prompt
 * and output, and an absent total is derived only when both cache buckets are
 * authoritative. A malformed optional bucket is left unknown; a reasoning count
 * that exceeds its own output cannot be an output subset and is left unknown too.
 * @param response - resolved ACP prompt response, whose usage is an AGY extension.
 * @returns exact usage with only the buckets the peer actually reported.
 */
export function parsePromptResponseUsage(response: PromptResponse): AcpParsedTurnUsage | undefined {
  const raw = (response as { usage?: unknown }).usage
  if (!raw || typeof raw !== 'object') return undefined
  const u = raw as Record<string, unknown>
  const inputTokens = count(u.inputTokens)
  const outputTokens = count(u.outputTokens)
  if (inputTokens === undefined || outputTokens === undefined) return undefined

  const cachedReadTokens = count(u.cachedReadTokens)
  const cachedWriteTokens = count(u.cachedWriteTokens)
  const reportedThought = count(u.thoughtTokens)
  const thoughtTokens = reportedThought !== undefined && reportedThought <= outputTokens ? reportedThought : undefined

  const reportedTotal = count(u.totalTokens)
  if (u.totalTokens != null && reportedTotal === undefined) return undefined
  let totalTokens: number | undefined
  if (reportedTotal === undefined) {
    // Without a provider total, only both authoritative cache buckets make it exact.
    if (cachedReadTokens === undefined || cachedWriteTokens === undefined) return undefined
    totalTokens = safeSum([inputTokens, cachedReadTokens, cachedWriteTokens, outputTokens])
  } else {
    const knownPrompt = safeSum([
      inputTokens,
      ...cachedReadTokens === undefined ? [] : [cachedReadTokens],
      ...cachedWriteTokens === undefined ? [] : [cachedWriteTokens],
    ])
    const exactPrompt = reportedTotal - outputTokens
    if (knownPrompt === undefined || !Number.isSafeInteger(exactPrompt) || exactPrompt < knownPrompt) return undefined
    if (cachedReadTokens !== undefined && cachedWriteTokens !== undefined && exactPrompt !== knownPrompt) return undefined
    totalTokens = reportedTotal
  }
  if (totalTokens === undefined) return undefined

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    ...(cachedReadTokens === undefined ? {} : { cachedReadTokens }),
    ...(cachedWriteTokens === undefined ? {} : { cachedWriteTokens }),
    ...(thoughtTokens === undefined ? {} : { thoughtTokens }),
  }
}

export function parseUsageUpdate(update: unknown): { used: number; size: number } | undefined {
  const u = update as { used?: unknown; size?: unknown } | undefined
  if (
    typeof u?.used === 'number' && Number.isFinite(u.used) && u.used >= 0
    && typeof u?.size === 'number' && Number.isFinite(u.size) && u.size > 0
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
