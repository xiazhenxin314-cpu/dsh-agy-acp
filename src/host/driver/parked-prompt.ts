/**
 * Parked (detached) ACP prompt state machine for async subagent waits.
 *
 * Measured behaviour (WIRE-FACTS W-9/W-10): `session/prompt` stays open while AGY
 * waits for its subagent, so the DSH turn would look "running" for minutes even
 * after the interim answer landed. This module soft-closes Turn T (reason
 * `completed`, no fabricated settlements), keeps watching the *same* ACP request,
 * registers a native `agy-wait` job row, and opens Turn T+1 when AGY starts
 * speaking again. It never sends a second prompt for the resumed turn.
 *
 * Cancellation is ACP-first: send `session/cancel` (one wire notification), then
 * wait for the peer to settle the prompt. A local SDK abort is never used to
 * pretend settlement happened; it is only the last resort after a timeout, and
 * that path reports {@link AcpCancelUnconfirmedError} so the caller voids the ACP
 * binding instead of reusing it.
 *
 * @module host/driver/parked-prompt
 */

import type { PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { TurnEndCancelCause } from '@deepseek-ai/dsh-session'
import { agyNoticeSource } from '../../shared/agy-notices.js'
import { AcpCancelUnconfirmedError, DEFAULT_CANCEL_ACK_MS } from '../acp/cancel-error.js'
import type { AcpTurnRecorder } from '../journal/recorder-types.js'
import { AgyWaitJob, releaseAgyWaitJobControllers } from './wait-job.js'
import {
  isSubstantiveResumeUpdate,
  type ParkedAcpPrompt,
  type ParkedDrainOutcome,
  type ParkedPhase,
} from './parked-request.js'

/** Bound for letting a resumed turn's native lease close during admission. */
export const DEFAULT_RESUME_DRAIN_MS = 30000


export interface ParkedPromptManagerOptions {
  /** Bound on the peer's settlement after `session/cancel` (default 5000ms). */
  readonly cancelAckTimeoutMs?: number
  /** Bound for a resumed turn's native lease to close (default 30000ms). */
  readonly resumeDrainTimeoutMs?: number
  readonly onError?: (error: unknown) => void
  readonly onStopped?: (sessionId: string) => void
}

interface SettleWithin<T> {
  readonly timedOut: boolean
  readonly value?: T
  readonly rejected?: unknown
}

function settleWithin<T>(promise: Promise<T>, timeoutMs: number): Promise<SettleWithin<T>> {
  return new Promise((resolve) => {
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      resolve({ timedOut: true })
    }, Math.max(0, timeoutMs))
    ;(timer as { unref?: () => void }).unref?.()
    promise.then(
      (value) => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve({ timedOut: false, value })
      },
      (error: unknown) => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve({ timedOut: false, rejected: error })
      },
    )
  })
}

/**
 * Owns every parked prompt of one driver. Admission must drain before a new
 * prompt; nothing here opens a turn for a prompt that was voided.
 */
export class ParkedPromptManager {
  private readonly parked = new Map<string, ParkedAcpPrompt>()
  private readonly cancelAckTimeoutMs: number
  private readonly resumeDrainTimeoutMs: number
  private readonly report: (error: unknown) => void
  private readonly onStopped?: (sessionId: string) => void

  constructor(private readonly ctx: Context, options: ParkedPromptManagerOptions = {}) {
    this.cancelAckTimeoutMs = options.cancelAckTimeoutMs ?? DEFAULT_CANCEL_ACK_MS
    this.resumeDrainTimeoutMs = options.resumeDrainTimeoutMs ?? DEFAULT_RESUME_DRAIN_MS
    this.report = options.onError ?? (() => {})
    this.onStopped = options.onStopped
  }

  has(sessionId: string): boolean { return this.parked.has(sessionId) }

  get(sessionId: string): ParkedAcpPrompt | undefined { return this.parked.get(sessionId) }

  /** Register one soft-yielded prompt; the same ACP request stays live for the resume. */
  park(entry: ParkedAcpPrompt): void {
    // Created up front so a resumed turn can wait on the cancel deadline even
    // when the cancel is dispatched after it started waiting.
    entry.cancelDeadline = new Promise<void>((resolve) => { entry.resolveCancelDeadline = resolve })
    this.parked.set(entry.sessionId, entry)
    void entry.promptPromise.then(
      (response) => { this.finishNaturally(entry, response, undefined) },
      (error: unknown) => { this.finishNaturally(entry, undefined, error) },
    )
  }

