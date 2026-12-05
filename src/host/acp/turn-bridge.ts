/** Bridges a continuous ACP `session/prompt` stream into discrete DSH `llm/stream` steps. */
import type { PromptResponse, SessionUpdate, ToolCall, ToolCallUpdate } from '@agentclientprotocol/sdk'
import type { ContentBlock as DshContentBlock, StreamChunk } from '@deepseek-ai/dsh-llm'
import {
  applyToolUpdate,
  buildPresentationMeta,
  createToolState,
  type ExtendedAcpToolMeta,
  type MergedAcpToolState,
} from './tool-mapper.js'
import {
  TOOL_BATCH_WINDOW_MS,
  buildQueuedToolEvent,
  buildSettledToolMeta,
  buildToolCallChunks,
  createFallbackToolState,
  extractContentText,
  isSubagentOrSwarmTool,
  mapPromptErrorReason,
  mapPromptStopReason,
  parsePromptResponseUsage,
  parseUsageUpdate,
  type AcpParsedTurnUsage,
  type BufferedEvent,
  type InFlightTurnHooks,
  type ToolWaiter,
} from './turn-helpers.js'

export { TurnBridgeManager, type AcpParsedTurnUsage, type InFlightTurnHooks } from './turn-helpers.js'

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
      case 'tool_call':
        this.handleToolCall(update)
        return
      case 'tool_call_update':
        this.handleToolCallUpdate(update)
        return
      case 'usage_update': {
        const parsed = parseUsageUpdate(update)
        if (parsed) {
          this.latestContextUsed = parsed.used
          this.latestContextSize = parsed.size
          this.hooks?.onContextUsage?.(parsed)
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

  private enqueueToolCallIfNeeded(state: MergedAcpToolState): void {
    if (this.emittedToolIds.has(state.acpToolCallId)) return
    this.emittedToolIds.add(state.acpToolCallId)
    this.queue.push(buildQueuedToolEvent(state))
    this.scheduleBatchFlush()
    this.notifyPump()
  }

  private handleToolCall(tc: ToolCall): void {
    const state = createToolState(tc)
    this.tools.set(tc.toolCallId, state)
    this.enqueueToolCallIfNeeded(state)
    if (state.status === 'completed' || state.status === 'failed') this.settleTool(state)
    else this.notifyWorkbenchIfTracked(state)
  }

  private handleToolCallUpdate(upd: ToolCallUpdate): void {
    let state = this.tools.get(upd.toolCallId)
    if (!state) {
      state = createFallbackToolState(upd)
      this.tools.set(upd.toolCallId, state)
      this.enqueueToolCallIfNeeded(state)
    } else {
      applyToolUpdate(state, upd)
    }
    if (state.status === 'completed' || state.status === 'failed') this.settleTool(state)
    else this.notifyWorkbenchIfTracked(state)
  }

  private settleTool(state: MergedAcpToolState): void {
    const meta = buildSettledToolMeta(state)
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
    if (this.aborted || signal?.aborted) throw new Error('ACP tool call aborted')
    if (this.promptFinished) {
      const state = this.tools.get(acpToolCallId)
      if (state) {
        const meta = buildSettledToolMeta(state)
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
        if (this.firstTtftMs === null) this.firstTtftMs = Math.max(0, stepFirstTokenAt - stepStartedAt)
        this.totalDecodeMs += Math.max(0, now - stepFirstTokenAt)
      }
    }

    const markFirstToken = (): void => {
      if (stepFirstTokenAt === null) stepFirstTokenAt = Date.now()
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
            reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'AGY ACP turn cancelled' } },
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

        if (emittedToolsInStep && next.kind !== 'tool-call') {
          const closed = closeOpenBlock()
          if (closed) yield closed
          finalizeStepStats()
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }

        this.queue.shift()

        switch (next.kind) {
          case 'thought':
          case 'text': {
            markFirstToken()
            const targetBlockType = next.kind === 'thought' ? 'reasoning' : 'text'
            if (openBlockType !== targetBlockType) {
              const closed = closeOpenBlock()
              if (closed) yield closed
              openBlockType = targetBlockType
              openBlockText = ''
              yield { type: 'block-start', index: blockIndex++, blockType: targetBlockType }
            }
            openBlockText += next.text
            yield next.kind === 'thought'
              ? { type: 'reasoning-delta', index: blockIndex - 1, text: next.text }
              : { type: 'text-delta', index: blockIndex - 1, text: next.text }
            break
          }
          case 'tool-call': {
            const closed = closeOpenBlock()
            if (closed) yield closed
            emittedToolsInStep = true
            for (const c of buildToolCallChunks(blockIndex++, next.toolCallId, next.toolName, next.args)) {
              yield c
            }
            break
          }
          case 'prompt-done': {
            const closed = closeOpenBlock()
            if (closed) yield closed
            finalizeStepStats()
            this.emitTurnCompleteUsageIfReady()
            yield { type: 'finish', reason: mapPromptStopReason(next.stopReason) }
            return
          }
          case 'prompt-error': {
            const closed = closeOpenBlock()
            if (closed) yield closed
            finalizeStepStats()
            yield { type: 'finish', reason: mapPromptErrorReason(next.error) }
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
