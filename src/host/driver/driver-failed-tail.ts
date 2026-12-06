/**
 * Valid-close-or-leave-open policy for a turn whose recorder lost an append.
 *
 * The pinned reader rejects `step/end` and `turn/end` that leave a tool call
 * unresolved, and rejects `turn/end` while a step is open, but it retains an open
 * tail. A failed recorder may therefore write only boundaries that reader accepts;
 * otherwise the tail stays open and the Session is remembered as unextendable here.
 *
 * @module host/driver/driver-failed-tail
 */

import type { TurnEndReason } from '@deepseek-ai/dsh-session'
import { markTurnLeftOpen } from './driver-native-events.js'

/** The first append failure a recorder remembers: its error and the event type. */
export interface AppendFailure {
  readonly error: unknown
  readonly type: string
}

/** The one code a turn carries when its own events could not be persisted. */
const ACP_APPEND_FAILED = 'ACP_APPEND_FAILED'

/** The truthful message carried by that same error tail. */
const ACP_APPEND_FAILED_MESSAGE = 'Antigravity turn events could not be persisted.'

/** The reason for the one error tail a recorder may write after an append failure. */
export function turnAppendFailureReason(): TurnEndReason {
  return { kind: 'error', error: { message: ACP_APPEND_FAILED_MESSAGE, code: ACP_APPEND_FAILED } }
}

/** What a failed recorder may append next, if anything. */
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
 * @param input - the recorder's own bookkeeping at failure time.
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
  return new Error('dsh-agy-acp: recorder finished without an append failure')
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
