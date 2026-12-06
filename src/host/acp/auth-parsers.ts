/**
 * Pure helpers for the Antigravity auth surface: sanitized child env,
 * `agy usage --json` parsing, OAuth login-output classification (official
 * origin allowlist, redirect_uri-derived callback port), loopback callback
 * validation, and diagnostic redaction.
 *
 * Nothing here spawns a process or performs I/O, so every helper is safe to
 * call from a test with synthetic strings. Process lifetime and kill
 * escalation live in `login-attempt.ts`.
 *
 * @module host/acp/auth-parsers
 */

import type { AgyAuthQuotaBucket, AgyAuthQuotaGroup } from '../../shared/contracts.js'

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
/** How long a line-less login-output burst may stay quiet before it is parsed. */
export const LOGIN_URL_PARSE_DELAY_MS = 120
/** Per-field cap for retained login output (never echoed to the Client). */
export const MAX_LOGIN_OUTPUT_CHARS = 64 * 1024
/** SIGTERM -> SIGKILL window used by `ChildShutdown`. */
export const DEFAULT_KILL_GRACE_MS = 1_500
/** An OAuth loopback listener is only trusted at an unprivileged port. */
export const MIN_LOOPBACK_PORT = 1024
export const MAX_LOOPBACK_PORT = 65_535

/**
 * The only origins an `agy acp --login` sign-in URL may use. A URL outside
 * this list is reported as unrecognized instead of being shown to the user:
 * the CLI prints attacker-controlled text only if its own output was tampered
 * with, and a pasted token must never leave the Host.
 */
export const LOGIN_URL_ORIGINS: readonly string[] = [
  'https://accounts.google.com',
  'https://oauth2.googleapis.com',
  'https://antigravity.google',
]

export class AuthCallbackValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AuthCallbackValidationError'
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
      buckets.push({ id, name, remainingFraction: fraction, resetTime })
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
/** A sign-in URL taken from the CLI output, plus its loopback callback port. */
export interface ParsedLoginUrl {
  readonly authUrl: string
  readonly expectedPort: number | null
}

/**
 * Classification of one `agy acp --login` output burst. `unrecognized` is a
 * distinct state, not a timeout: the CLI printed an https URL that is not an
 * official sign-in endpoint, so the Host keeps waiting but reports the
 * difference instead of silently treating it as "no output yet".
 */
export type LoginOutputClassification =
  | ({ readonly kind: 'url' } & ParsedLoginUrl)
  | { readonly kind: 'unrecognized' }
  | { readonly kind: 'none' }

const HTTPS_URL_PATTERN = /https:\/\/[^\s"'<>\[\]`]+/gi
const TRAILING_PUNCTUATION = /[),.;}]+$/u

export function isAllowedLoginUrl(rawUrl: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  if (parsed.username !== '' || parsed.password !== '') return false
  return LOGIN_URL_ORIGINS.includes(parsed.origin)
}

/**
 * Read the loopback callback port from the *selected* authorization URL's
 * `redirect_uri` only. Buffer text elsewhere is never a port source, and a
 * privileged or out-of-range port is refused (treated as no loopback port,
 * i.e. the headless code-paste flow).
 */
function loopbackRedirectPort(authUrl: string): number | null {
  const parsed = new URL(authUrl)
  const redirectRaw = parsed.searchParams.get('redirect_uri')
  if (!redirectRaw) return null
  let redirect: URL
  try {
    redirect = new URL(redirectRaw)
  } catch {
    return null
  }
  if (redirect.protocol !== 'http:') return null
  if (redirect.hostname !== '127.0.0.1' && redirect.hostname !== 'localhost') return null
  if (redirect.username !== '' || redirect.password !== '') return null
  const port = Number(redirect.port)
  if (!Number.isInteger(port) || port < MIN_LOOPBACK_PORT || port > MAX_LOOPBACK_PORT) return null
  return port
}

