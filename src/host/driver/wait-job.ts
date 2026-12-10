/**
 * Native `ctx.jobs` record for a parked ACP prompt.
 *
 * While a prompt waits for AGY's background subagent, the DSH turn is already
 * closed, so the UI would show nothing at all. This module registers one owned
 * background job (kind `agy-wait`) so the native jobs panel and
 * `DSH-better-sidebar` carry the wait row, show live waiting progress in the
 * output window, let the user stop it, and clean up the row on settlement.
 *
 * Access control is the registry's: the job is owned by the DSH session id, and
 * `kill`/`remove` are fenced to that owner. This module exposes no kill API of
 * its own and never lets another session (or a copied history) cancel it.
 *
 * Fails open when no jobs registry is mounted: the ACP turn still works, it just
 * has no waiting row. The record is removed after settlement because its id is
 * never handed to the model (the documented removable case).
 *
 * @module host/driver/wait-job
 */

import type { Context } from '@deepseek-ai/cordis'
import { AGY_WAIT_JOB_KIND, agyWaitJobLabel } from '../../shared/agy-notices.js'
import { getOptionalService } from '../service-lookup.js'

export type WaitJobStatus = 'completed' | 'killed' | 'failed'

interface JobOutcomeLike { readonly status: WaitJobStatus; readonly detail?: string }
interface JobHooksLike { readonly done: Promise<JobOutcomeLike>; readonly cancel: (reason?: string) => void }
interface JobHandleLike {
  append?(text: string, options?: { readonly channel?: string }): void
  updateProgress?(line: string): void
}
interface JobSpecLike {
  readonly kind: string
  readonly label: string
  readonly owner: string
  readonly run: (job: JobHandleLike) => JobHooksLike
}
interface JobsLike {
  start(spec: JobSpecLike): unknown
  remove?(id: string, caller?: string): void
  attachController?(name: string): () => void
}

export interface AgyWaitJobOptions {
  readonly ctx: Context
  /** DSH session id; also the native ACL owner of the job. */
  readonly sessionId: string
  /** Role AGY reported for the settled `invoke_subagent`, when any. */
  readonly role?: string | undefined
  /** Stop the parked prompt; resolves only after the peer confirmed settlement. */
  readonly onStop: (reason?: string) => void | Promise<void>
  /** Non-fatal reporting (registration/removal/cancel failures). */
  readonly onError?: (error: unknown) => void
}

/** Controllers this module attached, per jobs service, disposed with the owner driver. */
const attachedControllers = new Map<object, () => void>()

function isControllerUnavailable(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'JOB_CONTROLLER_UNAVAILABLE'
}

function ensureController(jobs: JobsLike): boolean {
  if (attachedControllers.has(jobs)) return true
  if (typeof jobs.attachController !== 'function') return false
  try {
    attachedControllers.set(jobs, jobs.attachController('agy-acp-wait'))
    return true
  } catch {
    return false
  }
}

/** Detach every controller this module attached (driver teardown). */
export function releaseAgyWaitJobControllers(): void {
  for (const dispose of attachedControllers.values()) {
    try { dispose() } catch { /* already disposed */ }
  }
  attachedControllers.clear()
}

function formatSubject(role: string | undefined): string {
  const trimmed = role?.trim()
  return trimmed ? `subagent (${trimmed})` : 'background subagent'
}

/** One registered waiting row. `undefined` from {@link start} means no registry. */
export class AgyWaitJob {
  private readonly jobs: JobsLike
  private readonly options: AgyWaitJobOptions
  private readonly done: Promise<JobOutcomeLike>
  private resolveDone: ((outcome: JobOutcomeLike) => void) | undefined
  private handle: JobHandleLike | undefined
  private id: string | undefined
  private settled = false
  private stopping = false

  private constructor(jobs: JobsLike, options: AgyWaitJobOptions) {
    this.jobs = jobs
    this.options = options
    this.done = new Promise((resolve) => { this.resolveDone = resolve })
  }