  /** Create the native waiting row for one parked prompt (fail-open). */
  createWaitJob(sessionId: string, role?: string): AgyWaitJob | undefined {
    return AgyWaitJob.start({
      ctx: this.ctx,
      sessionId,
      ...(role === undefined ? {} : { role }),
      onStop: (reason) => {
        this.onStopped?.(sessionId)
        return this.cancelAndDrain(sessionId, { reason: reason ?? 'stopped by user' }).then(() => undefined)
      },
      onError: (error) => { this.report(error) },
    })
  }

  /** Route one frame while parked; only evidence-bearing frames start the resume. */
  handleParkedUpdate(sessionId: string, update: SessionUpdate): boolean {
    const entry = this.parked.get(sessionId)
    if (entry === undefined) return false
    if (entry.phase !== 'parked') return true
    if (!isSubstantiveResumeUpdate(update)) return true
    entry.bufferedUpdates.push(update)
    this.resume(entry)
    return true
  }

  /** A permission request while parked proves AGY is active; resume immediately. */
  ensureResumed(sessionId: string): void {
    const entry = this.parked.get(sessionId)
    if (entry !== undefined && entry.phase === 'parked') this.resume(entry)
  }

  /** Route a frame after the parked entry was created; buffers until the recorder exists. */
  dispatchResumedUpdate(sessionId: string, update: SessionUpdate): boolean {
    const entry = this.parked.get(sessionId)
    if (entry === undefined) return false
    if (entry.phase === 'settled' || entry.phase === 'draining' || entry.phase === 'settling') return true
    if (entry.phase === 'parked') return this.handleParkedUpdate(sessionId, update)
    if (entry.activeRecorder !== undefined) {
      this.recordResumedUpdate(entry, entry.activeRecorder, update)
      return true
    }
    entry.bufferedUpdates.push(update)
    return true
  }

  failResumedUpdate(sessionId: string, error: unknown): boolean {
    const entry = this.parked.get(sessionId)
    if (entry?.activeRecorder === undefined) return false
    entry.recordingFailure ??= error ?? new Error('ACP resume could not be recorded')
    this.dispatchCancel(entry)
    return true
  }

  private recordResumedUpdate(entry: ParkedAcpPrompt, recorder: AcpTurnRecorder, update: SessionUpdate): void {
    if (entry.recordingFailure !== undefined) return
    try { recorder.handleUpdate(update) } catch (error) { this.failResumedUpdate(entry.sessionId, error) }
  }

  private finishNaturally(entry: ParkedAcpPrompt, response: PromptResponse | undefined, rejection: unknown): void {
    if (this.parked.get(entry.sessionId) !== entry) return
    // A resumed turn owns its recorder tail and settles the entry itself.
    if (entry.phase !== 'parked') return
    // Hold the entry (and the admission drain that coalesces on it) until the
    // successful prompt's sync watermark has actually persisted, so a new prompt
    // can never race the settlement write.
    entry.phase = 'settling'
    entry.waitJob?.settle(rejection === undefined ? 'completed' : 'failed',
      rejection === undefined ? 'prompt settled while parked' : 'prompt failed while parked')
    if (response === undefined) this.reportParkedFailure(entry, rejection)
    const persist = response === undefined
      ? (entry.link.closed ? this.ensureInvalidated(
        entry, new AcpCancelUnconfirmedError(entry.sessionId, entry.acpSessionId, 'link-closed', { cause: rejection }),
      ) : Promise.resolve())
      : entry.onFinalSettlement(response, response.stopReason === 'cancelled', 'parked')
    entry.finalization = persist.catch((error: unknown) => {
      this.reportParkedFailure(entry, error)
    }).then(() => { this.dropEntry(entry) })
    void entry.finalization
  }

  private reportParkedFailure(entry: ParkedAcpPrompt, error: unknown): void {
    this.report(error)
    try { entry.onParkedFailure?.(error) } catch (callbackError) { this.report(callbackError) }
  }

