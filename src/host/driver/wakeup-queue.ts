/**
 * Non-user Reactive Wakeup channel for DSH subagent notifications on AGY ACP
 * sessions (`subagent-settled` and child `agent-message`).
 *
 * - Completely separate from `agent.inbox` (`QueueDock`) so user prompt editing
 *   and deletion UI never collides with system subagent notifications.
 * - Parent-turn Stop (`cancelSession`) does NOT suppress subagent wakeups,
 *   matching DSH's native semantics: running subagents can still wake a stopped
 *   main session upon settlement or `send_message(lead)`.
 * - Coalesces multiple notifications arriving while AGY is busy into one batch
 *   message so the main session never suffers a wakeup storm.
 * - Uses non-destructive claim/commit/requeue so a synchronous maintenance race
 *   or transient pre-commit failure never drops buffered notifications.
 * - Clears cleanly on `releaseSession(id)` and `dispose()`.
 *
 * @module host/driver/wakeup-queue
 */
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { SubagentWakeupEvent } from '../subagents-host.js'

const SUBAGENT_WAKE_SOURCES = new Set<string>(['agent-message', 'subagent-settled'])
const MAX_PRECOMMIT_RETRIES = 2

export function isSubagentWakeupMessage(message: UserMessage | undefined): boolean {
  const kind = (message?.source as { readonly kind?: string } | undefined)?.kind
  return typeof kind === 'string' && SUBAGENT_WAKE_SOURCES.has(kind)
}

export function buildSubagentWakeupMessage(event: SubagentWakeupEvent): UserMessage {
  // Preserve DSH's standard non-user source shape (`subagent-settled` / `agent-message`).
  const source = (event.kind === 'agent-message'
    ? { kind: 'agent-message', form: 'relay', from: event.childName }
    : { kind: 'subagent-settled', form: 'notice', childId: event.childId, childName: event.childName }
  ) as unknown as UserMessage['source']
  return createUserMessage({
    content: [{ type: 'text', text: event.text }],
    source,
  })
}

function extractText(message: UserMessage): string {
  const parts: string[] = []
  for (const block of message.content) {
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push(block.text.trim())
    }
  }
  return parts.join('\n')
}

export interface ClaimedWakeupBatch {
  readonly message: UserMessage
  readonly rawMessages: readonly UserMessage[]
  readonly preCommitRetries: number
}

export class AcpWakeupQueue {
  private readonly pending = new Map<string, UserMessage[]>()
  private readonly inFlight = new Set<string>()
  private readonly retryCounts = new Map<string, number>()
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private disposed = false

  enqueue(sessionId: string, message: UserMessage): boolean {
    if (this.disposed) return false
    let bucket = this.pending.get(sessionId)
    if (!bucket) {
      bucket = []
      this.pending.set(sessionId, bucket)
    }
    bucket.push(message)
    return true
  }

  hasPending(sessionId: string): boolean {
    return (this.pending.get(sessionId)?.length ?? 0) > 0 && !this.retryTimers.has(sessionId)
  }

  isClaiming(sessionId: string): boolean {
    return this.inFlight.has(sessionId)
  }

  /** Non-destructively claim and coalesce buffered notifications for one ACP wakeup turn. */
  claimBatch(sessionId: string): ClaimedWakeupBatch | undefined {
    if (this.disposed || this.inFlight.has(sessionId)) return undefined
    const bucket = this.pending.get(sessionId)
    if (!bucket || bucket.length === 0) return undefined
    this.pending.delete(sessionId)
    this.inFlight.add(sessionId)
    const preCommitRetries = this.retryCounts.get(sessionId) ?? 0
    if (bucket.length === 1) {
      return { message: bucket[0]!, rawMessages: bucket, preCommitRetries }
    }
    const mergedText = bucket.map(extractText).filter(Boolean).join('\n\n---\n\n')
    const last = bucket[bucket.length - 1]!
    const message = createUserMessage({
      content: [{ type: 'text', text: mergedText || '(subagent notification)' }],
      source: last.source,
    })
    return { message, rawMessages: bucket, preCommitRetries }
  }

  /** Commit a claimed batch once the ACP turn has accepted it. */
  commitClaimed(sessionId: string): void {
    this.inFlight.delete(sessionId)
    this.retryCounts.delete(sessionId)
  }

  /** Requeue a claimed batch at the front of `pending` after a synchronous launch race or transient pre-commit failure. */
  requeueClaimed(
    sessionId: string,
    batch: ClaimedWakeupBatch,
    options?: { readonly countPreCommitRetry?: boolean; readonly retryAfterMs?: number; readonly onRetry?: () => void },
  ): boolean {
    this.inFlight.delete(sessionId)
    if (this.disposed) return false
    if (options?.countPreCommitRetry) {
      const next = batch.preCommitRetries + 1
      if (next > MAX_PRECOMMIT_RETRIES) {
        this.retryCounts.delete(sessionId)
        return false
      }
      this.retryCounts.set(sessionId, next)
    }
    const existing = this.pending.get(sessionId)
    this.pending.set(sessionId, existing ? [...batch.rawMessages, ...existing] : [...batch.rawMessages])
    if (options?.retryAfterMs !== undefined && options.onRetry) {
      const prev = this.retryTimers.get(sessionId)
      if (prev) clearTimeout(prev)
      const timer = setTimeout(() => {
        this.retryTimers.delete(sessionId)
        if (!this.disposed) options.onRetry?.()
      }, Math.max(0, options.retryAfterMs))
      timer.unref?.()
      this.retryTimers.set(sessionId, timer)
    }
    return true
  }

  releaseSession(sessionId: string): void {
    this.pending.delete(sessionId)
    this.inFlight.delete(sessionId)
    this.retryCounts.delete(sessionId)
    const timer = this.retryTimers.get(sessionId)
    if (timer) {
      clearTimeout(timer)
      this.retryTimers.delete(sessionId)
    }
  }

  dispose(): void {
    this.disposed = true
    this.pending.clear()
    this.inFlight.clear()
    this.retryCounts.clear()
    for (const timer of this.retryTimers.values()) clearTimeout(timer)
    this.retryTimers.clear()
  }
}
