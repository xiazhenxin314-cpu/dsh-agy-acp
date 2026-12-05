import type { ContentBlock, PromptResponse, SessionUpdate, ToolCall, ToolCallUpdate } from '@agentclientprotocol/sdk'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ContentBlock as DshContentBlock, StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { AcpProxyToolName } from '../../shared/constants.js'
import type { AcpToolPresentationMeta } from '../../shared/contracts.js'
import {
  applyToolUpdate,
  buildPresentationMeta,
  createToolState,
  mapAcpKindToProxyTool,
  type ExtendedAcpToolMeta,
  type MergedAcpToolState,
} from './tool-mapper.js'

const TOOL_BATCH_WINDOW_MS = 40

type BufferedEvent =
  | { kind: 'thought'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'tool-call'; toolCallId: string; proxyTool: AcpProxyToolName; title: string; rawInput: unknown }
  | { kind: 'prompt-done'; stopReason: PromptResponse['stopReason'] }
  | { kind: 'prompt-error'; error: unknown }

interface ToolWaiter {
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

function parsePromptResponseUsage(response: PromptResponse): AcpParsedTurnUsage | undefined {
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

  return {
    inputTokens,
    outputTokens,
    cachedReadTokens,
    cachedWriteTokens,
    thoughtTokens,
    totalTokens,
  }
}

function isSubagentOrSwarmTool(state: MergedAcpToolState): boolean {
  const name = (state.name ?? '').trim()
  return name === 'invoke_subagent' || name === 'swarm'
}

/**
 * Coordinates one continuous ACP `session/prompt` turn across 1..N DSH `ReactLoopAgent` steps.
 *
 * Step 1 emits thinking/text until the first ACP `tool_call` burst (debounced 40ms for parallel calls),
 * closes the step with `finish: { kind: 'tool-calls' }`, and lets DSH run `tools.execute()` on our
 * zero-execution proxy tools (which await `tool_call_update` terminal status). Subsequent steps
 * resume pumping buffered events from the same `InFlightAcpTurn` until `session/prompt` completes.
 *
 * Telemetry discipline: NEVER emits `StreamChunk { type: 'usage' }` for `agy-acp` turns so native
 * `ContextMeter` remains dormant and `compaction-basic` never suffers Kx false-compaction.
 */
export class InFlightAcpTurn {
  private readonly queue: BufferedEvent[] = []
  private readonly tools = new Map<string, MergedAcpToolState>()
  private readonly settledMeta = new Map<string, ExtendedAcpToolMeta>()
  private readonly toolWaiters = new Map<string, ToolWaiter>()
  private readonly emittedToolIds = new Set<string>()
  private wakePump: (() => void) | undefined
  private batchTimer: ReturnType<typeof setTimeout> | undefined
  private batchFlushed = false
  private promptFinished = false
  private aborted = false

  private latestContextUsed: number | null = null
  private latestContextSize: number | null = null
  private promptUsage: AcpParsedTurnUsage | undefined
  private completedSteps = 0
  private totalLlmMs = 0
  private firstTtftMs: number | null = null
  private totalDecodeMs = 0
  private turnTelemetryEmitted = false

  constructor(
    readonly dshSessionId: string,
    readonly turnNumber: number,
    readonly acpSessionId: string,
    private readonly cancelRemote: () => Promise<void>,
    private readonly hooks?: InFlightTurnHooks,
  ) {}

  private notifyPump(): void {
    const wake = this.wakePump
    this.wakePump = undefined
    wake?.()
  }

  private waitForEvent(signal?: AbortSignal): Promise<void> {
    if (this.queue.length > 0 || this.aborted || signal?.aborted) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      const onAbort = (): void => {
        signal?.removeEventListener('abort', onAbort)
        if (this.wakePump === done) this.wakePump = undefined
        resolve()
      }
      const done = (): void => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }
      this.wakePump = done
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  private scheduleBatchFlush(): void {
    if (this.batchTimer !== undefined) return
    this.batchFlushed = false
    this.batchTimer = setTimeout(() => {
      this.batchTimer = undefined
      this.batchFlushed = true
      this.notifyPump()
    }, TOOL_BATCH_WINDOW_MS)
  }

