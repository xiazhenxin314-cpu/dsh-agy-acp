/**
 * Safe Antigravity authentication & quota manager (`agy usage --json`,
 * `agy acp --login` with strict loopback callback validation, and ACP v1
 * `logout`). Never reads or parses raw credential files on disk.
 *
 * One login is one `LoginAttempt` (see `login-attempt.ts`). The manager keeps
 * at most one live attempt, guards every state write with that attempt's
 * identity, and treats any callback from an older epoch as stale. Child
 * stdout/stderr never reaches the Client; only fixed messages and an exit
 * code do.
 *
 * @module host/acp/auth-manager
 */

import { spawn, type ChildProcess } from 'node:child_process'
import type {
  AgyAuthLoginState,
  AgyAuthQuotaGroup,
  AgyAuthStatus,
} from '../../shared/contracts.js'
import {
  clearObservedAgyTier,
  getObservedAgyTier,
  subscribeObservedAgyTier,
  type AgyTierInfo,
} from './agent-link.js'
import type { AgyProcessPool } from './process-pool.js'
import {
  AuthCallbackValidationError,
  DEFAULT_KILL_GRACE_MS,
  DEFAULT_LOGIN_URL_TIMEOUT_MS,
  DEFAULT_USAGE_CACHE_TTL_MS,
  LOGIN_PROCESS_MAX_LIFETIME_MS,
  MAX_USAGE_BYTES,
  USAGE_TIMEOUT_MS,
  buildSanitizedAgyEnv,
  parseAgyUsageJson,
  validateLocalCallbackUrl,
} from './auth-parsers.js'
import {
  ChildShutdown,
  LOGIN_FAILURE,
  LoginAttempt,
  loginExitFailureMessage,
  type LoginAttemptOutcome,
} from './login-attempt.js'

export {
  AuthCallbackValidationError,
  buildSanitizedAgyEnv,
  parseAgyUsageJson,
  parseLoggedInEmail,
  parseOAuthLoginOutput,
  validateLocalCallbackUrl,
  validateOAuthCodeInput,
} from './auth-parsers.js'
export { LOGIN_FAILURE, loginExitFailureMessage } from './login-attempt.js'

const CODE_EXCHANGE_TIMEOUT_MS = 15_000
const LOOPBACK_EXIT_WAIT_MS = 5_000
const LOOPBACK_REQUEST_TIMEOUT_MS = 10_000

export interface AgyAuthManagerOptions {
  readonly getAgyBin: () => string
  readonly getRemark: () => string
  readonly getPersistedEmail?: () => string
  readonly persistEmail?: (email: string) => void
  readonly pool?: Pick<AgyProcessPool, 'ensureLink'> & { dispose?: () => Promise<void> }
  readonly recyclePool?: () => Promise<void>
  readonly logger?: { debug?(...args: unknown[]): void; warn?(...args: unknown[]): void }
  readonly spawnProcess?: typeof spawn
  readonly fetchImpl?: typeof fetch
  readonly usageCacheTtlMs?: number
  readonly loginUrlTimeoutMs?: number
  /** Lifetime reaper for one login attempt; also bounds a hung ACP login. */
  readonly loginMaxLifetimeMs?: number
  /** SIGTERM -> SIGKILL window for login and usage children. */
  readonly killGraceMs?: number
}

export class AgyAuthManager {
  private readonly spawnImpl: typeof spawn
  private readonly fetchImpl: typeof fetch
  private readonly usageCacheTtlMs: number
  private readonly loginUrlTimeoutMs: number
  private readonly loginMaxLifetimeMs: number
  private readonly killGraceMs: number
  private readonly unsubTier: () => void

  private signedIn = false
  private accountEmail: string | null = null
  private tier: AgyTierInfo | null = null
  private quotaGroups: AgyAuthQuotaGroup[] = []
  private loginState: AgyAuthLoginState = 'idle'
  private authUrl: string | null = null
  private loginError: string | null = null

  private lastProbeAt = 0
  private probePromise: Promise<void> | undefined
  private usageAbort: AbortController | undefined
  private probeEpoch = 0
  private loginEpoch = 0
  private attempt: LoginAttempt | undefined
  private redemptionInFlight = false
  private recyclePromise: Promise<void> | undefined

