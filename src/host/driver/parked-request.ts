/**
 * Per-request pieces of the parked ACP prompt: shared types, cancellation error,
 * and the single-prompt runner that decides when to soft-yield.
 *
 * The manager (`parked-prompt.ts`) owns the parked lifecycle across prompts; this
 * module owns one request's measured quiet windows and ACP-first cancel protocol.
 *
 * @module host/driver/parked-request
 */

import type { PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { TurnEndCancelCause } from '@deepseek-ai/dsh-session'
import type { AcpAgentLink } from '../acp/agent-link.js'
import { AcpCancelUnconfirmedError, DEFAULT_CANCEL_ACK_MS } from '../acp/cancel-error.js'
import { extractContentText } from '../acp/turn-helpers.js'
import type { AcpTurnRecorder } from '../journal/recorder-types.js'
import { YieldPolicy, YIELD_QUIET_WITH_TEXT_MS, type YieldObservation } from '../journal/yield-policy.js'
import type { ParkedPromptManager } from './parked-prompt.js'
import type { AgyWaitJob } from './wait-job.js'

/** Legacy single-window default (the with-text window); kept for importers. */
export const DEFAULT_SOFT_YIELD_MS = YIELD_QUIET_WITH_TEXT_MS

/** How often a policy may re-check progress that changed without a new frame. */
export const DEFAULT_PROGRESS_POLL_MS = 250

/** Frames that prove AGY resumed real work (text, thought, or a tool call). */
export function isSubstantiveResumeUpdate(update: SessionUpdate): boolean {
  if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') return true
  if (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk') {
    return extractContentText(update.content).length > 0
  }
  return false
}

export type ParkedDrainOutcome =
  | { readonly outcome: 'none' }
  | { readonly outcome: 'drained' }
  | {
    readonly outcome: 'invalidated'
    readonly reason: 'timeout' | 'link-closed' | 'error'
    readonly error: AcpCancelUnconfirmedError
  }

export type ParkedRunResumedTurn = (
  agent: Agent,
  run: (signal: AbortSignal, getCancelCause: () => TurnEndCancelCause | undefined) => Promise<void>,
) => Promise<void>

export type ParkedPhase = 'parked' | 'resuming' | 'draining' | 'settling' | 'settled'

/** One parked prompt and everything needed to resume or void it. */
export interface ParkedAcpPrompt {
  readonly sessionId: string
  readonly agent: Agent
  readonly acpSessionId: string
  readonly link: AcpAgentLink
  /** Local SDK-request cancellation; aborted only after the binding is voided. */
  readonly promptController: AbortController
  readonly promptPromise: Promise<PromptResponse>
  readonly unregister: () => void
  readonly onFinalSettlement: (response: PromptResponse, aborted: boolean, phase?: 'parked') => Promise<void>
  readonly onParkedFailure?: (error: unknown) => void
  readonly createResumeRecorder: (turnNumber: number) => AcpTurnRecorder
  readonly runResumedTurn: ParkedRunResumedTurn
  /** Synchronously invoked on invalidation so the caller can fence, then awaited. */
  readonly onInvalidated?: (error: AcpCancelUnconfirmedError) => Promise<void> | undefined
  /** Fired after the entry is dropped and unregistered (admission may proceed). */
  readonly onReleased?: (() => void) | undefined
  readonly role?: string | undefined
  readonly parkedAt: number
  waitJob?: AgyWaitJob | undefined
  readonly bufferedUpdates: SessionUpdate[]
  phase: ParkedPhase
  activeRecorder?: AcpTurnRecorder
  recordingFailure?: unknown
  cancelDispatched: boolean
  drainPromise?: Promise<ParkedDrainOutcome>
  resumeDone?: Promise<void>
  invalidation?: Promise<void>
  /** Resolves only once the natural-settlement watermark finished. */
  finalization?: Promise<void>
  /** Resolves when a dispatched cancel passes its acknowledgement deadline. */
  cancelDeadline?: Promise<void>
  resolveCancelDeadline?: (() => void) | undefined
  ackTimer?: ReturnType<typeof setTimeout> | undefined
}


function readYieldObservation(recorder: AcpTurnRecorder): YieldObservation {
  const reader = recorder as AcpTurnRecorder & { yieldObservation?: () => YieldObservation }
  if (typeof reader.yieldObservation === 'function') {
    try { return reader.yieldObservation() } catch { /* fall through to the conservative view */ }
  }
  // Compatibility with the older recorder surface: a text-bearing, call-free turn
  // only. The no-text 8s trigger requires the journal's observation.
  const canYield = recorder.canSoftYield?.() === true
  return {
    turnOpen: canYield,
    settledInvokeSubagent: canYield,
    visibleText: canYield,
    openCalls: 0,
    pendingCalls: 0,
  }
}

export interface RunPromptWithSoftYieldParams {
  readonly manager: ParkedPromptManager
  readonly sessionId: string
  readonly agent: Agent
  readonly link: AcpAgentLink
  readonly acpSessionId: string
  readonly acpPrompt: Parameters<AcpAgentLink['prompt']>[1]
  readonly turnSignal: AbortSignal
  readonly onUpdateFailure: (err: unknown) => void
  readonly recorder: AcpTurnRecorder
  /** Test-only overrides for the two measured quiet windows. */
  readonly quietMs?: { readonly withText?: number; readonly withoutText?: number } | undefined
  /** Legacy single-window override (with-text window). */
  readonly softYieldMs?: number | undefined
  /** Progress poll for state that changed without a frame (journal flush); 0 disables. */
  readonly progressPollMs?: number | undefined
  /** Bound on the peer's settlement after `session/cancel` (default 5000ms). */
  readonly cancelAckTimeoutMs?: number | undefined
  readonly onPermission: (
    req: Parameters<Parameters<AcpAgentLink['registerSession']>[1]['onPermission']>[0],
    sig: AbortSignal,
  ) => ReturnType<Parameters<AcpAgentLink['registerSession']>[1]['onPermission']>
  readonly onFinalSettlement: ParkedAcpPrompt['onFinalSettlement']
  readonly onParkedFailure?: ParkedAcpPrompt['onParkedFailure']
  readonly createResumeRecorder: (turnNumber: number) => AcpTurnRecorder
  readonly runResumedTurn: ParkedRunResumedTurn
  /** Invoked synchronously when this prompt must be voided, then awaited. */
  readonly onInvalidated?: (error: AcpCancelUnconfirmedError) => Promise<void> | undefined
  /** Fired after the parked entry is dropped and unregistered. */
  readonly onReleased?: (() => void) | undefined
  /** Read-only frame tap (e.g. last occupancy for end-of-turn compaction). */
  readonly onUpdate?: (update: SessionUpdate) => void
}

export type SoftYieldPromptResult =
  | { readonly outcome: 'parked' }
  | {
    readonly outcome: 'settled'
    readonly response: PromptResponse
    readonly sawOutput: boolean
    readonly updateFailure: unknown
  }
  | { readonly outcome: 'cancel-unconfirmed'; readonly error: AcpCancelUnconfirmedError }

/**
 * Run one ACP prompt, soft-yield it once the measured quiet window elapses, and
 * report a cancellation the peer never confirmed as `cancel-unconfirmed`.
 */
export async function runPromptWithSoftYield(
  params: RunPromptWithSoftYieldParams,
): Promise<SoftYieldPromptResult> {
  params.turnSignal.throwIfAborted()
  const manager = params.manager
  const promptController = new AbortController()
  const quietWithText = params.quietMs?.withText ?? params.softYieldMs
  const quietWithoutText = params.quietMs?.withoutText
  const ackTimeoutMs = params.cancelAckTimeoutMs ?? DEFAULT_CANCEL_ACK_MS
  let sawOutput = false
  let updateFailure: unknown
  let parked = false
  let cancelDispatched = false
  let ackTimer: ReturnType<typeof setTimeout> | undefined
  let pollTimer: ReturnType<typeof setInterval> | undefined
  let promptPromise!: Promise<PromptResponse>
  let unregister!: () => void

  let resolveParked!: () => void
  let resolveUnconfirmed!: (error: AcpCancelUnconfirmedError) => void
  const parkedSignal = new Promise<{ readonly kind: 'parked' }>((resolve) => {
    resolveParked = () => { resolve({ kind: 'parked' }) }
  })
  const unconfirmedSignal = new Promise<{ readonly kind: 'cancel-unconfirmed'; readonly error: AcpCancelUnconfirmedError }>((resolve) => {
    resolveUnconfirmed = (error) => { resolve({ kind: 'cancel-unconfirmed', error }) }
  })

  const stopTimers = (): void => {
    if (ackTimer !== undefined) { clearTimeout(ackTimer); ackTimer = undefined }
    if (pollTimer !== undefined) { clearInterval(pollTimer); pollTimer = undefined }
  }

  /** ACP-first cancellation: one wire notification, then wait for the peer. */
  const dispatchCancel = (): void => {
    if (cancelDispatched) return
    cancelDispatched = true
    void params.link.cancel(params.acpSessionId).catch(() => {})
    ackTimer = setTimeout(() => {
      ackTimer = undefined
      // Settle the scheduler first: only the invalidation path may abort the SDK request.
      resolveUnconfirmed(new AcpCancelUnconfirmedError(params.sessionId, params.acpSessionId, 'timeout'))
    }, ackTimeoutMs)
    ;(ackTimer as { unref?: () => void }).unref?.()
  }

  const park = (observation: YieldObservation): boolean => {
    if (parked || updateFailure !== undefined || params.turnSignal.aborted) return false
    if (!params.recorder.softYieldTurn?.()) return false
    parked = true
    policy.stop()
    params.turnSignal.removeEventListener('abort', onTurnAbort)
    const entry: ParkedAcpPrompt = {
      sessionId: params.sessionId,
      agent: params.agent,
      acpSessionId: params.acpSessionId,
      link: params.link,
      promptController,
      promptPromise,
      unregister,
      onFinalSettlement: params.onFinalSettlement,
      onParkedFailure: params.onParkedFailure,
      createResumeRecorder: params.createResumeRecorder,
      runResumedTurn: params.runResumedTurn,
      ...(params.onInvalidated === undefined ? {} : { onInvalidated: params.onInvalidated }),
      ...(params.onReleased === undefined ? {} : { onReleased: params.onReleased }),
      ...(observation.subagentRole === undefined ? {} : { role: observation.subagentRole }),
      parkedAt: Date.now(),
      bufferedUpdates: [],
      phase: 'parked',
      cancelDispatched: false,
    }
    entry.waitJob = manager.createWaitJob(params.sessionId, observation.subagentRole)
    manager.park(entry)
    resolveParked()
    return true
  }

  const policy = new YieldPolicy({
    observe: () => readYieldObservation(params.recorder),
    onYield: park,
    onError: (error: unknown) => {
      updateFailure ??= error
      policy.stop()
      try { params.onUpdateFailure(error) } catch { /* caller callback must not break us */ }
      dispatchCancel()
    },
    ...(quietWithText === undefined ? {} : { quietWithTextMs: quietWithText }),
    ...(quietWithoutText === undefined ? {} : { quietWithoutTextMs: quietWithoutText }),
  })

  const onTurnAbort = (): void => { dispatchCancel() }
  if (params.turnSignal.aborted) onTurnAbort()
  else params.turnSignal.addEventListener('abort', onTurnAbort, { once: true })

  unregister = params.link.registerSession(params.acpSessionId, {
    onUpdate: (update) => {
      if (params.onUpdate !== undefined) {
        try { params.onUpdate(update) } catch { /* observation only */ }
      }
      if (parked) {
        manager.dispatchResumedUpdate(params.sessionId, update)
        return
      }
      if (isSubstantiveResumeUpdate(update)) sawOutput = true
      try {
        params.recorder.handleUpdate(update)
      } catch (error: unknown) {
        updateFailure ??= error
        policy.stop()
        try { params.onUpdateFailure(error) } catch { /* already failing */ }
        dispatchCancel()
        return
      }
      if (updateFailure !== undefined) return
      policy.noteFrame()
    },
    onPermission: (request, signal) => {
      if (parked) {
        manager.ensureResumed(params.sessionId)
        return params.onPermission(request, AbortSignal.any([signal, promptController.signal]))
      }
      return params.onPermission(request, AbortSignal.any([signal, params.turnSignal]))
    },
  })

  promptPromise = params.link.prompt(params.acpSessionId, params.acpPrompt, promptController.signal)

  const pollMs = params.progressPollMs ?? DEFAULT_PROGRESS_POLL_MS
  if (pollMs > 0) {
    pollTimer = setInterval(() => { if (!parked) policy.refresh() }, pollMs)
    ;(pollTimer as { unref?: () => void }).unref?.()
  }

  const raced = await Promise.race([
    promptPromise.then(
      (response) => ({ kind: 'settled' as const, response }),
      (error: unknown) => ({ kind: 'rejected' as const, error }),
    ),
    parkedSignal,
    unconfirmedSignal,
  ])
  stopTimers()
  policy.stop()
  if (raced.kind === 'parked') return { outcome: 'parked' }
  params.turnSignal.removeEventListener('abort', onTurnAbort)
  unregister()
  if (raced.kind === 'settled') {
    return { outcome: 'settled', response: raced.response, sawOutput, updateFailure }
  }
  if (raced.kind === 'rejected') {
    // A dropped connection after we asked to cancel is not peer confirmation.
    if (cancelDispatched && params.link.closed) {
      try { promptController.abort() } catch { /* already aborted */ }
      return {
        outcome: 'cancel-unconfirmed',
        error: new AcpCancelUnconfirmedError(params.sessionId, params.acpSessionId, 'link-closed', { cause: raced.error }),
      }
    }
    throw updateFailure ?? raced.error
  }
  try { await params.onInvalidated?.(raced.error) } catch { /* admission retries the durable fence */ }
  promptController.abort()
  return { outcome: 'cancel-unconfirmed', error: raced.error }
}
