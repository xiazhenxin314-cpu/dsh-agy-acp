/**
 * Non-interrupting prompt queue and native steering probe for AGY ACP sessions.
 *
 * Aligns with DSH's native `agent.inbox` (`nextTurn` -> `placement: 'queued'` in
 * `QueueDock`; `nextStep` user messages -> `placement: 'steering'`, held outside
 * `QueueDock` with no row-level dock visibility) so `SessionState.queue`,
 * `observeState`, `updateQueue` (`edit` / `remove` / `steer`), and `requestId`
 * idempotency all work without ever interrupting a running or parked ACP prompt.
 *
 * @module host/driver/prompt-queue
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, Inbox, InboxTarget } from '@deepseek-ai/dsh-agent'
import type {
  SessionPromptRequest,
  SessionUpdateQueueRequest,
  SessionUpdateQueueValue,
} from '@deepseek-ai/dsh-api-session-controller'
import { freezeMessage, type MessageId, type UserMessage } from '@deepseek-ai/dsh-llm'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'

/** Native steering capability probe result for an ACP session. */
export type AcpSteeringMode = 'injected' | 'promptRequired'

/**
 * Capability boundary for mid-turn steering.
 *
 * Returns `'promptRequired'` until `agy acp` declares a native `_session/steering`
 * extension, so callers always queue non-interruptively instead of issuing `session/cancel`.
 */
export interface AcpSteeringProbe {
  canSteer(agent: Agent): AcpSteeringMode
}

export const defaultAcpSteeringProbe: AcpSteeringProbe = {
  canSteer: () => 'promptRequired',
}

/** Subset of DSH's native {@link Inbox} used for non-interrupting queue operations. */
type QueueInbox = Pick<Inbox, 'nextTurn' | 'nextStep' | 'append' | 'replace' | 'remove'>

interface FileUploadsRetireLike {
  retirePrompt?(agent: Agent, rpcId: string): void
}

function optionalFileUploads(ctx: Context): FileUploadsRetireLike | undefined {
  const withGet = ctx as unknown as { get?: (key: string) => unknown }
  if (typeof withGet.get === 'function') {
    try { return withGet.get('fileUploads') as FileUploadsRetireLike | undefined } catch { return undefined }
  }
  return (ctx as unknown as Record<string, unknown>).fileUploads as FileUploadsRetireLike | undefined
}

function hasTextContent(content: readonly { readonly type?: unknown; readonly text?: unknown }[]): boolean {
  return content.some(block => block.type === 'text' && typeof block.text === 'string' && block.text.trim().length > 0)
}

function createMemoryInbox(): QueueInbox {
  const nextTurn: UserMessage[] = []
  const nextStep: UserMessage[] = []
  return {
    get nextTurn() { return nextTurn },
    get nextStep() { return nextStep },
    append(target: InboxTarget, message: UserMessage) {
      if (target === 'next-step') nextStep.push(message)
      else nextTurn.push(message)
    },
    replace(id: MessageId, message: UserMessage) {
      const turnIdx = nextTurn.findIndex(m => m.id === id)
      if (turnIdx >= 0) { nextTurn[turnIdx] = message; return true }
      const stepIdx = nextStep.findIndex(m => m.id === id)
      if (stepIdx >= 0) { nextStep[stepIdx] = message; return true }
      return false
    },
    remove(id: MessageId) {
      const turnIdx = nextTurn.findIndex(m => m.id === id)
      if (turnIdx >= 0) { nextTurn.splice(turnIdx, 1); return true }
      const stepIdx = nextStep.findIndex(m => m.id === id)
      if (stepIdx >= 0) { nextStep.splice(stepIdx, 1); return true }
      return false
    },
  }
}

export class AcpPromptQueue {
  private readonly fallbackInboxes = new WeakMap<Agent, QueueInbox>()
  private readonly suppressedDrain = new Set<string>()
  private readonly inFlightRequestIds = new Map<string, Set<string>>()
  private readonly claimingIds = new Map<string, MessageId>()
  private readonly probe: AcpSteeringProbe

  constructor(private readonly ctx: Context, probe: AcpSteeringProbe = defaultAcpSteeringProbe) {
    this.probe = probe
  }

  canSteer(agent: Agent): AcpSteeringMode {
    return this.probe.canSteer(agent)
  }

  private inboxOf(agent: Agent): QueueInbox {
    // Use DSH's strongly-typed `agent.inbox` directly without casting; only fall back for minimal unit-test stubs.
    if (agent.inbox !== undefined) return agent.inbox
    let fallback = this.fallbackInboxes.get(agent)
    if (fallback === undefined) {
      fallback = createMemoryInbox()
      this.fallbackInboxes.set(agent, fallback)
    }
    return fallback
  }

  trackInFlightRequest(sessionId: string, requestId: string | undefined): () => void {
    if (!requestId) return () => {}
    let set = this.inFlightRequestIds.get(sessionId)
    if (set === undefined) { set = new Set(); this.inFlightRequestIds.set(sessionId, set) }
    set.add(requestId)
    return () => {
      const current = this.inFlightRequestIds.get(sessionId)
      if (!current) return
      current.delete(requestId)
      if (current.size === 0) this.inFlightRequestIds.delete(sessionId)
    }
  }