  constructor(private readonly options: AgyAuthManagerOptions) {
    this.spawnImpl = options.spawnProcess ?? spawn
    this.fetchImpl = options.fetchImpl ?? fetch
    this.usageCacheTtlMs = options.usageCacheTtlMs ?? DEFAULT_USAGE_CACHE_TTL_MS
    this.loginUrlTimeoutMs = options.loginUrlTimeoutMs ?? DEFAULT_LOGIN_URL_TIMEOUT_MS
    this.loginMaxLifetimeMs = options.loginMaxLifetimeMs ?? LOGIN_PROCESS_MAX_LIFETIME_MS
    this.killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS
    this.tier = getObservedAgyTier()
    this.unsubTier = subscribeObservedAgyTier((tier) => {
      this.tier = tier
    })
  }

  private setAccountEmail(email: string | null): void {
    const normalized = email?.trim() || null
    if (this.accountEmail === normalized) return
    this.accountEmail = normalized
    this.options.persistEmail?.(normalized ?? '')
  }

  private snapshot(): AgyAuthStatus {
    const activeTier = this.signedIn ? (this.tier ?? getObservedAgyTier()) : null
    const knownEmail = this.accountEmail ?? (this.options.getPersistedEmail?.().trim() || null)
    return {
      signedIn: this.signedIn,
      accountEmail: this.signedIn ? knownEmail : null,
      tierName: activeTier?.name ?? null,
      tierId: activeTier?.id ?? null,
      quotaGroups: this.quotaGroups,
      remark: this.options.getRemark(),
      loginState: this.loginState,
      authUrl: this.authUrl,
      loginError: this.loginError,
    }
  }

  async getStatus(forceRefresh = false): Promise<AgyAuthStatus> {
    const now = Date.now()
    if (forceRefresh || this.lastProbeAt === 0 || now - this.lastProbeAt >= this.usageCacheTtlMs) {
      await this.probeUsage()
    }
    return this.snapshot()
  }

  /**
   * Non-blocking stale-while-revalidate status snapshot for latency-sensitive
   * paths (e.g. DSH <-> Antigravity engine switching). Never awaits `agy usage`.
   */
  getCachedStatus(): AgyAuthStatus {
    const now = Date.now()
    if (this.lastProbeAt === 0 || now - this.lastProbeAt >= this.usageCacheTtlMs) {
      void this.probeUsage().catch(() => {})
    }
    return this.snapshot()
  }

  private async probeUsage(): Promise<void> {
    if (this.probePromise) return this.probePromise
    const epoch = this.probeEpoch
    const controller = new AbortController()
    this.usageAbort = controller

    this.probePromise = (async () => {
      const result = await this.runUsageCli(controller.signal)
      // A logout/dispose during the probe invalidates it: a stale result must
      // not resurrect a signed-in identity.
      if (epoch !== this.probeEpoch || controller.signal.aborted) return
      this.applyUsageResult(result)
    })().finally(() => {
      if (this.usageAbort === controller) this.usageAbort = undefined
      this.probePromise = undefined
    })

    return this.probePromise
  }

  private applyUsageResult(result: { readonly signedIn: boolean; readonly quotaGroups: AgyAuthQuotaGroup[] }): void {
    this.lastProbeAt = Date.now()
    this.signedIn = result.signedIn
    this.quotaGroups = result.quotaGroups
    if (!result.signedIn) {
      this.tier = null
      this.setAccountEmail(null)
      clearObservedAgyTier()
    } else if (this.loginState === 'error' && !this.attempt?.isActive) {
      this.loginState = 'idle'
      this.authUrl = null
      this.loginError = null
    }
  }

  private runUsageCli(signal: AbortSignal): Promise<{
    readonly signedIn: boolean
    readonly quotaGroups: AgyAuthQuotaGroup[]
  }> {
    const empty = (): { readonly signedIn: boolean; readonly quotaGroups: AgyAuthQuotaGroup[] } => ({
      signedIn: false,
      quotaGroups: [],
    })

    return new Promise((resolve) => {
      let child: ChildProcess
      try {
        child = this.spawnImpl(this.options.getAgyBin(), ['usage', '--json'], {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: buildSanitizedAgyEnv(),
        })
      } catch {
        resolve(empty())
        return
      }

      const shutdown = new ChildShutdown(child, this.killGraceMs)
      const chunks: Buffer[] = []
      let bytes = 0
      let settled = false

      const finish = (res: { readonly signedIn: boolean; readonly quotaGroups: AgyAuthQuotaGroup[] }): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        resolve(res)
      }

      const timer = setTimeout(() => {
        shutdown.terminate()
        finish(empty())
      }, USAGE_TIMEOUT_MS)
      timer.unref?.()

      const onAbort = (): void => {
        shutdown.terminate()
        finish(empty())
      }
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) onAbort()

      child.stdout?.on('data', (chunk: Buffer) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        bytes += buf.length
        if (bytes > MAX_USAGE_BYTES) {
          shutdown.terminate()
          finish(empty())
          return
        }
        chunks.push(buf)
      })