  private flushBatchImmediately(): void {
    if (this.batchTimer !== undefined) {
      clearTimeout(this.batchTimer)
      this.batchTimer = undefined
    }
    this.batchFlushed = true
    this.notifyPump()
  }

  onUpdate(update: SessionUpdate): void {
    switch (update.sessionUpdate) {
      case 'agent_thought_chunk': {
        const text = extractContentText(update.content)
        if (text) {
          this.queue.push({ kind: 'thought', text })
          this.notifyPump()
        }
        return
      }
      case 'agent_message_chunk': {
        const text = extractContentText(update.content)
        if (text) {
          this.queue.push({ kind: 'text', text })
          this.notifyPump()
        }
        return
      }
      case 'tool_call': {
        this.handleToolCall(update)
        return
      }
      case 'tool_call_update': {
        this.handleToolCallUpdate(update)
        return
      }
      case 'usage_update': {
        const u = update as unknown as { used?: unknown; size?: unknown }
        if (
          typeof u.used === 'number'
          && Number.isFinite(u.used)
          && u.used >= 0
          && typeof u.size === 'number'
          && Number.isFinite(u.size)
          && u.size > 0
        ) {
          this.latestContextUsed = Math.floor(u.used)
          this.latestContextSize = Math.floor(u.size)
          this.hooks?.onContextUsage?.({
            used: this.latestContextUsed,
            size: this.latestContextSize,
          })
        }
        return
      }
      default:
        return
    }
  }

  private notifyWorkbenchIfTracked(state: MergedAcpToolState, meta?: ExtendedAcpToolMeta): void {
    if (!isSubagentOrSwarmTool(state) || !this.hooks?.onSubagentOrSwarmToolUpdate) return
    this.hooks.onSubagentOrSwarmToolUpdate({
      dshSessionId: this.dshSessionId,
      acpSessionId: this.acpSessionId,
      state,
      meta: meta ?? buildPresentationMeta(state),
    })
  }

  private handleToolCall(tc: ToolCall): void {
    const state = createToolState(tc)
    this.tools.set(tc.toolCallId, state)

    if (!this.emittedToolIds.has(tc.toolCallId)) {
      this.emittedToolIds.add(tc.toolCallId)
      this.queue.push({
        kind: 'tool-call',
        toolCallId: tc.toolCallId,
        proxyTool: mapAcpKindToProxyTool(state.kind),
        title: state.title,
        rawInput: state.rawInput ?? {},
      })
      this.scheduleBatchFlush()
      this.notifyPump()
    }

    if (state.status === 'completed' || state.status === 'failed') {
      this.settleTool(state)
    } else {
      this.notifyWorkbenchIfTracked(state)
    }
  }