  private resume(entry: ParkedAcpPrompt): void {
    if (entry.phase !== 'parked') return
    entry.phase = 'resuming'
    let running: Promise<void>
    try {
      running = entry.runResumedTurn(entry.agent, async (turnSignal, getCancelCause) => {
        if (entry.phase !== 'resuming') return
        const turnNumber = this.ctx.agents.turnBoundaryOf(entry.agent.session).lastTurn + 1
        const recorder = entry.createResumeRecorder(turnNumber)
        const waitedMs = Math.max(0, Date.now() - entry.parkedAt)
        const source = agyNoticeSource({ role: entry.role, waitDurationMs: waitedMs })
        const notice = createUserMessage({
          content: [{ type: 'text', text: source.summary }],
          source: source as never,
        })
        recorder.startTurn(notice)
        entry.activeRecorder = recorder
        entry.waitJob?.settle('completed', 'resumed')
        const onAbort = (): void => { this.dispatchCancel(entry) }
        if (turnSignal.aborted) onAbort()
        else turnSignal.addEventListener('abort', onAbort, { once: true })
        try {
          this.drainBuffered(entry, recorder)
          // No deadline unless a cancel was actually dispatched: a normal long
          // answer or tool run must never be mistaken for an unconfirmed cancel.
          const settlement = entry.promptPromise.then(
            (response) => ({ timedOut: false, value: response } as SettleWithin<PromptResponse>),
            (error: unknown) => ({ timedOut: false, rejected: error } as SettleWithin<PromptResponse>),
          )
          const deadline = entry.cancelDeadline ?? new Promise<never>(() => {})
          const settled = await Promise.race([
            settlement,
            deadline.then(() => ({ timedOut: true } as SettleWithin<PromptResponse>)),
          ])
          this.drainBuffered(entry, recorder)
          // A connection loss is not an ACP-side confirmation of settlement:
          // void the binding instead of treating the rejection as a clean stop.
          const connectionLost = settled.rejected !== undefined && entry.link.closed
          if (settled.timedOut || connectionLost) {
            const reason = connectionLost ? 'link-closed' : 'timeout'
            const error = new AcpCancelUnconfirmedError(entry.sessionId, entry.acpSessionId, reason)
            await this.ensureInvalidated(entry, error)
            this.dropEntry(entry)
            try { recorder.failTurn(entry.recordingFailure ?? error) } catch (tailError: unknown) { this.report(tailError) }
            return
          }
          if (entry.recordingFailure !== undefined) {
            recorder.failTurn(entry.recordingFailure)
            return
          }
          const aborted = turnSignal.aborted
            || settled.value?.stopReason === 'cancelled'
          const cancelCause: TurnEndCancelCause | undefined = turnSignal.aborted
            ? (getCancelCause() ?? { kind: 'user' })
            : settled.value?.stopReason === 'cancelled'
              ? { kind: 'hook', reason: 'acp:peer-cancelled' }
              : undefined
          if (settled.rejected !== undefined) {
            recorder.failTurn(settled.rejected, { aborted, ...(cancelCause === undefined ? {} : { cancelCause }) })
          } else {
            const response = settled.value as PromptResponse
            recorder.completeTurn(response, { aborted, startedAt: entry.parkedAt, ...(cancelCause === undefined ? {} : { cancelCause }) })
            await entry.onFinalSettlement(response, aborted)
          }
        } finally {
          turnSignal.removeEventListener('abort', onAbort)
          if (entry.activeRecorder === recorder) entry.activeRecorder = undefined
          this.dropEntry(entry)
        }
      })
    } catch (error: unknown) {
      entry.phase = 'parked'
      this.report(error)
      return
    }
    entry.resumeDone = running.then(() => undefined, (error: unknown) => {
      if (entry.phase !== 'settled') this.reportParkedFailure(entry, error)
      else this.report(error)
    })
    void entry.resumeDone.then(() => {
      if (entry.phase === 'resuming' && entry.activeRecorder === undefined) this.release(entry.sessionId)
    })
  }

  private drainBuffered(entry: ParkedAcpPrompt, recorder: AcpTurnRecorder): void {
    while (entry.bufferedUpdates.length > 0) {
      const next = entry.bufferedUpdates.shift()!
      this.recordResumedUpdate(entry, recorder, next)
    }
  }

  private dispatchCancel(entry: ParkedAcpPrompt): void {
    if (entry.cancelDispatched) return
    entry.cancelDispatched = true
    if (!entry.link.closed) {
      void entry.link.cancel(entry.acpSessionId).catch((error: unknown) => { this.report(error) })
    }
    // The deadline arms only now that a cancel really went out. It wakes a
    // resumed turn that is waiting on the same ACP request.
    const timer = setTimeout(() => {
      entry.ackTimer = undefined
      entry.resolveCancelDeadline?.()
    }, this.cancelAckTimeoutMs)
    ;(timer as { unref?: () => void }).unref?.()
    entry.ackTimer = timer
  }

  private dropEntry(entry: ParkedAcpPrompt): void {
    if (entry.phase === 'settled' && this.parked.get(entry.sessionId) !== entry) return
    entry.phase = 'settled'
    if (entry.ackTimer !== undefined) { clearTimeout(entry.ackTimer); entry.ackTimer = undefined }
    if (this.parked.get(entry.sessionId) === entry) this.parked.delete(entry.sessionId)
    entry.unregister()
    entry.activeRecorder = undefined
    try { entry.onReleased?.() } catch (error: unknown) { this.report(error) }
  }

