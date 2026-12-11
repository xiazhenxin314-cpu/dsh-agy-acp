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
 * - Clears cleanly on `releaseSession(id)` and `dispose()`.
 *
 * @module host/driver/wakeup-queue
 */
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { SubagentWakeupEvent } from '../subagents-host.js'

const SUBAGENT_WAKE_SOURCES = new Set<string>(['agent-message', 'subagent-settled'])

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

export class AcpWakeupQueue {
  private readonly pending = new Map<string, UserMessage[]>()
  private readonly inFlight = new Set<string>()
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
    return (this.pending.get(sessionId)?.length ?? 0) > 0
  }

  isClaiming(sessionId: string): boolean {
    return this.inFlight.has(sessionId)
  }

  /** Pop and coalesce all buffered subagent notifications for one ACP wakeup turn. */
  takeBatch(sessionId: string): UserMessage | undefined {
    if (this.disposed || this.inFlight.has(sessionId)) return undefined
    const bucket = this.pending.get(sessionId)
    if (!bucket || bucket.length === 0) return undefined
    this.pending.delete(sessionId)
    this.inFlight.add(sessionId)
    if (bucket.length === 1) return bucket[0]
    const mergedText = bucket.map(extractText).filter(Boolean).join('\n\n---\n\n')
    const last = bucket[bucket.length - 1]!
    return createUserMessage({
      content: [{ type: 'text', text: mergedText || '(subagent notification)' }],
      source: last.source,
    })
  }

  clearClaiming(sessionId: string): void {
    this.inFlight.delete(sessionId)
  }

  releaseSession(sessionId: string): void {
    this.pending.delete(sessionId)
    this.inFlight.delete(sessionId)
  }

  dispose(): void {
    this.disposed = true
    this.pending.clear()
    this.inFlight.clear()
  }
}
