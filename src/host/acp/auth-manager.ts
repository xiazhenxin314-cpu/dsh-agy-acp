/**
 * Safe Antigravity authentication & quota manager (`agy usage --json`, `agy acp --login`
 * with strict loopback SSRF callback validation, and ACP v1 `logout`).
 * Never reads or parses raw credential files on disk.
 *
 * @module host/acp/auth-manager
 */

import { spawn, type ChildProcess } from 'node:child_process'
import type {
  AgyAuthLoginState,
  AgyAuthQuotaBucket,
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

const SANITIZED_ENV_KEYS = [
  'HOME', 'PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
] as const

const DEFAULT_USAGE_CACHE_TTL_MS = 15_000
const USAGE_TIMEOUT_MS = 12_000
const MAX_USAGE_BYTES = 1024 * 1024
const DEFAULT_LOGIN_URL_TIMEOUT_MS = 15_000
const LOGIN_PROCESS_MAX_LIFETIME_MS = 10 * 60_000

export class AuthCallbackValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AuthCallbackValidationError'
  }
}

function safeKill(child: ChildProcess | undefined): void {
  if (!child || typeof child.exitCode === 'number' || typeof child.signalCode === 'string' || child.killed) return
  try {
    child.kill('SIGTERM')
  } catch {
    // ignore kill failure if child already exited
  }
}

export function buildSanitizedAgyEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const key of SANITIZED_ENV_KEYS) {
    const val = baseEnv[key]
    if (typeof val === 'string' && val.length > 0) {
      out[key] = val
    }
  }
  return out
}

export function parseAgyUsageJson(stdout: string): {
  readonly signedIn: boolean
  readonly quotaGroups: AgyAuthQuotaGroup[]
} {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return { signedIn: false, quotaGroups: [] }
  }
  if (!parsed || typeof parsed !== 'object') {
    return { signedIn: false, quotaGroups: [] }
  }

  const root = parsed as {
    status?: unknown
    groups?: unknown
    command?: { data?: { groups?: unknown } }
  }
  const rawGroups = root.command?.data?.groups ?? root.groups
  if (!Array.isArray(rawGroups)) {
    return { signedIn: false, quotaGroups: [] }
  }

  const quotaGroups: AgyAuthQuotaGroup[] = []
  for (const group of rawGroups.slice(0, 30)) {
    if (!group || typeof group !== 'object') continue
    const g = group as { name?: unknown; displayName?: unknown; buckets?: unknown }
    if (!Array.isArray(g.buckets)) continue

    const buckets: AgyAuthQuotaBucket[] = []
    for (const bucket of g.buckets.slice(0, 80)) {
      if (!bucket || typeof bucket !== 'object') continue
      const b = bucket as {
        id?: unknown
        name?: unknown
        remaining_fraction?: unknown
        remainingFraction?: unknown
        reset_time?: unknown
        resetTime?: unknown
      }
      const fraction = typeof b.remaining_fraction === 'number' ? b.remaining_fraction : b.remainingFraction
      if (typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) {
        continue
      }
      const id = typeof b.id === 'string' && b.id.trim() ? b.id.trim() : `bucket-${buckets.length + 1}`
      const name = typeof b.name === 'string' && b.name.trim() ? b.name.trim() : id
      const rawReset = typeof b.reset_time === 'string' ? b.reset_time : b.resetTime
      const resetTime = typeof rawReset === 'string' && rawReset.trim() ? rawReset.trim() : null
      buckets.push({
        id,
        name,
        remainingFraction: fraction,
        resetTime,
      })
    }

    if (buckets.length > 0) {
      const rawName = typeof g.name === 'string' && g.name.trim() ? g.name : g.displayName
      const groupName = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : `Group ${quotaGroups.length + 1}`
      quotaGroups.push({ name: groupName, buckets })
    }
  }

  const signedIn = quotaGroups.length > 0 || root.status === 'SUCCESS'
  return { signedIn, quotaGroups }
}

