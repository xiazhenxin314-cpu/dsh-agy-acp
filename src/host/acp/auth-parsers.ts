/** Pure env sanitization, `agy usage --json` parsing, and OAuth SSRF validation helpers. */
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

export const DEFAULT_USAGE_CACHE_TTL_MS = 15_000
export const USAGE_TIMEOUT_MS = 12_000
export const MAX_USAGE_BYTES = 1024 * 1024
export const DEFAULT_LOGIN_URL_TIMEOUT_MS = 15_000
export const LOGIN_PROCESS_MAX_LIFETIME_MS = 10 * 60_000

export class AuthCallbackValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AuthCallbackValidationError'
  }
}

export function safeKill(child: ChildProcess | undefined): void {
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

