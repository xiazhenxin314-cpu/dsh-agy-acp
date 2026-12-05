/** Usage parsing, content-block helpers, stream-chunk builders, and TurnBridgeManager for InFlightAcpTurn. */
import type { ContentBlock, PromptResponse, ToolCallUpdate } from '@agentclientprotocol/sdk'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { FinishReason, StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import {
  buildNativePresentationMeta,
  buildNativeToolArgs,
  resolveNativeToolName,
} from './native-tool-bridge.js'
import {
  buildPresentationMeta,
  createToolState,
  type ExtendedAcpToolMeta,
  type MergedAcpToolState,
} from './tool-mapper.js'
import type { InFlightAcpTurn } from './turn-bridge.js'

export const TOOL_BATCH_WINDOW_MS = 40

export type BufferedEvent =
  | { kind: 'thought'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'tool-call'; toolCallId: string; toolName: string; args: Record<string, unknown> }
  | { kind: 'prompt-done'; stopReason: PromptResponse['stopReason'] }
  | { kind: 'prompt-error'; error: unknown }

export interface ToolWaiter {
  resolve: (meta: ExtendedAcpToolMeta) => void
  reject: (err: unknown) => void
}

export interface AcpParsedTurnUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedReadTokens: number
  readonly cachedWriteTokens: number
  readonly thoughtTokens: number
  readonly totalTokens: number
}

export interface InFlightTurnHooks {
  readonly modelId?: string
  readonly onContextUsage?: (info: { readonly used: number; readonly size: number }) => void
  readonly onTurnCompleteUsage?: (info: {
    readonly usage: AcpParsedTurnUsage
    readonly steps: number
    readonly llmMs: number
    readonly ttftMs: number | null
    readonly decodeMs: number
    readonly contextUsed: number | null
    readonly contextSize: number | null
  }) => void
  readonly onSubagentOrSwarmToolUpdate?: (info: {
    readonly dshSessionId: string
    readonly acpSessionId: string
    readonly state: MergedAcpToolState
    readonly meta: ExtendedAcpToolMeta
  }) => void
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

export function buildSettledToolMeta(state: MergedAcpToolState): ExtendedAcpToolMeta {
  const baseMeta = buildPresentationMeta(state)
  const toolName = resolveNativeToolName(state)
  return buildNativePresentationMeta(toolName, state, baseMeta) as unknown as ExtendedAcpToolMeta
}

export function buildQueuedToolEvent(state: MergedAcpToolState): BufferedEvent {
  const toolName = resolveNativeToolName(state)
  return {
    kind: 'tool-call',
    toolCallId: state.acpToolCallId,
    toolName,
    args: buildNativeToolArgs(toolName, state),
  }
}

export function buildToolCallChunks(
  idx: number,
  toolCallId: string,
  toolName: string,
  args: Record<string, unknown>,
): StreamChunk[] {
  const callId = brandString<ToolCallId>(toolCallId)
  const argsJson = JSON.stringify(args)
  return [
    { type: 'block-start', index: idx, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: idx, id: callId, name: toolName, argumentsDelta: argsJson },
    { type: 'block-end', index: idx, block: { type: 'tool-call', id: callId, name: toolName, arguments: argsJson } },
  ]
}

export function mapPromptStopReason(stopReason: PromptResponse['stopReason']): FinishReason {
  if (stopReason === 'max_tokens') return { kind: 'max-tokens' }
  if (stopReason === 'cancelled') {
    return { kind: 'aborted', failure: { code: 'ABORTED', message: 'AGY ACP turn cancelled' } }
  }
  return { kind: 'stop' }
}

export function mapPromptErrorReason(error: unknown): FinishReason {
  const message = error instanceof Error ? error.message : String(error)
  return { kind: 'error', failure: { code: 'ACP_PROMPT_ERROR', message } }
}

/** Registry tracking live in-flight ACP turns keyed by `${dshSessionId}:${turnNumber}`. */
export class TurnBridgeManager {
  private readonly turns = new Map<string, InFlightAcpTurn>()

  private key(dshSessionId: string, turnNumber: number): string {
    return `${dshSessionId}:${turnNumber}`
  }

  get(dshSessionId: string, turnNumber: number): InFlightAcpTurn | undefined {
    return this.turns.get(this.key(dshSessionId, turnNumber))
  }

  getLatestForSession(dshSessionId: string): InFlightAcpTurn | undefined {
    let latest: InFlightAcpTurn | undefined
    for (const turn of this.turns.values()) {
      if (turn.dshSessionId === dshSessionId && (!latest || turn.turnNumber >= latest.turnNumber)) {
        latest = turn
      }
    }
    return latest
  }

  set(turn: InFlightAcpTurn): void {
    this.turns.set(this.key(turn.dshSessionId, turn.turnNumber), turn)
  }

  delete(dshSessionId: string, turnNumber: number): void {
    this.turns.delete(this.key(dshSessionId, turnNumber))
  }

  async cancelSession(dshSessionId: string): Promise<void> {
    for (const [k, turn] of this.turns) {
      if (turn.dshSessionId === dshSessionId) {
        this.turns.delete(k)
        await turn.cancel()
      }
    }
  }

  async awaitToolSettlement(
    dshSessionId: string,
    acpToolCallId: string,
    signal?: AbortSignal,
  ): Promise<ExtendedAcpToolMeta> {
    const turn = this.getLatestForSession(dshSessionId)
    if (!turn) {
      throw new Error(`No active AGY ACP turn for session "${dshSessionId}"`)
    }
    return turn.awaitToolSettlement(acpToolCallId, signal)
  }
}
