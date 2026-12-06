/**
 * One cancellable `agy acp --login` attempt: the child process, its exit
 * promise, decoded and bounded output tails, the redirect_uri-derived callback
 * port, and every timer the attempt owns (login-URL timeout, partial-line
 * parse, process lifetime).
 *
 * The attempt is the single writer of its own state; the manager snapshots it
 * and treats any callback from an older attempt as stale. Invalidation (a new
 * login, logout, dispose) and failure both funnel through one shutdown routine
 * that owns the timers and the child, escalating SIGTERM -> SIGKILL once the
 * child is observed gone rather than trusting `child.killed`.
 *
 * @module host/acp/login-attempt
 */

import type { ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import {
  AuthCallbackValidationError,
  DEFAULT_KILL_GRACE_MS,
  LOGIN_URL_PARSE_DELAY_MS,
  MAX_LOGIN_OUTPUT_CHARS,
  classifyLoginOutput,
  parseLoggedInEmail,
  redactSensitiveDiagnostic,
  validateOAuthCodeInput,
} from './auth-parsers.js'

/** Stable, API-safe login failure messages (never child output). */
export const LOGIN_FAILURE = {
  urlTimeout: 'Timed out waiting for the OAuth login URL from agy acp --login.',
  unrecognizedUrl: 'agy acp --login printed a sign-in URL that is not an official Antigravity sign-in page.',
  expired: 'OAuth login timed out waiting for completion.',
  spawnFailed: 'Failed to start agy acp --login.',
  childError: 'agy acp --login failed to start or crashed.',
} as const

/** Public failure text for a non-zero login exit: a fixed sentence + the code. */
export function loginExitFailureMessage(code: number | null): string {
  return `agy acp --login exited with code ${code === null ? 'unknown' : String(code)}.`
}

/**
 * SIGTERM -> SIGKILL escalation keyed on the child's own 'close' event. The
 * first observed absence is final: it cancels any pending escalation so stale
 * identity can never signal a recycled pid.
 */
export class ChildShutdown {
  private closed = false
  private escalation: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly child: ChildProcess | undefined,
    private readonly graceMs: number = DEFAULT_KILL_GRACE_MS,
  ) {
    child?.once('close', () => { this.noteClosed() })
  }

  get isClosed(): boolean {
    return this.closed
  }

  noteClosed(): void {
    if (this.closed) return
    this.closed = true
    if (this.escalation !== undefined) {
      clearTimeout(this.escalation)
      this.escalation = undefined
    }
  }

  terminate(): void {
    if (this.closed || !this.child) return
    try {
      this.child.kill('SIGTERM')
    } catch {
      // The child is already gone; 'close' remains the authority.
    }
    if (this.escalation !== undefined) return
    this.escalation = setTimeout(() => {
      this.escalation = undefined
      if (this.closed || !this.child) return
      try {
        this.child.kill('SIGKILL')
      } catch {
        // Ignore a second failure: the observed close is what matters.
      }
    }, this.graceMs)
  }
}

/** What the child reported when it settled (all fields are API-safe). */
export interface LoginAttemptOutcome {
  readonly code: number | null
  readonly email: string | null
  /** Redacted, bounded stderr tail: local diagnostics only, never published. */
  readonly diagnostic: string
  readonly sawUnrecognizedUrl: boolean
  /** True when the attempt had already failed on its own before exiting. */
  readonly failedEarly: boolean
}

export interface LoginAttemptInit {
  /** Monotonic login epoch; a callback carrying an older id is stale. */
  readonly id: number
  readonly child: ChildProcess
  readonly loginUrlTimeoutMs: number
  readonly maxLifetimeMs: number
  readonly killGraceMs?: number
  readonly onAuthorizeUrl: (attempt: LoginAttempt, url: string, expectedPort: number | null) => void
  readonly onFailure: (attempt: LoginAttempt, message: string) => void
  readonly onSettled: (attempt: LoginAttempt, outcome: LoginAttemptOutcome) => void
}

function appendBounded(current: string, text: string, max: number): string {
  if (current.length >= max || text.length === 0) return current
  return current + text.slice(0, max - current.length)
}

function completeLines(text: string): string {
  const lastBreak = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r'))
  return lastBreak >= 0 ? text.slice(0, lastBreak + 1) : ''
}

export class LoginAttempt {
  readonly id: number
  readonly child: ChildProcess
  readonly exitPromise: Promise<number | null>

  private readonly shutdown: ChildShutdown
  private readonly stdoutDecoder = new StringDecoder('utf8')
  private readonly stderrDecoder = new StringDecoder('utf8')
  private readonly urlReady: Promise<void>
  private markUrlReady: () => void = () => {}
  private resolveExit: (code: number | null) => void = () => {}

