/** One ACP assistant message: exact durable stream plus dense live frames. */

import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  AssistantStreamAccumulator,
  BlockAssembler,
  type AssistantStreamRecord,
  type ContentBlock,
  type LlmAttemptId,
  type StreamChunk,
  type ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type { SessionSeq } from '@deepseek-ai/dsh-session'

/** Advertised tool call identity shared verbatim by its assistant block and its `tool/call` event. */
export interface AdvertisedToolCall {
  readonly callId: ToolCallId
  readonly name: string
  /** Raw arguments JSON exactly as advertised in the assistant `tool-call` block. */
  readonly arguments: string
}

/**
 * Mirrors the canonical agent-loop `AssistantStreamAttempt`: one attempt folds the
 * chunks of one assistant message into the durable compact stream while publishing
 * dense process-local frames, and settles only after the matching Session append
 * committed. ACP rounds arrive as text/thought chunks plus whole tool calls, so an
 * attempt accumulates those into the same chunk protocol the loop consumes.
 */
export class AcpStreamAttempt {
  private readonly accumulator = new AssistantStreamAccumulator()
  private readonly assembler = new BlockAssembler()
  private readonly blockIndexes = new Map<'reasoning' | 'text', number>()
  private nextIndex = 0
  private chunkIndex = 0
  private opened = false
  private terminal = false
  /** Attempt identity unique within this Agent lifecycle. */
  readonly attemptId: LlmAttemptId

  constructor(
    sessionId: string,
    attempt: number,
    private readonly nextRevision: () => number,
    readonly turn: number,
    readonly step: number,
    private readonly emit: (frame: AssistantStreamFrame) => void,
  ) {
    this.attemptId = brandString<LlmAttemptId>(`${sessionId}:${attempt}`)
  }

  /** Whether this attempt already published its terminal frame. */
  get ended(): boolean { return this.terminal }

  /** Number of chunk frames published so far (also the dense next chunk index). */
  get chunkCount(): number { return this.chunkIndex }

  /** Publish the opening marker before the first delivered chunk. */
  start(): void {
    if (this.opened || this.terminal) return
    this.opened = true
    this.emit({ type: 'start', attemptId: this.attemptId, revision: this.nextRevision(), turn: this.turn, step: this.step })
  }

  /** Store one chunk once, then feed durable compaction, assembly, and live publication. */
  push(chunk: StreamChunk): void {
    if (this.terminal) return
    const timed = this.accumulator.push({ time: Date.now(), chunk })
    this.assembler.push(timed.chunk)
    this.emit({ type: 'chunk', attemptId: this.attemptId, revision: this.nextRevision(), index: this.chunkIndex, time: timed.time, chunk: timed.chunk })
    this.chunkIndex += 1
  }

  /** Append one reasoning delta to this attempt's reasoning block. */
  pushThought(text: string): void { this.pushDelta('reasoning', text) }

  /** Append one visible text delta to this attempt's text block. */
  pushText(text: string): void { this.pushDelta('text', text) }

  /** Advertise one whole ACP tool call as a tool-call block and return its exact identity. */
  pushToolCall(input: AdvertisedToolCall): AdvertisedToolCall {
    const index = this.allocate()
    const block: ContentBlock = { type: 'tool-call', id: input.callId, name: input.name, arguments: input.arguments }
    this.push({ type: 'block-start', index, blockType: 'tool-call' })
    this.push({ type: 'tool-call-delta', index, id: input.callId, name: input.name, argumentsDelta: input.arguments })
    this.push({ type: 'block-end', index, block })
    return input
  }

  /** Canonical completed-message blocks from the same chunks. */
  blocks(): ContentBlock[] { return this.assembler.blocks() }

  /** Safe visible prefix when cancellation interrupts the attempt (tool calls omitted). */
  interruptedBlocks(): ContentBlock[] { return this.assembler.interruptedBlocks() }

  /** Exact compact stream for the durable settlement. */
  stream(): AssistantStreamRecord[] { return [...this.accumulator.snapshot()] }

  /**
   * Publish settlement after the matching durable event commits.
   * @param eventType - durable settlement type.
   * @param append - synchronous Session append returning its committed seq.
   */
  settle(eventType: 'assistant/message' | 'assistant/attempt', append: () => SessionSeq): void {
    this.start()
    let seq: SessionSeq
    try {
      seq = append()
    } catch (error: unknown) {
      this.abandon()
      throw error
    }
    this.finish({ kind: 'committed', eventType, seq })
  }

  /** Publish abandonment when no durable attempt event can be committed. */
  abandon(): void { this.finish({ kind: 'abandoned' }) }

  private pushDelta(kind: 'reasoning' | 'text', text: string): void {
    if (!text || this.terminal) return
    let index = this.blockIndexes.get(kind)
    if (index === undefined) {
      index = this.allocate()
      this.blockIndexes.set(kind, index)
    }
    this.push(kind === 'reasoning'
      ? { type: 'reasoning-delta', index, text }
      : { type: 'text-delta', index, text })
  }

  private allocate(): number {
    const index = this.nextIndex
    this.nextIndex += 1
    return index
  }

  private finish(outcome: {
    readonly kind: 'committed'
    readonly eventType: 'assistant/message' | 'assistant/attempt'
    readonly seq: SessionSeq
  } | { readonly kind: 'abandoned' }): void {
    if (this.terminal) return
    this.terminal = true
    this.emit({ type: 'end', attemptId: this.attemptId, revision: this.nextRevision(), index: this.chunkIndex, outcome })
  }
}