  hasRequestId(agent: Agent, requestId: string): boolean {
    if (this.inFlightRequestIds.get(agent.id)?.has(requestId)) return true
    const inbox = this.inboxOf(agent)
    const matches = (message: UserMessage): boolean =>
      message.source.kind === 'user' && 'rpcId' in message.source && message.source.rpcId === requestId
    return inbox.nextStep.some(matches) || inbox.nextTurn.some(matches)
  }

  hasPending(agent: Agent): boolean {
    const inbox = this.inboxOf(agent)
    return inbox.nextStep.some(m => m.source.kind === 'user') || inbox.nextTurn.length > 0
  }

  /** Record a validated prompt in `agent.inbox` without interrupting active/parked work. */
  enqueue(agent: Agent, message: UserMessage, mode?: SessionPromptRequest['mode']): void {
    const target: InboxTarget = mode === 'steer' ? 'next-step' : 'next-turn'
    this.inboxOf(agent).append(target, message)
    this.suppressedDrain.delete(agent.id)
  }

  /**
   * Dequeue the next prompt to run once the session settles naturally:
   * user `'steering'` entries (`nextStep`, FIFO) take precedence over `'queued'` (`nextTurn`, FIFO).
   */
  peekNext(agent: Agent): UserMessage | undefined {
    const inbox = this.inboxOf(agent)
    return inbox.nextStep.find(m => m.source.kind === 'user') ?? inbox.nextTurn[0]
  }

  markClaiming(sessionId: string, id: MessageId): void { this.claimingIds.set(sessionId, id) }
  clearClaiming(sessionId: string, id: MessageId): void { if (this.claimingIds.get(sessionId) === id) this.claimingIds.delete(sessionId) }
  removeById(agent: Agent, id: MessageId): void { this.inboxOf(agent).remove(id) }

  retireMessage(agent: Agent, message: UserMessage): void {
    const source = message.source
    if (source.kind === 'user' && 'rpcId' in source && typeof source.rpcId === 'string') {
      optionalFileUploads(this.ctx)?.retirePrompt?.(agent, source.rpcId)
    }
  }

  dequeueNext(agent: Agent): UserMessage | undefined {
    const chosen = this.peekNext(agent)
    if (chosen === undefined) return undefined
    this.inboxOf(agent).remove(chosen.id)
    return chosen
  }

  /** Suppress automatic drain after an explicit Stop (`cancelSession` / `agy-wait` stop). */
  suppressDrain(sessionId: string): void {
    this.suppressedDrain.add(sessionId)
  }

  allowDrain(sessionId: string): void {
    this.suppressedDrain.delete(sessionId)
  }

  shouldDrain(agent: Agent): boolean {
    return !this.suppressedDrain.has(agent.id) && this.hasPending(agent)
  }

  /** Apply native DSH `updateQueue` (`edit` / `remove` / `steer`) without calling `agent.steer()`. */
  updateQueue(agent: Agent, request: SessionUpdateQueueRequest, acceptingSteer: boolean): SessionUpdateQueueValue {
    if (request.action.kind === 'edit') {
      if (request.action.content.some(block => block.type !== 'text')) {
        throw new RemoteError(
          'session/attachment-invalid',
          'queue edits accept text content only',
          { reason: 'QUEUE_EDIT_NON_TEXT' },
        )
      }
      if (!hasTextContent(request.action.content)) {
        throw new RemoteError(
          'gateway/bad-request',
          'queue edit content must include non-whitespace text',
          {},
        )
      }
    }
    const inbox = this.inboxOf(agent)
    const nextTurn = inbox.nextTurn.find(m => m.id === request.itemId)
    const nextStep = inbox.nextStep.find(m => m.id === request.itemId)
    const located = nextTurn === undefined
      ? nextStep === undefined ? undefined : { target: 'next-step' as const, message: nextStep }
      : { target: 'next-turn' as const, message: nextTurn }
    if (located === undefined || this.claimingIds.get(agent.id) === request.itemId) {
      throw new RemoteError('session/queue-item-not-found', 'queued item is no longer pending', { itemId: request.itemId })
    }
    const { target, message } = located
    if (request.action.kind === 'steer' && (target !== 'next-turn' || !acceptingSteer)) {
      throw new RemoteError('session/steer-unavailable', 'current turn no longer accepts steering', { itemId: request.itemId })
    }
    switch (request.action.kind) {
      case 'edit':
        inbox.replace(request.itemId, freezeMessage<UserMessage>({
          ...message,
          content: [...request.action.content],
        }))
        break
      case 'remove': {
        inbox.remove(request.itemId)
        const source = message.source
        if (source.kind === 'user' && 'rpcId' in source && typeof source.rpcId === 'string') {
          optionalFileUploads(this.ctx)?.retirePrompt?.(agent, source.rpcId)
        }
        break
      }
      case 'steer':
        // Promote within inbox without invoking `agent.steer()`, which would wake the native DSH loop.
        inbox.remove(request.itemId)
        inbox.append('next-step', message)
        break
    }
    return { accepted: true }
  }

  releaseSession(sessionId: string): void {
    this.suppressedDrain.add(sessionId)
    this.inFlightRequestIds.delete(sessionId)
    this.claimingIds.delete(sessionId)
  }

  dispose(): void {
    this.suppressedDrain.clear()
    this.inFlightRequestIds.clear()
    this.claimingIds.clear()
  }
}