export function parseLoggedInEmail(output: string): string | null {
  const match = /Logged in as\s+([^\s<>'"]+@[^\s<>'"]+?)\.?[\r\n\s]*$/im.exec(output)
    ?? /Logged in as\s+([^\s<>'"]+@[^\s<>'"]+)/i.exec(output)
  if (!match?.[1]) return null
  return match[1].replace(/\.+$/u, '')
}

export function validateOAuthCodeInput(rawInput: string): string {
  if (typeof rawInput !== 'string') {
    throw new AuthCallbackValidationError('Authorization code is required.')
  }
  const trimmed = rawInput.trim()
  if (!trimmed) {
    throw new AuthCallbackValidationError('Authorization code is required.')
  }
  if (trimmed.length > 2048 || /[\r\n\0]/.test(trimmed)) {
    throw new AuthCallbackValidationError('Authorization code must be a single line.')
  }
  return trimmed
}

export function parseOAuthLoginOutput(output: string): {
  readonly authUrl: string
  readonly expectedPort: number | null
} | null {
  const googleMatch = /https:\/\/accounts\.google\.com\/[^\s"'<>]+/i.exec(output)
  const fallbackMatch = /https:\/\/[^\s"'<>]+/i.exec(output)
  const rawUrl = googleMatch?.[0] ?? fallbackMatch?.[0]
  if (!rawUrl) return null

  const cleanUrl = rawUrl.replace(/[),.;]+$/u, '')
  let expectedPort: number | null = null
  try {
    const parsed = new URL(cleanUrl)
    const redirectRaw = parsed.searchParams.get('redirect_uri')
    if (redirectRaw) {
      const redirectUrl = new URL(redirectRaw)
      if (
        redirectUrl.protocol === 'http:'
        && (redirectUrl.hostname === 'localhost' || redirectUrl.hostname === '127.0.0.1')
        && redirectUrl.port
      ) {
        const port = Number(redirectUrl.port)
        if (Number.isInteger(port) && port > 0 && port <= 65535) {
          expectedPort = port
        }
      }
    }
  } catch {
    // Fallback regex below if URL query parsing failed.
  }

  if (expectedPort === null) {
    const redirectMatch = /redirect_uri=http(?:%3A|:)(?:%2F|\/){2}(?:localhost|127\.0\.0\.1)(?:%3A|:)(\d+)/i.exec(cleanUrl)
      ?? /http:\/\/(?:localhost|127\.0\.0\.1):(\d+)/i.exec(output)
    if (redirectMatch?.[1]) {
      const port = Number(redirectMatch[1])
      if (Number.isInteger(port) && port > 0 && port <= 65535) {
        expectedPort = port
      }
    }
  }

  return { authUrl: cleanUrl, expectedPort }
}

export function validateLocalCallbackUrl(rawUrl: string, expectedPort: number | null): URL {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new AuthCallbackValidationError('Callback URL is required.')
  }
  if (expectedPort === null || !Number.isInteger(expectedPort) || expectedPort <= 0) {
    throw new AuthCallbackValidationError('No active OAuth login session is waiting for a callback.')
  }

  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new AuthCallbackValidationError('Callback URL is malformed.')
  }

  if (parsed.protocol !== 'http:') {
    throw new AuthCallbackValidationError('Callback URL must use http:// loopback.')
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new AuthCallbackValidationError('Callback URL must not include credentials.')
  }
  if (parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    throw new AuthCallbackValidationError('Callback URL host must be localhost or 127.0.0.1.')
  }
  const port = parsed.port ? Number(parsed.port) : NaN
  if (!Number.isInteger(port) || port !== expectedPort) {
    throw new AuthCallbackValidationError(`Callback URL port must match active OAuth listener port ${expectedPort}.`)
  }

  return parsed
}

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
}

export class AgyAuthManager {
  private readonly spawnImpl: typeof spawn
  private readonly fetchImpl: typeof fetch
  private readonly usageCacheTtlMs: number
  private readonly loginUrlTimeoutMs: number
  private readonly unsubTier: () => void

  private signedIn = false
  private accountEmail: string | null = null
  private tier: AgyTierInfo | null = null
  private quotaGroups: AgyAuthQuotaGroup[] = []
  private loginState: AgyAuthLoginState = 'idle'
  private authUrl: string | null = null
  private loginError: string | null = null
  private expectedPort: number | null = null

  private lastProbeAt = 0
  private probePromise: Promise<void> | undefined
  private loginChild: ChildProcess | undefined
  private loginLifetimeTimer: ReturnType<typeof setTimeout> | undefined
  private loginExitPromise: Promise<number | null> | undefined
  private recyclePromise: Promise<void> | undefined

  constructor(private readonly options: AgyAuthManagerOptions) {
    this.spawnImpl = options.spawnProcess ?? spawn
    this.fetchImpl = options.fetchImpl ?? fetch
    this.usageCacheTtlMs = options.usageCacheTtlMs ?? DEFAULT_USAGE_CACHE_TTL_MS
    this.loginUrlTimeoutMs = options.loginUrlTimeoutMs ?? DEFAULT_LOGIN_URL_TIMEOUT_MS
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

  private async probeUsage(): Promise<void> {
    if (this.probePromise) return this.probePromise

    this.probePromise = (async () => {
      const result = await this.runUsageCli()
      this.lastProbeAt = Date.now()
      this.signedIn = result.signedIn
      this.quotaGroups = result.quotaGroups
      if (!result.signedIn) {
        this.tier = null
        this.setAccountEmail(null)
        clearObservedAgyTier()
      } else if (this.loginState === 'error' && !this.loginChild) {
        this.loginState = 'idle'
        this.authUrl = null
        this.loginError = null
      }
    })().finally(() => {
      this.probePromise = undefined
    })

    return this.probePromise
  }

  private runUsageCli(): Promise<{ readonly signedIn: boolean; readonly quotaGroups: AgyAuthQuotaGroup[] }> {
    return new Promise((resolve) => {
      let child: ChildProcess
      try {
        child = this.spawnImpl(this.options.getAgyBin(), ['usage', '--json'], {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: buildSanitizedAgyEnv(),
        })
      } catch {
        resolve({ signedIn: false, quotaGroups: [] })
        return
      }

      const chunks: Buffer[] = []
      let bytes = 0
      let settled = false
      const finish = (res: { readonly signedIn: boolean; readonly quotaGroups: AgyAuthQuotaGroup[] }): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(res)
      }

      const timer = setTimeout(() => {
        safeKill(child)
        finish({ signedIn: false, quotaGroups: [] })
      }, USAGE_TIMEOUT_MS)

      child.stdout?.on('data', (chunk: Buffer) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        bytes += buf.length
        if (bytes > MAX_USAGE_BYTES) {
          safeKill(child)
          finish({ signedIn: false, quotaGroups: [] })
          return
        }
        chunks.push(buf)
      })

      child.once('error', () => finish({ signedIn: false, quotaGroups: [] }))
      child.once('close', (code) => {
        finish(code === 0 ? parseAgyUsageJson(Buffer.concat(chunks).toString('utf8')) : { signedIn: false, quotaGroups: [] })
      })
    })
  }

  private stopLoginChild(): void {
    if (this.loginLifetimeTimer !== undefined) {
      clearTimeout(this.loginLifetimeTimer)
      this.loginLifetimeTimer = undefined
    }
    const prev = this.loginChild
    this.loginChild = undefined
    this.loginExitPromise = undefined
    this.expectedPort = null
    safeKill(prev)
  }

  async startLogin(): Promise<AgyAuthStatus> {
    this.stopLoginChild()
    this.loginState = 'pending'
    this.authUrl = null
    this.loginError = null
    this.expectedPort = null

    let child: ChildProcess
    try {
      child = this.spawnImpl(this.options.getAgyBin(), ['acp', '--login'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: buildSanitizedAgyEnv(),
      })
    } catch (err) {
      this.loginState = 'error'
      this.loginError = err instanceof Error ? err.message : String(err)
      return this.snapshot()
    }

    this.loginChild = child
    this.loginLifetimeTimer = setTimeout(() => {
      if (this.loginChild === child) {
        this.loginState = 'error'
        this.loginError = 'OAuth login timed out waiting for completion.'
        this.stopLoginChild()
      }
    }, LOGIN_PROCESS_MAX_LIFETIME_MS)
    this.loginLifetimeTimer.unref?.()

    const MAX_OUTPUT_CHARS = 64 * 1024
    let combinedOutput = ''
    let stderrText = ''
    let resolveReady: (() => void) | undefined
    let readySettled = false
    let partialParseTimer: ReturnType<typeof setTimeout> | undefined
    const clearPartialTimer = (): void => {
      if (partialParseTimer !== undefined) {
        clearTimeout(partialParseTimer)
        partialParseTimer = undefined
      }
    }
    const settleReady = (): void => {
      if (readySettled) return
      clearPartialTimer()
      readySettled = true
      resolveReady?.()
    }

    const tryParseOutput = (requireLineTerminator: boolean): void => {
      if (this.loginChild !== child) return
      const email = parseLoggedInEmail(combinedOutput)
      if (email) this.setAccountEmail(email)
      if (this.authUrl) return
      const candidate = requireLineTerminator
        ? (() => {
            const lastBreak = Math.max(combinedOutput.lastIndexOf('\n'), combinedOutput.lastIndexOf('\r'))
            return lastBreak >= 0 ? combinedOutput.slice(0, lastBreak + 1) : ''
          })()
        : combinedOutput
      if (!candidate) return
      const parsed = parseOAuthLoginOutput(candidate)
      if (!parsed) return
      this.authUrl = parsed.authUrl
      if (parsed.expectedPort !== null) {
        this.expectedPort = parsed.expectedPort
      }
      settleReady()
    }

    const inspectOutput = (chunk: Buffer, isStderr: boolean): void => {
      const text = chunk.toString('utf8')
      if (combinedOutput.length < MAX_OUTPUT_CHARS) {
        combinedOutput += text.slice(0, MAX_OUTPUT_CHARS - combinedOutput.length)
      }
      if (isStderr && stderrText.length < MAX_OUTPUT_CHARS) {
        stderrText += text.slice(0, MAX_OUTPUT_CHARS - stderrText.length)
      }
      if (this.loginChild !== child) return
      tryParseOutput(true)
      if (!this.authUrl) {
        clearPartialTimer()
        partialParseTimer = setTimeout(() => {
          partialParseTimer = undefined
          tryParseOutput(false)
        }, 120)
        partialParseTimer.unref?.()
      }
    }

    child.stdout?.on('data', (chunk: Buffer) => inspectOutput(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk), false))
    child.stderr?.on('data', (chunk: Buffer) => inspectOutput(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk), true))

    this.loginExitPromise = new Promise<number | null>((resolve) => {
      child.once('error', (err) => {
        if (this.loginChild === child) {
          this.loginState = 'error'
          this.loginError = err instanceof Error ? err.message : String(err)
          this.stopLoginChild()
        }
        settleReady()
        resolve(null)
      })
      child.once('close', (code) => {
        clearPartialTimer()
        if (this.loginChild !== child) { resolve(code); return }
        const finalEmail = parseLoggedInEmail(combinedOutput)
        if (finalEmail) this.setAccountEmail(finalEmail)
        if (this.loginLifetimeTimer !== undefined) {
          clearTimeout(this.loginLifetimeTimer)
          this.loginLifetimeTimer = undefined
        }
        this.loginChild = undefined
        this.expectedPort = null
        if (code === 0) {
          this.signedIn = true
          this.loginState = 'idle'
          this.authUrl = null
          this.loginError = null
          this.lastProbeAt = 0
          this.recyclePromise = this.recyclePoolSafely()
        } else {
          this.loginState = 'error'
          this.loginError = stderrText.trim() || `agy acp --login exited with code ${String(code ?? 'unknown')}`
        }
        settleReady()
        resolve(code)
      })
    })

    await new Promise<void>((resolve) => {
      if (readySettled) { resolve(); return }
      const timer = setTimeout(() => {
        clearPartialTimer()
        tryParseOutput(false)
        if (this.loginChild === child && !this.authUrl) {
          this.loginState = 'error'
          this.loginError = stderrText.trim() || 'Timed out waiting for OAuth login URL from agy acp --login.'
          this.stopLoginChild()
        }
        resolve()
      }, this.loginUrlTimeoutMs)
      resolveReady = () => { clearTimeout(timer); resolve() }
    })
    return this.snapshot()
  }

  async submitCallbackUrl(callbackOrCode: string): Promise<AgyAuthStatus> {
    const exitWait = this.loginExitPromise

    // Mode A: Headless / SSH code-paste flow (antigravity.google/oauth-callback -> write code to stdin).
    if (this.expectedPort === null) {
      const child = this.loginChild
      if (!child || !child.stdin || child.stdin.destroyed) {
        throw new AuthCallbackValidationError('No active OAuth login session is waiting for an authorization code.')
      }
      const cleanCode = validateOAuthCodeInput(callbackOrCode)
      await new Promise<void>((resolve, reject) => {
        child.stdin!.write(`${cleanCode}\n`, 'utf8', (err) => {
          if (err) reject(err)
          else resolve()
        })
      })
      if (exitWait) {
        let exitTimer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([
            exitWait,
            new Promise<void>((resolve) => {
              exitTimer = setTimeout(resolve, 15_000)
              exitTimer.unref?.()
            }),
          ])
        } finally {
          if (exitTimer !== undefined) clearTimeout(exitTimer)
        }
      }
      if (this.recyclePromise) {
        await this.recyclePromise.catch(() => {})
      }
      return this.getStatus(true)
    }

    // Mode B: Local loopback callback port flow (strict SSRF-validated loopback fetch).
    const validated = validateLocalCallbackUrl(callbackOrCode, this.expectedPort)
    const loopbackTarget = `http://127.0.0.1:${this.expectedPort}${validated.pathname}${validated.search}`

    const response = await this.fetchImpl(loopbackTarget, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    })

    try {
      if (response.status >= 500) {
        throw new Error(`Local OAuth callback returned HTTP ${response.status}`)
      }
    } finally {
      await response.body?.cancel().catch(() => {})
    }

    if (exitWait) {
      let exitTimer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          exitWait,
          new Promise<void>((resolve) => {
            exitTimer = setTimeout(resolve, 5_000)
            exitTimer.unref?.()
          }),
        ])
      } finally {
        if (exitTimer !== undefined) clearTimeout(exitTimer)
      }
    }
    if (this.recyclePromise) {
      await this.recyclePromise.catch(() => {})
    }

    return this.getStatus(true)
  }

  async logout(): Promise<AgyAuthStatus> {
    this.stopLoginChild()
    this.loginState = 'idle'
    this.authUrl = null
    this.loginError = null
    this.setAccountEmail(null)

    if (this.options.pool) {
      const link = await this.options.pool.ensureLink()
      try {
        await link.logout()
      } finally {
        await this.recyclePoolSafely()
      }
    }

    clearObservedAgyTier()
    this.tier = null
    this.signedIn = false
    this.quotaGroups = []
    this.lastProbeAt = Date.now()
    return this.snapshot()
  }

  private async recyclePoolSafely(): Promise<void> {
    try {
      if (this.options.recyclePool) {
        await this.options.recyclePool()
      } else if (this.options.pool?.dispose) {
        await this.options.pool.dispose()
      }
    } catch (err) {
      this.options.logger?.warn?.('dsh-agy-acp: pool recycle after auth change failed:', err)
    }
  }

  async dispose(): Promise<void> {
    this.unsubTier()
    this.stopLoginChild()
  }
}