  /**
   * Drain a parked prompt before a new prompt is admitted. While draining the
   * entry stays in the map, so a concurrent admission coalesces on the same
   * promise instead of slipping past the invalidation fence.
   */
  cancelAndDrain(sessionId: string, options: { readonly reason?: string } = {}): Promise<ParkedDrainOutcome> {
    const entry = this.parked.get(sessionId)
    if (entry === undefined) return Promise.resolve({ outcome: 'none' })
    if (entry.drainPromise !== undefined) return entry.drainPromise
    const promise = this.performDrain(entry, options)
    entry.drainPromise = promise
    return promise
  }

  private async performDrain(entry: ParkedAcpPrompt, options: { readonly reason?: string }): Promise<ParkedDrainOutcome> {
    if (entry.phase === 'settling') {
      // Hold admission until the natural-settlement watermark persisted. The
      // cancel acknowledgement bound does not apply to a local durable write.
      await (entry.finalization ?? Promise.resolve())
      return { outcome: 'drained' }
    }
    entry.phase = 'draining'
    this.dispatchCancel(entry)
    const settled = await settleWithin(entry.promptPromise, this.cancelAckTimeoutMs)
    const connectionLost = settled.rejected !== undefined && entry.link.closed
    if (settled.timedOut || connectionLost) {
      const reason = connectionLost || entry.link.closed ? 'link-closed' : 'timeout'
      const error = new AcpCancelUnconfirmedError(entry.sessionId, entry.acpSessionId, reason)
      await this.ensureInvalidated(entry, error)
      this.reportParkedFailure(entry, error)
      entry.waitJob?.settle('failed', 'cancel unconfirmed')
      this.dropEntry(entry)
      return { outcome: 'invalidated', reason, error }
    }
    // A resumed turn owns the recorder tail; let its native lease finish first.
    // The native lease is not an ACP cancel acknowledgement: give the resumed
    // turn its own bound instead of reusing the 5s cancel deadline.
    if (entry.resumeDone !== undefined) await settleWithin(entry.resumeDone, this.resumeDrainTimeoutMs)
    if ((entry.phase as ParkedPhase) !== 'settled') {
      entry.waitJob?.settle('killed', options.reason ?? 'cancelled before resume')
      this.dropEntry(entry)
    }
    return { outcome: 'drained' }
  }

  /**
   * Void one prompt. The hook is invoked synchronously (caller fences at once)
   * and then awaited; only afterwards is the local SDK request aborted as the
   * last resort. The same error is reported once per entry.
   */
  private ensureInvalidated(entry: ParkedAcpPrompt, error: AcpCancelUnconfirmedError): Promise<void> {
    if (entry.invalidation !== undefined) return entry.invalidation
    let hook: Promise<void>
    try {
      hook = Promise.resolve(entry.onInvalidated?.(error))
    } catch (hookError: unknown) {
      hook = Promise.reject(hookError)
    }
    entry.invalidation = (async () => {
      try {
        const closing = entry.link.closeSession?.(
          entry.acpSessionId,
          AbortSignal.timeout(Math.max(1, this.cancelAckTimeoutMs)),
        )
        if (closing !== undefined) await closing.catch(() => false)
      } catch { /* the peer session is already gone */ }
      try { entry.promptController.abort() } catch { /* already aborted */ }
      await hook.catch((hookError: unknown) => { this.report(hookError) })
    })()
    return entry.invalidation
  }

  /** Session teardown: ACP-first cancel; a timeout voids the binding. Never awaited. */
  release(sessionId: string): void {
    const entry = this.parked.get(sessionId)
    if (entry === undefined) return
    void this.cancelAndDrain(sessionId, { reason: 'session released' }).catch((error: unknown) => {
      this.report(error)
    })
  }

  /** Backwards-compatible alias of {@link release}. */
  abort(sessionId: string): void { this.release(sessionId) }

  /** Driver shutdown: drain every entry, then detach any job controller we attached. */
  async disposeAll(): Promise<void> {
    const ids = [...this.parked.keys()]
    await Promise.allSettled(ids.map((id) => this.cancelAndDrain(id, { reason: 'driver disposed' })))
    releaseAgyWaitJobControllers()
  }
}

export { DEFAULT_PROGRESS_POLL_MS, DEFAULT_SOFT_YIELD_MS, runPromptWithSoftYield } from './parked-request.js'
export type {
  ParkedRunResumedTurn,
  RunPromptWithSoftYieldParams,
  SoftYieldPromptResult,
} from './parked-request.js'
export { AcpCancelUnconfirmedError, DEFAULT_CANCEL_ACK_MS, isSubstantiveResumeUpdate }
