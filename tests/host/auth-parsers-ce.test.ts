/** CE-3/CE-4 contract tests for the pure auth-surface helpers (src/host/acp/auth-parsers.ts). */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  AuthCallbackValidationError,
  classifyLoginOutput,
  redactSensitiveDiagnostic,
  validateLocalCallbackUrl,
} from '../../lib/host/acp/auth-parsers.js'

// ── CE-3: per-rule independent redaction samples ──

describe('CE-3 redactSensitiveDiagnostic', () => {
  it('redacts a JSON access_token field value', () => {
    const out = redactSensitiveDiagnostic('{"access_token":"abc123secretvalue"}')
    assert.equal(out.includes('abc123secretvalue'), false)
    assert.ok(out.includes('"<redacted>"'), out)
  })

  it('redacts an Authorization Bearer credential', () => {
    const out = redactSensitiveDiagnostic('Authorization: Bearer sk-abcdef1234567890')
    assert.equal(out.includes('sk-abcdef1234567890'), false)
    assert.ok(out.includes('Bearer <redacted>'), out)
  })

  it('redacts a ya29. Google access token', () => {
    const out = redactSensitiveDiagnostic('token ya29.a1B2c3D4e5F6g7H8')
    assert.equal(out.includes('ya29.a1B2c3D4e5F6g7H8'), false)
    assert.ok(out.includes('<redacted-token>'), out)
  })

  it('redacts a 1//0 refresh-token shape', () => {
    const out = redactSensitiveDiagnostic('token 1//0a1B2c3D4e5F6g7H8')
    assert.equal(out.includes('1//0a1B2c3D4e5F6g7H8'), false)
    assert.ok(out.includes('<redacted-token>'), out)
  })
})

// ── CE-4: classifyLoginOutput official-origin + loopback-port contract ──

/** Official authorization URL with the inner redirect encoded via URLSearchParams. */
function officialAuthUrl(redirectUri?: string, credentials?: string) {
  const params = new URLSearchParams({ client_id: 'abc' })
  if (redirectUri !== undefined) params.set('redirect_uri', redirectUri)
  const userInfo = credentials ? `${credentials}@` : ''
  return `https://${userInfo}accounts.google.com/o/oauth2/auth?${params.toString()}`
}

describe('CE-4 classifyLoginOutput', () => {
  it('accepts a localhost loopback redirect and reports its port', () => {
    const url = officialAuthUrl('http://localhost:55123/cb')
    const result = classifyLoginOutput(url)
    assert.deepEqual(result, { kind: 'url', authUrl: url, expectedPort: 55123 })
  })

  it('reports url with a null port for privileged loopback redirects', () => {
    for (const inner of ['http://127.0.0.1:80/cb', 'http://127.0.0.1:1023/cb']) {
      const result = classifyLoginOutput(officialAuthUrl(inner))
      assert.equal(result.kind, 'url', inner)
      assert.equal(result.kind === 'url' ? result.expectedPort : undefined, null, inner)
    }
  })

  it('accepts the unprivileged loopback port boundaries 1024 and 65535', () => {
    const low = classifyLoginOutput(officialAuthUrl('http://127.0.0.1:1024/cb'))
    const high = classifyLoginOutput(officialAuthUrl('http://127.0.0.1:65535/cb'))
    assert.equal(low.kind === 'url' ? low.expectedPort : undefined, 1024)
    assert.equal(high.kind === 'url' ? high.expectedPort : undefined, 65535)
  })

  it('treats an IPv6 loopback redirect as unrecognized (current contract)', () => {
    assert.deepEqual(classifyLoginOutput(officialAuthUrl('http://[::1]:55123/cb')), { kind: 'unrecognized' })
  })

  it('treats a redirect carrying credentials as unrecognized', () => {
    assert.deepEqual(classifyLoginOutput(officialAuthUrl('http://user:pass@localhost:55123/cb')), { kind: 'unrecognized' })
  })

  it('treats a lookalike loopback host as unrecognized', () => {
    assert.deepEqual(classifyLoginOutput(officialAuthUrl('http://localhost.evil.example:55123/cb')), { kind: 'unrecognized' })
  })

  it('treats a non-official https URL as unrecognized', () => {
    assert.deepEqual(classifyLoginOutput('https://evil.example/cb'), { kind: 'unrecognized' })
  })

  it('accepts an official-origin https redirect with a null port', () => {
    const url = officialAuthUrl('https://accounts.google.com/cb')
    const result = classifyLoginOutput(url)
    assert.deepEqual(result, { kind: 'url', authUrl: url, expectedPort: null })
  })

  it('accepts the out-of-band redirect target with a null port', () => {
    const url = officialAuthUrl('urn:ietf:wg:oauth:2.0:oob')
    const result = classifyLoginOutput(url)
    assert.deepEqual(result, { kind: 'url', authUrl: url, expectedPort: null })
  })

  it('accepts an authorization request with client_id only (null port)', () => {
    const url = officialAuthUrl()
    const result = classifyLoginOutput(url)
    assert.deepEqual(result, { kind: 'url', authUrl: url, expectedPort: null })
  })

  it('treats an official URL with embedded credentials as unrecognized', () => {
    assert.deepEqual(classifyLoginOutput(officialAuthUrl('http://localhost:55123/cb', 'user:pass')), { kind: 'unrecognized' })
  })

  it('treats an empty client_id as unrecognized (current contract: only non-empty values count)', () => {
    assert.deepEqual(classifyLoginOutput('https://accounts.google.com/o/oauth2/auth?client_id='), { kind: 'unrecognized' })
  })
})

describe('CE-4 validateLocalCallbackUrl', () => {
  it('refuses any callback while no login waits on a port', () => {
    assert.throws(() => validateLocalCallbackUrl('http://localhost:55123/cb', null), AuthCallbackValidationError)
    assert.throws(() => validateLocalCallbackUrl('https://accounts.google.com/cb', null), AuthCallbackValidationError)
  })

  it('refuses non-loopback hosts even with the expected port', () => {
    assert.throws(() => validateLocalCallbackUrl('http://[::1]:55123/cb', 55123), AuthCallbackValidationError)
    assert.throws(() => validateLocalCallbackUrl('http://localhost.evil.example:55123/cb', 55123), AuthCallbackValidationError)
  })
})
