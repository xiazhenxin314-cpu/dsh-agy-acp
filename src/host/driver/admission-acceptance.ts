/**
 * Prompt acceptance recovery for one standalone ACP (AGY) Session.
 *
 * A retried browser prompt must observe the turn its earlier attempt already
 * admitted instead of running it twice, so this module reads the durable Session log
 * the way the pinned Session Controller does. Kept beside `./admission` because that
 * module owns the writing side of the same contract.
 *
 * @module host/driver/admission-acceptance
 */

import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller'
import type { Session } from '@deepseek-ai/dsh-session'

/** One session log event as acceptance recovery reads it. */
interface SessionEventLike {
  readonly type?: string
  readonly seq?: number
  readonly data?: unknown
}

/** Structural face of the `Session` members acceptance recovery needs. */
interface SessionView {
  snapshotEvents?(fromSeq?: number): readonly SessionEventLike[]
  readonly seq?: number
  readonly inheritedEventCount?: number
}

/** Per-Session acceptance index; the log stays the recovery source. */
interface AcceptanceIndex {
  offset: number
  messages: Set<unknown>
  requests: Set<unknown>
}

const acceptance = new WeakMap<Session, AcceptanceIndex>()

/** Read one plain record, or `undefined` for any other value. */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/** Read the messages one inbox splice inserted. */
function insertedMessages(data: unknown): readonly unknown[] {
  const inserted = asRecord(data)?.inserted
  return Array.isArray(inserted) ? inserted : []
}

/**
 * Whether one prompt request id already entered this Session's log.
 * Mirrors the Controller's acceptance recovery: inbox splices and user messages are
 * scanned in log order, a message is counted once by identity, fork-inherited messages
 * are not new requests in the child, and only `user`/`retry` sources carrying an
 * `rpcId` count. A retried prompt therefore observes its accepted turn instead of
 * running it twice.
 * @param session - Session whose durable log is read.
 * @param requestId - client-minted prompt identity to look for.
 * @returns whether that request id was already accepted.
 */
export function hasAcceptedRequest(session: Session, requestId: SessionRequestId): boolean {
  let index = acceptance.get(session)
  if (index === undefined) {
    index = { offset: 0, messages: new Set(), requests: new Set() }
    acceptance.set(session, index)
  }
  const view = session as unknown as SessionView
  const inherited = typeof view.inheritedEventCount === 'number' ? view.inheritedEventCount : 0
  const events = typeof view.snapshotEvents === 'function' ? view.snapshotEvents.call(session, index.offset) : []
  let lastSeq: number | undefined
  for (const event of events) {
    const seq = typeof event?.seq === 'number' ? event.seq : undefined
    // A test double may answer the whole log; production answers only unseen events.
    if (seq !== undefined) {
      lastSeq = seq
      if (seq < index.offset) continue
    }
    if (event?.type !== 'agent/inbox/spliced' && event?.type !== 'user/message') continue
    const messages = event.type === 'agent/inbox/spliced' ? insertedMessages(event.data) : [event.data]
    for (const message of messages) {
      const record = asRecord(message)
      if (record === undefined) continue
      if (typeof record.id === 'string') {
        if (index.messages.has(record.id)) continue
        index.messages.add(record.id)
      }
      if (seq !== undefined && seq < inherited) continue
      const source = asRecord(record.source)
      if ((source?.kind === 'user' || source?.kind === 'retry') && source.rpcId !== undefined) {
        index.requests.add(source.rpcId)
      }
    }
  }
  if (typeof view.seq === 'number') index.offset = Math.max(index.offset, view.seq)
  else if (lastSeq !== undefined) index.offset = Math.max(index.offset, lastSeq + 1)
  return index.requests.has(requestId)
}