  private active = true
  private failedEarly = false
  private authUrlValue: string | null = null
  private expectedPortValue: number | null = null
  private unrecognizedSeen = false
  private combinedTail = ''
  private stderrTail = ''
  private urlTimer: ReturnType<typeof setTimeout> | undefined
  private lifetimeTimer: ReturnType<typeof setTimeout> | undefined
  private partialTimer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly init: LoginAttemptInit) {
    this.id = init.id
    this.child = init.child
    this.shutdown = new ChildShutdown(init.child, init.killGraceMs ?? DEFAULT_KILL_GRACE_MS)
    this.exitPromise = new Promise<number | null>((resolve) => { this.resolveExit = resolve })
    this.urlReady = new Promise<void>((resolve) => { this.markUrlReady = resolve })

    init.child.stdout?.on('data', (chunk: Buffer) => this.inspect(chunk, false))
    init.child.stderr?.on('data', (chunk: Buffer) => this.inspect(chunk, true))
    init.child.once('error', () => this.fail(LOGIN_FAILURE.childError))
    init.child.once('close', (code) => this.onClose(typeof code === 'number' ? code : null))

    // The lifetime reaper is deliberately not unref'd: while a login child
    // exists, it is the guarantee that the attempt is torn down.
    this.urlTimer = setTimeout(() => {
      this.urlTimer = undefined
      if (!this.active || this.authUrlValue !== null) return
      this.tryParse(false)
      if (this.authUrlValue !== null || !this.active) return
      this.fail(this.unrecognizedSeen ? LOGIN_FAILURE.unrecognizedUrl : LOGIN_FAILURE.urlTimeout)
    }, init.loginUrlTimeoutMs)

    this.lifetimeTimer = setTimeout(() => {
      this.lifetimeTimer = undefined
      if (!this.active) return
      this.fail(LOGIN_FAILURE.expired)
    }, init.maxLifetimeMs)
  }

  get isActive(): boolean { return this.active }
  get authUrl(): string | null { return this.authUrlValue }
  get expectedPort(): number | null { return this.expectedPortValue }
  get sawUnrecognizedUrl(): boolean { return this.unrecognizedSeen }

  /** Resolves on the first accepted sign-in URL, a failure, or an exit. */
  awaitAuthorizeUrl(): Promise<void> { return this.urlReady }

  private inspect(chunk: Buffer, isStderr: boolean): void {
    const text = (isStderr ? this.stderrDecoder : this.stdoutDecoder).write(chunk)
    this.combinedTail = appendBounded(this.combinedTail, text, MAX_LOGIN_OUTPUT_CHARS)
    if (isStderr) this.stderrTail = appendBounded(this.stderrTail, text, MAX_LOGIN_OUTPUT_CHARS)
    if (!this.active || this.authUrlValue !== null) return
    this.tryParse(true)
    if (this.authUrlValue === null) this.schedulePartialParse()
  }

  private schedulePartialParse(): void {
    if (this.partialTimer !== undefined) return
    this.partialTimer = setTimeout(() => {
      this.partialTimer = undefined
      if (!this.active || this.authUrlValue !== null) return
      this.tryParse(false)
    }, LOGIN_URL_PARSE_DELAY_MS)
    this.partialTimer.unref?.()
  }

  private tryParse(requireLineTerminator: boolean): void {
    const candidate = requireLineTerminator ? completeLines(this.combinedTail) : this.combinedTail
    if (!candidate) return
    const result = classifyLoginOutput(candidate)
    if (result.kind === 'url') {
      this.acceptAuthorizeUrl(result.authUrl, result.expectedPort)
      return
    }
    if (result.kind === 'unrecognized') this.unrecognizedSeen = true
  }

  private acceptAuthorizeUrl(url: string, expectedPort: number | null): void {
    if (!this.active || this.authUrlValue !== null) return
    this.authUrlValue = url
    this.expectedPortValue = expectedPort
    this.clearPartialTimer()
    this.markUrlReady()
    this.init.onAuthorizeUrl(this, url, expectedPort)
  }

  private clearPartialTimer(): void {
    if (this.partialTimer !== undefined) {
      clearTimeout(this.partialTimer)
      this.partialTimer = undefined
    }
  }

  /** The one shutdown routine: both timers and the child, in that order. */
  private shutdownAttempt(): void {
    this.clearPartialTimer()
    if (this.urlTimer !== undefined) {
      clearTimeout(this.urlTimer)
      this.urlTimer = undefined
    }
    if (this.lifetimeTimer !== undefined) {
      clearTimeout(this.lifetimeTimer)
      this.lifetimeTimer = undefined
    }
    this.shutdown.terminate()
  }

  private fail(message: string): void {
    if (!this.active || this.failedEarly) return
    this.active = false
    this.failedEarly = true
    this.shutdownAttempt()
    this.markUrlReady()
    this.init.onFailure(this, message)
  }

  /** Stop without reporting a failure (superseded, logout, dispose). */
  invalidate(): void {
    if (!this.active) {
      this.shutdownAttempt()
      return
    }
    this.active = false
    this.shutdownAttempt()
    this.markUrlReady()
  }

  private onClose(code: number | null): void {
    this.shutdown.noteClosed()
    this.shutdownAttempt()
    this.active = false
    this.markUrlReady()
    this.init.onSettled(this, {
      code,
      email: parseLoggedInEmail(this.combinedTail),
      diagnostic: redactSensitiveDiagnostic(this.stderrTail).trim(),
      sawUnrecognizedUrl: this.unrecognizedSeen,
      failedEarly: this.failedEarly,
    })
    this.resolveExit(code)
  }

  /**
   * Deliver a pasted authorization code on the child's stdin (headless flow).
   * Only an active attempt owns a writable pipe; a late submit after logout or
   * a newer login therefore fails here instead of writing to a dead process.
   */
  async writeCode(rawCode: string): Promise<void> {
    const code = validateOAuthCodeInput(rawCode)
    const stdin = this.child.stdin
    if (!this.active || !stdin || stdin.destroyed) {
      throw new AuthCallbackValidationError('No active OAuth login session is waiting for an authorization code.')
    }
    await new Promise<void>((resolve, reject) => {
      stdin.write(`${code}\n`, 'utf8', (err) => {
        if (err) {
          reject(new AuthCallbackValidationError('Could not deliver the authorization code to agy acp --login.'))
        } else {
          resolve()
        }
      })
    })
  }

  /** Wait for the child to close, bounded so a hung login cannot stall a route. */
  async waitForExit(timeoutMs: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        this.exitPromise.then(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs)
          timer.unref?.()
        }),
      ])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }
}
