/**
 * The one Session.append seam of the native journal, plus its two latches.
 *
 * Everything the plugin writes into a DSH session goes through `createAppender`:
 * it reads back the committed seq (a Session that returns no seq did not commit),
 * and it remembers the first failure forever. After that first failure no later
 * event may be appended on top of a history that may already be torn.
 *
 * The same module owns the "turn left open" registry and the valid-close-or-leave-open
 * policy: closing an incomplete tool pair would make that step durable as if it had
 * finished. Do not guess a result to close it; fence live admission and let the
 * installed log reader apply its open-tail recovery on reload.
 *
 * @module host/journal/append
 */

import type { TurnEndReason } from '@deepseek-ai/dsh-session'
import type { SessionAppendLike } from './recorder-types.js'

/** The first append failure this journal remembers: its error and the event type. */
export interface AppendFailure {
  readonly error: unknown
  readonly type: string
}

/** The one code a turn carries when its own events could not be persisted. */
const ACP_APPEND_FAILED = 'ACP_APPEND_FAILED'

/** The truthful message carried by that same error tail. */
const ACP_APPEND_FAILED_MESSAGE = 'Antigravity turn events could not be persisted.'

/** The reason for the one error tail a journal may write after an append failure. */
export function turnAppendFailureReason(): TurnEndReason {
  return { kind: 'error', error: { message: ACP_APPEND_FAILED_MESSAGE, code: ACP_APPEND_FAILED } }
}

/** Sessions whose last ACP turn ended without a durable `turn/end`. */
const leftOpenTurns = new WeakSet<object>()

/** Record one Session whose ACP turn tail could not be closed validly. */
export function markTurnLeftOpen(session: object): void {
  leftOpenTurns.add(session)
}

/**
 * Whether this Session's previous ACP turn ended without a durable `turn/end`.
 *
 * An open tail is retained and repaired by the pinned reader, but this process can
 * no longer address it: the next `turn/start` would not match the still-open turn.
 * Every later admission therefore refuses until the Session is reloaded.
 */
export function isTurnLeftOpen(session: object | undefined): boolean {
  return session !== undefined && leftOpenTurns.has(session)
}

/** The committed seq one append returned, or a thrown failure. */
export interface AppendedEvent {
  readonly seq: number
}

/** One appender over a Session, with its first-failure latch. */
export interface EventAppender {
  append(type: string, data: unknown, surfaceOp?: 'append'): AppendedEvent
  /** The first failure, once one happened; never cleared. */
  readonly failure: AppendFailure | undefined
  readonly failed: boolean
}

/**
 * Build the single append seam over one Session.
 *
 * `surfaceOp` is only passed for surface events; the Session rejects it elsewhere.
 * A missing or non-integer committed seq is treated as a failed append, so no
 * caller can build on an event the log did not receive.
 */
export function createAppender(session: SessionAppendLike): EventAppender {
  let failure: AppendFailure | undefined
  return {
    append(type: string, data: unknown, surfaceOp?: 'append'): AppendedEvent {
      try {
        const event = surfaceOp === 'append'
          ? session.append(type, data, { surfaceOp })
          : session.append(type, data)
        const seq = (event as { seq?: unknown } | undefined)?.seq
        if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) {
          throw new Error(`dsh-agy-acp: "${type}" append returned no committed Session seq`)
        }
        return { seq }
      } catch (error: unknown) {
        failure ??= { error, type }
        throw error
      }
    },
    get failure(): AppendFailure | undefined { return failure },
    get failed(): boolean { return failure !== undefined },
  }
}

/** What a failed journal may append next, if anything. */
export type FailedTailPlan = 'close-step-then-turn' | 'close-turn' | 'left-open' | 'nothing'

/** The durable facts that decide whether a failed tail can be closed validly. */
export interface FailedTailInput {
  readonly failure: AppendFailure | undefined
  /** Whether `turn/start` committed; `turn/end` without it would be rejected. */
  readonly turnCommitted: boolean
  readonly stepOpen: boolean
  /** Whether an advertised or emitted tool call is still unsettled. */
  readonly unresolvedCall: boolean
}

/**
 * Decide the only legal next append for a failed tail.
 * @param input - the journal's own bookkeeping at failure time.
 * @returns the boundary pair to append, or why nothing may be appended.
 */
export function planFailedTail(input: FailedTailInput): FailedTailPlan {
  const { failure } = input
  if (failure === undefined || !input.turnCommitted) return 'nothing'
  if (input.stepOpen) {
    if (failure.type === 'step/end' || input.unresolvedCall) return 'left-open'
    return 'close-step-then-turn'
  }
  // A settled step still forbids turn/end while an advertised call is unresolved.
  return failure.type === 'turn/end' || input.unresolvedCall ? 'left-open' : 'close-turn'
}

/**
 * A failure that was not an append leaves the same open tail when a turn
 * committed: remember that, then report why nothing could be written for it.
 */
export function abandonWithoutAppendFailure(turnCommitted: boolean, session: object): Error {
  if (turnCommitted) markTurnLeftOpen(session)
  return new Error('dsh-agy-acp: journal finished without an append failure')
}

/** Whether an advertised or emitted call is still unsettled (a legal step/end forbids one). */
export function hasUnresolvedCall(
  calls: Iterable<{ readonly settled: boolean; readonly advertised?: unknown; readonly emitted?: boolean }>,
): boolean {
  for (const call of calls) {
    if (!call.settled && (call.advertised !== undefined || call.emitted === true)) return true
  }
  return false
}

/** The journal state and appends a failed tail needs to write its one legal close. */
export interface FailedTailOps {
  readonly turn: number
  /** The step a legal `step/end` closes. */
  readonly step: number
  readonly session: object
  readonly appendEvent: (type: string, data: unknown) => AppendedEvent
  readonly markStepClosed: () => void
  readonly markTurnLeftOpen: () => void
  readonly markEnded: () => void
}

/**
 * Try to close a failed turn, writing only boundaries the pinned reader accepts.
 * The caller has already decided the plan cannot be known better: this is the one
 * attempt, and a rejected boundary leaves the tail open instead of retrying.
 */
export function closeFailedTail(input: FailedTailInput, ops: FailedTailOps): FailedTailPlan {
  const plan = planFailedTail(input)
  try {
    if (plan === 'close-step-then-turn') {
      ops.appendEvent('step/end', { turn: ops.turn, step: ops.step })
      ops.markStepClosed()
    }
    if (plan === 'close-step-then-turn' || plan === 'close-turn') {
      ops.appendEvent('turn/end', { turn: ops.turn, reason: turnAppendFailureReason() })
    }
    return plan
  } catch {
    return 'left-open'
  }
}

/**
 * Remember a tail that could not be closed validly, then rethrow the first failure.
 * The session may keep an open turn until it is reloaded, so admission must refuse it.
 */
export function abandonFailedTail(input: FailedTailInput, ops: FailedTailOps): never {
  ops.markEnded()
  if (input.failure === undefined) throw abandonWithoutAppendFailure(input.turnCommitted, ops.session)
  if (closeFailedTail(input, ops) === 'left-open') ops.markTurnLeftOpen()
  throw input.failure.error
}