  /** Register the row; the job is owned by `sessionId` and shows `agyWaitJobLabel`. */
  static start(options: AgyWaitJobOptions): AgyWaitJob | undefined {
    const jobs = getOptionalService<JobsLike>(options.ctx, 'jobs')
    if (jobs === undefined || typeof jobs.start !== 'function') return undefined
    const wait = new AgyWaitJob(jobs, options)
    return wait.register() ? wait : undefined
  }

  /** Registry-issued id (diagnostics/tests only; never handed to the model). */
  get jobId(): string | undefined { return this.id }

  /** Append one progress line to the job's output stream and update its live status line. */
  log(line: string, progress?: string): void {
    if (this.settled || !this.handle) return
    const text = line.endsWith('\n') ? line : `${line}\n`
    try { this.handle.append?.(text) } catch { /* best-effort observability */ }
    if (progress !== undefined) {
      try { this.handle.updateProgress?.(progress) } catch { /* best-effort observability */ }
    }
  }

  private register(): boolean {
    try {
      this.registerOnce()
      return true
    } catch (error: unknown) {
      if (isControllerUnavailable(error) && ensureController(this.jobs)) {
        try {
          this.registerOnce()
          return true
        } catch (retryError: unknown) {
          this.report(retryError)
          return false
        }
      }
      this.report(error)
      return false
    }
  }

  private registerOnce(): void {
    const label = agyWaitJobLabel(this.options.role)
    const subject = formatSubject(this.options.role)
    const id = this.jobs.start({
      kind: AGY_WAIT_JOB_KIND,
      label,
      owner: this.options.sessionId,
      run: (job) => {
        this.handle = job
        try {
          job?.updateProgress?.(`Waiting for ${subject}`)
          job?.append?.(`[agy-wait] Waiting for ${subject} to respond...\n`)
        } catch {
          // Best-effort observability must never fail job registration.
        }
        return {
          done: this.done,
          cancel: (reason?: string) => { this.requestStop(reason) },
        }
      },
    })
    if (typeof id !== 'string' || id.length === 0) {
      throw new Error('dsh-agy-acp: the jobs registry returned no job id')
    }
    this.id = id
  }

  /** A human/teardown stop: cancel the parked prompt, then release the row. */
  private requestStop(reason?: string): void {
    if (this.settled || this.stopping) return
    this.stopping = true
    this.log(`[agy-wait] Stop requested (${reason ?? 'stopped by user'}), cancelling ACP prompt...`, 'Stopping...')
    let stopping: Promise<void>
    try {
      stopping = Promise.resolve(this.options.onStop(reason))
    } catch (error: unknown) {
      this.report(error)
      this.settle('killed', reason ?? 'stop failed')
      return
    }
    void stopping
      .catch((error: unknown) => { this.report(error) })
      .finally(() => { this.settle('killed', reason ?? 'stopped by user') })
  }

  /** Settle the row once and drop it from the visible set (id was never handed out). */
  settle(status: WaitJobStatus = 'completed', detail?: string): void {
    if (this.settled) return
    const summary = detail ? `${status}: ${detail}` : status
    try { this.handle?.append?.(`[agy-wait] Settled (${summary})\n`) } catch { /* best-effort */ }
    this.settled = true
    this.resolveDone?.({ status, ...(detail === undefined ? {} : { detail }) })
    this.scheduleRemove()
  }

  /** Driver teardown; idempotent with a normal resume/cancel settlement. */
  dispose(): void { this.settle('killed', 'session released') }

  private scheduleRemove(): void {
    const id = this.id
    const remove = this.jobs.remove
    if (id === undefined || typeof remove !== 'function') return
    const owner = this.options.sessionId
    const attempt = (retriesLeft: number): void => {
      try {
        remove.call(this.jobs, id, owner)
      } catch {
        if (retriesLeft <= 0) return
        const timer = setTimeout(() => { attempt(retriesLeft - 1) }, 0)
        ;(timer as { unref?: () => void }).unref?.()
      }
    }
    // Settlement commits in a microtask; removal is legal only afterwards.
    void Promise.resolve().then(() => { attempt(2) })
  }

  private report(error: unknown): void {
    try { this.options.onError?.(error) } catch { /* reporting must not throw */ }
  }
}