      child.once('error', () => finish(empty()))
      child.once('close', (code) => {
        finish(code === 0 ? parseAgyUsageJson(Buffer.concat(chunks).toString('utf8')) : empty())
      })
    })
  }

  /** Drop the current attempt without publishing a failure (superseded, logout, dispose). */
  private stopLoginChild(): void {
    const attempt = this.attempt
    this.attempt = undefined
    attempt?.invalidate()
  }

  /**
   * True only for the live attempt of the current login epoch. A settled but
   * still-current attempt stays current so its redemption can finish; a
   * logout, dispose, or newer login makes every later callback stale.
   */
  private isCurrentAttempt(attempt: LoginAttempt): boolean {
    return this.attempt === attempt && attempt.id === this.loginEpoch
  }

  private handleAuthorizeUrl(attempt: LoginAttempt, url: string): void {
    if (!this.isCurrentAttempt(attempt) || !attempt.isActive) return
    this.authUrl = url
    this.loginState = 'pending'
    this.loginError = null
  }

  private handleFailure(attempt: LoginAttempt, message: string): void {
    if (!this.isCurrentAttempt(attempt)) return
    this.loginState = 'error'
    this.loginError = message
    this.authUrl = null
  }

  /**
   * The only place a login attempt can move the manager's auth state; a stale
   * attempt is ignored, so a late close cannot re-sign-in a signed-out user.
   */
  private handleSettled(attempt: LoginAttempt, outcome: LoginAttemptOutcome): void {
    if (!this.isCurrentAttempt(attempt)) return
    if (outcome.email) this.setAccountEmail(outcome.email)
    if (outcome.failedEarly) {
      if (outcome.diagnostic) {
        this.options.logger?.debug?.('dsh-agy-acp: agy acp --login stderr tail:', outcome.diagnostic)
      }
      return
    }
    if (outcome.code === 0) {
      this.signedIn = true
      this.loginState = 'idle'
      this.authUrl = null
      this.loginError = null
      this.lastProbeAt = 0
      this.recyclePromise = this.recyclePoolSafely()
      return
    }
    this.loginState = 'error'
    this.loginError = loginExitFailureMessage(outcome.code)
    if (outcome.diagnostic) {
      this.options.logger?.debug?.('dsh-agy-acp: agy acp --login stderr tail:', outcome.diagnostic)
    }
  }

  async startLogin(): Promise<AgyAuthStatus> {
    this.stopLoginChild()
    this.loginState = 'pending'
    this.authUrl = null
    this.loginError = null

    let child: ChildProcess
    try {
      child = this.spawnImpl(this.options.getAgyBin(), ['acp', '--login'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: buildSanitizedAgyEnv(),
      })
    } catch {
      this.loginState = 'error'
      this.loginError = LOGIN_FAILURE.spawnFailed
      return this.snapshot()
    }

    const attempt = new LoginAttempt({
      id: (this.loginEpoch += 1),
      child,
      loginUrlTimeoutMs: this.loginUrlTimeoutMs,
      maxLifetimeMs: this.loginMaxLifetimeMs,
      killGraceMs: this.killGraceMs,
      onAuthorizeUrl: (owner, url) => this.handleAuthorizeUrl(owner, url),
      onFailure: (owner, message) => this.handleFailure(owner, message),
      onSettled: (owner, outcome) => this.handleSettled(owner, outcome),
    })
    this.attempt = attempt
    await attempt.awaitAuthorizeUrl()
    return this.snapshot()
  }

  /**
   * Redeem a pasted callback URL or authorization code exactly once per
   * attempt. The attempt is snapshotted here; every later write is identity-
   * guarded, and a second concurrent submit is refused instead of racing the
   * first redemption (which would consume the code twice).
   */
  async submitCallbackUrl(callbackOrCode: string): Promise<AgyAuthStatus> {
    const attempt = this.attempt
    if (!attempt || !attempt.isActive) {
      throw new AuthCallbackValidationError('No active OAuth login session is waiting for an authorization callback.')
    }
    if (this.redemptionInFlight) {
      throw new AuthCallbackValidationError('An OAuth callback is already being processed.')
    }
    this.redemptionInFlight = true
    try {
      return await this.redeem(attempt, callbackOrCode)
    } finally {
      this.redemptionInFlight = false
    }
  }

  private async redeem(attempt: LoginAttempt, raw: string): Promise<AgyAuthStatus> {
    const port = attempt.expectedPort
    return port === null
      ? this.redeemAuthorizationCode(attempt, raw)
      : this.redeemLoopbackCallback(attempt, raw, port)
  }

  /** Headless flow: the code goes to the child's stdin. */
  private async redeemAuthorizationCode(attempt: LoginAttempt, raw: string): Promise<AgyAuthStatus> {
    if (/^\s*https?:\/\//i.test(raw)) {
      throw new AuthCallbackValidationError('Paste the authorization code, not the callback URL.')
    }
    await attempt.writeCode(raw)
    await attempt.waitForExit(CODE_EXCHANGE_TIMEOUT_MS)
    if (!this.isCurrentAttempt(attempt)) return this.snapshot()
    await this.recyclePromise?.catch(() => {})
    return this.getStatus(true)
  }

  /**
   * Loopback flow: fetch only 127.0.0.1 at the attempt's own port, with a path
   * and query taken from the validated URL. Any host in the pasted URL is
   * discarded, redirects are never followed, and only a 2xx answer counts.
   */
  private async redeemLoopbackCallback(attempt: LoginAttempt, raw: string, port: number): Promise<AgyAuthStatus> {
    const validated = validateLocalCallbackUrl(raw, port)
    const target = `http://127.0.0.1:${port}${validated.pathname}${validated.search}`

    let response: Response
    try {
      response = await this.fetchImpl(target, {
        method: 'GET',
        redirect: 'manual',
        headers: { accept: 'text/html' },
        signal: AbortSignal.timeout(LOOPBACK_REQUEST_TIMEOUT_MS),
      })
    } catch {
      throw new Error('Local OAuth callback request failed.')
    }

    try {
      const status = response.status
      if (status < 200 || status >= 300) {
        // 3xx (never followed) and 4xx are a caller/validation problem; a 5xx is
        // a loopback listener failure that the route reports as unavailable.
        if (status < 500) {
          throw new AuthCallbackValidationError(`Local OAuth callback was refused (HTTP ${status}).`)
        }
        throw new Error(`Local OAuth callback failed (HTTP ${status}).`)
      }
    } finally {
      await response.body?.cancel().catch(() => {})
    }

    await attempt.waitForExit(LOOPBACK_EXIT_WAIT_MS)
    if (!this.isCurrentAttempt(attempt)) return this.snapshot()
    await this.recyclePromise?.catch(() => {})
    return this.getStatus(true)
  }

  /**
   * Sign out. The local status reset happens first and unconditionally: the
   * ACP/pool step can fail, but it can never leave `signedIn: true` next to a
   * cleared identity, and it never turns logout into a thrown route error.
   */
  async logout(): Promise<AgyAuthStatus> {
    this.stopLoginChild()
    this.invalidateProbe()
    this.resetAuthState()

    try {
      if (this.options.pool) {
        const link = await this.options.pool.ensureLink()
        try {
          await link.logout()
        } finally {
          await this.recyclePoolSafely()
        }
      }
    } catch {
      this.options.logger?.warn?.('dsh-agy-acp: ACP logout failed; local auth state was still reset.')
    }

    return this.snapshot()
  }

  /** Identity, quota, tier, and login fields reset as one unit. */
  private resetAuthState(): void {
    this.signedIn = false
    this.tier = null
    this.quotaGroups = []
    this.loginState = 'idle'
    this.authUrl = null
    this.loginError = null
    this.lastProbeAt = Date.now()
    this.setAccountEmail(null)
    clearObservedAgyTier()
  }

  /** Cancel and epoch-invalidate any in-flight usage probe. */
  private invalidateProbe(): void {
    this.probeEpoch += 1
    this.usageAbort?.abort()
    this.usageAbort = undefined
  }

  private async recyclePoolSafely(): Promise<void> {
    try {
      if (this.options.recyclePool) {
        await this.options.recyclePool()
      } else if (this.options.pool?.dispose) {
        await this.options.pool.dispose()
      }
    } catch {
      this.options.logger?.warn?.('dsh-agy-acp: pool recycle after auth change failed.')
    }
  }

  async dispose(): Promise<void> {
    this.unsubTier()
    this.stopLoginChild()
    this.invalidateProbe()
  }
}