function hasSafeRedirectUri(authUrl: string): boolean {
  const parsed = new URL(authUrl)
  const redirectRaw = parsed.searchParams.get('redirect_uri')
  if (!redirectRaw) return true
  if (redirectRaw === 'urn:ietf:wg:oauth:2.0:oob') return true
  if (loopbackRedirectPort(authUrl) !== null) return true
  try {
    const redirect = new URL(redirectRaw)
    if (redirect.username !== '' || redirect.password !== '') return false
    // A loopback redirect is never external even when its port is privileged or
    // out of range; that case is handled as the headless code-paste flow (no port).
    if (redirect.protocol === 'http:') return redirect.hostname === '127.0.0.1' || redirect.hostname === 'localhost'
    return redirect.protocol === 'https:' && LOGIN_URL_ORIGINS.includes(redirect.origin)
  } catch {
    return false
  }
}

export function classifyLoginOutput(output: string): LoginOutputClassification {
  let sawForeignHttps = false
  for (const match of output.matchAll(HTTPS_URL_PATTERN)) {
    const candidate = match[0].replace(TRAILING_PUNCTUATION, '')
    if (isAllowedLoginUrl(candidate) && looksLikeAuthorizationRequest(candidate) && hasSafeRedirectUri(candidate)) {
      return { kind: 'url', authUrl: candidate, expectedPort: loopbackRedirectPort(candidate) }
    }
    sawForeignHttps = true
  }
  return sawForeignHttps ? { kind: 'unrecognized' } : { kind: 'none' }
}

/**
 * An allowlisted origin alone is not enough: a plain docs/marketing link on
 * the same origin must never be shown as the sign-in URL. A real OAuth
 * authorization request carries at least one of these parameters.
 */
function looksLikeAuthorizationRequest(rawUrl: string): boolean {
  const parsed = new URL(rawUrl)
  for (const key of ['redirect_uri', 'response_type', 'client_id', 'code_challenge']) {
    // A bare `?client_id=` carries no request; only a non-empty value counts.
    const value = parsed.searchParams.get(key)
    if (value !== null && value.length > 0) return true
  }
  return false
}

/** Backwards-compatible view: only an allowlisted sign-in URL is returned. */
export function parseOAuthLoginOutput(output: string): ParsedLoginUrl | null {
  const result = classifyLoginOutput(output)
  return result.kind === 'url' ? { authUrl: result.authUrl, expectedPort: result.expectedPort } : null
}

export function validateLocalCallbackUrl(rawUrl: string, expectedPort: number | null): URL {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new AuthCallbackValidationError('Callback URL is required.')
  }
  if (
    expectedPort === null
    || !Number.isInteger(expectedPort)
    || expectedPort < MIN_LOOPBACK_PORT
    || expectedPort > MAX_LOOPBACK_PORT
  ) {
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

/** Cap for a retained (never published) diagnostic string. */
export const MAX_DIAGNOSTIC_CHARS = 2_000

const DIAGNOSTIC_RULES: readonly (readonly [RegExp, string])[] = [
  [/https?:\/\/[^\s"'<>]+/gi, '<redacted-url>'],
  [/\b4\/[0-9A-Za-z._~-]{8,}/g, '<redacted-code>'],
  [/\b(ya29\.[0-9A-Za-z._~-]{8,}|1\/\/0[0-9A-Za-z._~-]{8,})/g, '<redacted-token>'],
  [/\b(Bearer\s+)[0-9A-Za-z._~+/=-]{8,}/gi, '$1<redacted>'],
  [/"(code|state|access_token|id_token|refresh_token|code_verifier|client_secret)"\s*:\s*"[^"]*"/gi, '"$1":"<redacted>"'],
  [/\b(code|state|access_token|id_token|refresh_token|code_verifier)=([^\s&"']+)/gi, '$1=<redacted>'],
]

/**
 * Strip anything shaped like a callback URL or an OAuth code from text that
 * the Host may retain for local diagnostics. Child stdout/stderr is never sent
 * to the Client; this is the second line of defence for logs and snapshots.
 */
export function redactSensitiveDiagnostic(text: string): string {
  if (typeof text !== 'string' || text.length === 0) return ''
  let out = text
  for (const [pattern, replacement] of DIAGNOSTIC_RULES) {
    out = out.replace(pattern, replacement)
  }
  return out.slice(0, MAX_DIAGNOSTIC_CHARS)
}
