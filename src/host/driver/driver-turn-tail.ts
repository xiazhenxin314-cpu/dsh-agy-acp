/**
 * How one ACP turn ends: completed, cancelled, failed, or after a lost append.
 *
 * The native token derivation discloses a turn only when every step has a
 * valid settlement. ACP reports token
 * usage once, on the prompt response, so the turn's authoritative usage is attached
 * here — to the step whose message is still open, or to one final empty-content
 * message when the last step was already committed live. A turn whose peer reported
 * no usable counters carries no usage at all, which keeps the native derivation
 * truthful instead of reporting the live zero placeholders as a real zero total.
 *
 * Kept apart from `driver-recorder.ts` so that module stays the ACP round / step
 * lifecycle only and both stay inside the repository file budget.
 *
 * @module host/driver/driver-turn-tail
 */

import type { PromptResponse } from '@agentclientprotocol/sdk'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { TurnEndCancelCause, TurnEndReason } from '@deepseek-ai/dsh-session'
import { parsePromptResponseUsage } from '../acp/turn-helpers.js'
import { recordAcpTurnTelemetry, turnUsageFromParsed } from './driver-native-events.js'
import type { AcpTurnCompletion } from './driver-recorder-types.js'

const ACP_TOOL_FAILED = 'ACP_TOOL_FAILED'
const ACP_TOOL_ABORTED = 'ACP_TOOL_ABORTED'
const ACP_TOOL_UNREPORTED = 'ACP_TOOL_UNREPORTED'
const ACP_DRIVER_ERROR = 'ACP_DRIVER_ERROR'
const ACP_EMPTY_RESPONSE = 'ACP_EMPTY_RESPONSE'

export class AcpEmptyResponseError extends Error {
  constructor(diagnostic?: string) {
    super(`AGY ACP ended the turn with no response content${diagnostic ? ` (${diagnostic})` : ''}.`)
  }
}

/** The explicit failure one unsettled tool call is recorded with. */
export interface AcpToolFailure { readonly code: string; readonly reason: string }

/** The recorder state and operations the finish paths drive. */
export interface AcpTurnTailOps {
  readonly ctx: Context
  readonly agent: Agent
  readonly dshSessionId: string
  readonly turn: number
  readonly modelId: string | undefined
  readonly appendEvent: (type: string, data: unknown, surfaceOp?: 'append') => { seq: number }
  readonly emitAgentError: (error: unknown) => void
  /** The finish tail owns step closure from here on; no later event may open a step. */
  readonly beginFinish: () => void
  /** Whether an earlier append already failed: no finish path may write above it. */
  readonly appendFailed: () => boolean
  /** Drop calls that were declared but never advertised (an interrupted round keeps no trace of them). */
  readonly dropPendingCalls: () => void
  /** Never returns: rethrows the first append failure after a valid close or an open-tail mark. */
  readonly abandonFailedTail: () => never
  /** Whether this recorder may still finish (started and not already ended). */
  readonly canFinish: () => boolean
  readonly isStepOpen: () => boolean
  readonly hasOpenAttempt: () => boolean
  readonly pendingCount: () => number
  readonly bufferedCount: () => number
  readonly interruptedPrefixLength: () => number
  readonly modelSteps: () => number
  /** 1 when a model round is still in flight (visible deltas, queued content, or waiting calls). */
  readonly openRound: () => number
  readonly latestContext: () => { readonly used: number; readonly size: number } | null
  readonly turnStartedAt: () => number
  readonly commitBatch: (usage: TokenUsage | undefined) => void
  readonly commitAttemptMessage: (usage: TokenUsage | undefined, interrupted: boolean) => void
  readonly settleLogOnlyAttempt: () => void
  readonly openNextStep: () => void
  readonly pushBuffered: () => void
  readonly settleUnsettled: (failure: AcpToolFailure) => void
  readonly closeStep: () => void
  readonly markEnded: () => void
}

/** The two terminal entry points the recorder exposes. */
export interface AcpTurnTail {
  completeTurn(response: PromptResponse, completion?: AcpTurnCompletion): void
  failTurn(error: unknown, completion?: { readonly aborted?: boolean; readonly cancelCause?: TurnEndCancelCause }): void
}