  private handleToolCallUpdate(upd: ToolCallUpdate): void {
    let state = this.tools.get(upd.toolCallId)
    if (!state) {
      state = createToolState({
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
      this.tools.set(upd.toolCallId, state)
      if (!this.emittedToolIds.has(upd.toolCallId)) {
        this.emittedToolIds.add(upd.toolCallId)
        this.queue.push({
          kind: 'tool-call',
          toolCallId: upd.toolCallId,
          proxyTool: mapAcpKindToProxyTool(state.kind),
          title: state.title,
          rawInput: state.rawInput ?? {},
        })
        this.scheduleBatchFlush()
        this.notifyPump()
      }
    } else {
      applyToolUpdate(state, upd)
    }

    if (state.status === 'completed' || state.status === 'failed') {
      this.settleTool(state)
    } else {
      this.notifyWorkbenchIfTracked(state)
    }
  }

  private settleTool(state: MergedAcpToolState): void {
    const meta = buildPresentationMeta(state)
    this.settledMeta.set(state.acpToolCallId, meta)
    this.notifyWorkbenchIfTracked(state, meta)
    const waiter = this.toolWaiters.get(state.acpToolCallId)
    if (waiter) {
      this.toolWaiters.delete(state.acpToolCallId)
      waiter.resolve(meta)
    }
  }

  onPromptComplete(response: PromptResponse): void {
    this.promptFinished = true
    this.promptUsage = parsePromptResponseUsage(response)
    this.flushBatchImmediately()
    for (const [id, state] of this.tools) {
      if (!this.settledMeta.has(id)) {
        if (state.status === 'pending' || state.status === 'in_progress') {
          state.status = response.stopReason === 'cancelled' ? 'failed' : 'completed'
        }
        this.settleTool(state)
      }
    }
    this.queue.push({ kind: 'prompt-done', stopReason: response.stopReason })
    this.notifyPump()
  }

  onPromptError(error: unknown): void {
    this.promptFinished = true
    this.flushBatchImmediately()
    for (const [id, waiter] of this.toolWaiters) {
      this.toolWaiters.delete(id)
      waiter.reject(error)
    }
    this.queue.push({ kind: 'prompt-error', error })
    this.notifyPump()
  }

  async cancel(): Promise<void> {
    if (this.aborted) return
    this.aborted = true
    this.flushBatchImmediately()
    for (const [id, waiter] of this.toolWaiters) {
      this.toolWaiters.delete(id)
      waiter.reject(new Error('ACP tool call cancelled'))
    }
    this.notifyPump()
    await this.cancelRemote().catch(() => {})
  }

  async awaitToolSettlement(acpToolCallId: string, signal?: AbortSignal): Promise<ExtendedAcpToolMeta> {
    const existing = this.settledMeta.get(acpToolCallId)
    if (existing) return existing
    if (this.aborted || signal?.aborted) {
      throw new Error('ACP tool call aborted')
    }
    if (this.promptFinished) {
      const state = this.tools.get(acpToolCallId)
      if (state) {
        const meta = buildPresentationMeta(state)
        this.settledMeta.set(acpToolCallId, meta)
        return meta
      }
      throw new Error(`ACP turn finished before tool "${acpToolCallId}" settled`)
    }

    return new Promise<ExtendedAcpToolMeta>((resolve, reject) => {
      const onAbort = (): void => {
        signal?.removeEventListener('abort', onAbort)
        this.toolWaiters.delete(acpToolCallId)
        void this.cancel()
        reject(new Error('ACP tool call aborted'))
      }
      this.toolWaiters.set(acpToolCallId, {
        resolve: (meta) => {
          signal?.removeEventListener('abort', onAbort)
          resolve(meta)
        },
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort)
          reject(err)
        },
      })
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  get isDone(): boolean {
    return this.promptFinished && this.queue.length === 0
  }

  get isAborted(): boolean {
    return this.aborted
  }

  private emitTurnCompleteUsageIfReady(): void {
    if (this.turnTelemetryEmitted || !this.promptUsage) return
    this.turnTelemetryEmitted = true
    this.hooks?.onTurnCompleteUsage?.({
      usage: this.promptUsage,
      steps: Math.max(1, this.completedSteps),
      llmMs: this.totalLlmMs,
      ttftMs: this.firstTtftMs,
      decodeMs: this.totalDecodeMs,
      contextUsed: this.latestContextUsed,
      contextSize: this.latestContextSize,
    })
  }

  /** Pump one DSH ReactLoopAgent step worth of StreamChunks. */
  async *pumpStep(signal?: AbortSignal): AsyncIterable<StreamChunk> {
    let blockIndex = 0
    let openBlockType: 'reasoning' | 'text' | null = null
    let openBlockText = ''
    let emittedToolsInStep = false

    const stepStartedAt = Date.now()
    let stepFirstTokenAt: number | null = null
    let stepStatsRecorded = false

    const finalizeStepStats = (): void => {
      if (stepStatsRecorded) return
      stepStatsRecorded = true
      const now = Date.now()
      this.completedSteps += 1
      this.totalLlmMs += Math.max(0, now - stepStartedAt)
      if (stepFirstTokenAt !== null) {
        if (this.firstTtftMs === null) {
          this.firstTtftMs = Math.max(0, stepFirstTokenAt - stepStartedAt)
        }
        this.totalDecodeMs += Math.max(0, now - stepFirstTokenAt)
      }
    }

    const markFirstToken = (): void => {
      if (stepFirstTokenAt === null) {
        stepFirstTokenAt = Date.now()
      }
    }

    const closeOpenBlock = (): StreamChunk | null => {
      if (openBlockType === null) return null
      const block: DshContentBlock = { type: openBlockType, text: openBlockText }
      const chunk: StreamChunk = { type: 'block-end', index: blockIndex - 1, block }
      openBlockType = null
      openBlockText = ''
      return chunk
    }

    const onSignalAbort = (): void => {
      void this.cancel()
    }
    signal?.addEventListener('abort', onSignalAbort, { once: true })

    try {
      while (true) {
        if (signal?.aborted || this.aborted) {
          const closed = closeOpenBlock()
          if (closed) yield closed
          finalizeStepStats()
          yield {
            type: 'finish',
            reason: {
              kind: 'aborted',
              failure: { code: 'ABORTED', message: 'AGY ACP turn cancelled' },
            },
          }
          return
        }

        const next = this.queue[0]
        if (!next) {
          if (emittedToolsInStep && (this.batchFlushed || this.promptFinished)) {
            const closed = closeOpenBlock()
            if (closed) yield closed
            finalizeStepStats()
            yield { type: 'finish', reason: { kind: 'tool-calls' } }
            return
          }
          await this.waitForEvent(signal)
          continue
        }

        // If we already emitted tool-calls in this step and the next buffered item is non-tool output
        // or the batch window elapsed, close this step so DSH executes those tools before streaming Step N+1.
        if (emittedToolsInStep && next.kind !== 'tool-call') {
          const closed = closeOpenBlock()
          if (closed) yield closed
          finalizeStepStats()
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }

        this.queue.shift()

        switch (next.kind) {
          case 'thought': {
            markFirstToken()
            if (openBlockType !== 'reasoning') {
              const closed = closeOpenBlock()
              if (closed) yield closed
              openBlockType = 'reasoning'
              openBlockText = ''
              yield { type: 'block-start', index: blockIndex++, blockType: 'reasoning' }
            }
            openBlockText += next.text
            yield { type: 'reasoning-delta', index: blockIndex - 1, text: next.text }
            break
          }
          case 'text': {
            markFirstToken()
            if (openBlockType !== 'text') {
              const closed = closeOpenBlock()
              if (closed) yield closed
              openBlockType = 'text'
              openBlockText = ''
              yield { type: 'block-start', index: blockIndex++, blockType: 'text' }
            }
            openBlockText += next.text
            yield { type: 'text-delta', index: blockIndex - 1, text: next.text }
            break
          }
          case 'tool-call': {
            const closed = closeOpenBlock()
            if (closed) yield closed
            emittedToolsInStep = true
            const idx = blockIndex++
            const callId = brandString<ToolCallId>(next.toolCallId)
            const argsJson = JSON.stringify({
              acpToolCallId: next.toolCallId,
              title: next.title,
              input: next.rawInput,
            })
            yield { type: 'block-start', index: idx, blockType: 'tool-call' }
            yield {
              type: 'tool-call-delta',
              index: idx,
              id: callId,
              name: next.proxyTool,
              argumentsDelta: argsJson,
            }
            yield {
              type: 'block-end',
              index: idx,
              block: {
                type: 'tool-call',
                id: callId,
                name: next.proxyTool,
                arguments: argsJson,
              },
            }
            break
          }
          case 'prompt-done': {
            const closed = closeOpenBlock()
            if (closed) yield closed
            finalizeStepStats()
            this.emitTurnCompleteUsageIfReady()
            const reasonKind = next.stopReason === 'max_tokens'
              ? { kind: 'max-tokens' as const }
              : next.stopReason === 'cancelled'
                ? { kind: 'aborted' as const, failure: { code: 'ABORTED', message: 'AGY ACP turn cancelled' } }
                : { kind: 'stop' as const }
            yield { type: 'finish', reason: reasonKind }
            return
          }
          case 'prompt-error': {
            const closed = closeOpenBlock()
            if (closed) yield closed
            finalizeStepStats()
            const message = next.error instanceof Error ? next.error.message : String(next.error)
            yield {
              type: 'finish',
              reason: {
                kind: 'error',
                failure: { code: 'ACP_PROMPT_ERROR', message },
              },
            }
            return
          }
        }
      }
    } finally {
      finalizeStepStats()
      signal?.removeEventListener('abort', onSignalAbort)
    }
  }
}

function extractContentText(content: ContentBlock): string {
  if (content.type === 'text') return content.text
  if (content.type === 'resource_link') return `[resource: ${content.name ?? content.uri}]`
  if (content.type === 'resource' && 'text' in content.resource) return content.resource.text
  return ''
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
      if (turn.dshSessionId === dshSessionId) {
        if (!latest || turn.turnNumber >= latest.turnNumber) latest = turn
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