/** Build the finish paths around one recorder's live state. */
export function createAcpTurnTail(ops: AcpTurnTailOps): AcpTurnTail {
  const unreported: AcpToolFailure = {
    code: ACP_TOOL_UNREPORTED,
    reason: 'The AGY agent ended the turn without reporting this tool call result.',
  }

  /**
   * Close the turn's tail and attach its one accounting.
   *
   * The open step's message is the natural final message and carries the usage. When
   * the last step's message already committed live (a tool-only final round), a
   * completed turn opens one final step whose empty-content message carries the
   * totals: DSH derives such a message to no transcript node, and the alternative —
   * a second message inside the existing step — is what the pinned V4 shape forbids.
   * @param turnUsage - the turn's authoritative usage, or undefined when unknown.
   * @param failure - settlement used for calls that never reported a result.
   * @param mode - whether this is an interrupted prefix and whether the turn is complete.
   */
  const closeTail = (
    turnUsage: TokenUsage | undefined,
    failure: AcpToolFailure,
    mode: { readonly interrupted: boolean; readonly totals: boolean },
  ): void => {
    ops.beginFinish()
    let accounted = false
    // A cancelled round never advertises calls it had not dispatched yet.
    if (mode.interrupted) ops.dropPendingCalls()
    // The step whose message is still open owns the turn's one accounting.
    if (ops.isStepOpen() && ops.hasOpenAttempt()) {
      if (mode.interrupted) {
        if (ops.interruptedPrefixLength() > 0 || turnUsage !== undefined) {
          ops.commitAttemptMessage(turnUsage, true)
          accounted = true
        } else {
          // Native log-only settlement already leaves the turn unmetered.
          ops.settleLogOnlyAttempt()
          accounted = true
        }
      } else if (ops.pendingCount() > 0) {
        ops.commitBatch(turnUsage)
        accounted = true
      } else {
        // A completed round without visible content still owns this step's one message.
        ops.commitAttemptMessage(turnUsage, false)
        accounted = true
      }
    }
    ops.settleUnsettled(failure)
    if (ops.isStepOpen()) ops.closeStep()
    // Content that arrived after its step's message committed is the final visible round.
    if (ops.bufferedCount() > 0 || (!mode.interrupted && ops.pendingCount() > 0)) {
      ops.openNextStep()
      ops.pushBuffered()
      if (mode.interrupted) ops.commitAttemptMessage(turnUsage, true)
      else if (ops.pendingCount() > 0) ops.commitBatch(turnUsage)
      else ops.commitAttemptMessage(turnUsage, false)
      accounted = true
      ops.settleUnsettled(failure)
      ops.closeStep()
    }
    if (!accounted && (mode.totals || turnUsage !== undefined || ops.modelSteps() > 0)) {
      ops.openNextStep()
      // With no authoritative usage on an interrupted turn, an unsettled meter
      // step suppresses the footer instead of displaying the live placeholders as zero.
      if (mode.totals || turnUsage !== undefined) ops.commitAttemptMessage(turnUsage, mode.interrupted)
      ops.closeStep()
    }
  }

  const finishTurn = (
    reason: TurnEndReason,
    turnUsage: TokenUsage | undefined,
    totals: boolean,
    failure?: AcpToolFailure,
  ): void => {
    if (ops.appendFailed()) ops.abandonFailedTail()
    try {
      closeTail(turnUsage, failure ?? unreported, { interrupted: false, totals })
      ops.appendEvent('turn/end', { turn: ops.turn, reason })
    } catch {
      ops.abandonFailedTail()
    }
    ops.markEnded()
  }

  const finishAborted = (turnUsage: TokenUsage | undefined, cancelCause?: TurnEndCancelCause): void => {
    if (ops.appendFailed()) ops.abandonFailedTail()
    try {
      closeTail(turnUsage, {
        code: ACP_TOOL_ABORTED,
        reason: 'The AGY turn was cancelled before this tool call reported a result.',
      }, { interrupted: true, totals: false })
      ops.appendEvent('turn/end', { turn: ops.turn, reason: { kind: 'aborted', reason: cancelCause ?? { kind: 'user' } } })
    } catch {
      ops.abandonFailedTail()
    }
    ops.markEnded()
  }

  const completeTurn = (response: PromptResponse, completion?: AcpTurnCompletion): void => {
    if (!ops.canFinish()) return
    // The latch closes only once the terminal events landed: an append failure in a
    // finish path must still reach that path's explicit-error tail.
    const stopReason = response.stopReason
    const parsedUsage = parsePromptResponseUsage(response)
    const turnUsage = parsedUsage === undefined ? undefined : turnUsageFromParsed(parsedUsage)
    if (parsedUsage !== undefined) {
      recordAcpTurnTelemetry({
        ctx: ops.ctx,
        agent: ops.agent,
        dshSessionId: ops.dshSessionId,
        turn: ops.turn,
        modelId: ops.modelId,
        steps: Math.max(1, ops.modelSteps() + ops.openRound()),
        usage: parsedUsage,
        elapsedMs: Math.max(0, Date.now() - (completion?.startedAt ?? ops.turnStartedAt())),
        context: ops.latestContext(),
      })
    }
    if (completion?.aborted === true || stopReason === 'cancelled') {
      const cause: TurnEndCancelCause = completion?.cancelCause
        ?? (completion?.aborted === true ? { kind: 'user' } : { kind: 'hook', reason: 'acp:peer-cancelled' })
      finishAborted(turnUsage, cause)
      return
    }
    if (stopReason === 'max_tokens') {
      finishTurn({ kind: 'max-tokens' }, turnUsage, true)
      return
    }
    if (stopReason === 'end_turn') {
      if (ops.modelSteps() === 0 && ops.openRound() === 0) {
        const failure = {
          message: new AcpEmptyResponseError().message,
          code: ACP_EMPTY_RESPONSE,
        }
        ops.emitAgentError(failure)
        if (ops.appendFailed()) ops.abandonFailedTail()
        ops.beginFinish()
        try {
          ops.settleLogOnlyAttempt()
          ops.closeStep()
          ops.appendEvent('turn/end', { turn: ops.turn, reason: { kind: 'error', error: failure } })
        } catch {
          ops.abandonFailedTail()
        }
        ops.markEnded()
        return
      }
      finishTurn({ kind: 'completed' }, turnUsage, true)
      return
    }
    const reason = typeof stopReason === 'string' && stopReason.length > 0 ? stopReason : 'unknown'
    const failure = {
      message: `AGY ACP stopped with "${reason}".`,
      code: `ACP_${reason.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`,
    }
    ops.emitAgentError(failure)
    finishTurn({ kind: 'error', error: failure }, turnUsage, false, { code: failure.code, reason: failure.message })
  }

  const failTurn = (error: unknown, completion?: { readonly aborted?: boolean; readonly cancelCause?: TurnEndCancelCause }): void => {
    if (!ops.canFinish()) return
    if (completion?.aborted === true) {
      finishAborted(undefined, completion.cancelCause)
      return
    }
    ops.emitAgentError(error)
    if (ops.appendFailed()) ops.abandonFailedTail()
    ops.beginFinish()
    try {
      // Native error semantics: the partial round stays a log-only attempt, never a
      // visible message, and no accounting message is synthesized for a failed turn.
      const hadOpenAttempt = ops.hasOpenAttempt()
      ops.settleLogOnlyAttempt()
      ops.settleUnsettled({
        code: ACP_TOOL_FAILED,
        reason: 'The AGY turn failed before this tool call reported a result.',
      })
      ops.closeStep()
      if (!hadOpenAttempt && ops.modelSteps() > 0) {
        ops.openNextStep()
        ops.closeStep()
      }
      ops.appendEvent('turn/end', {
        turn: ops.turn,
        reason: {
          kind: 'error',
          error: {
            message: error instanceof Error ? error.message : String(error),
            code: error instanceof AcpEmptyResponseError ? ACP_EMPTY_RESPONSE : ACP_DRIVER_ERROR,
          },
        },
      })
    } catch {
      ops.abandonFailedTail()
    }
    ops.markEnded()
  }

  return { completeTurn, failTurn }
}
