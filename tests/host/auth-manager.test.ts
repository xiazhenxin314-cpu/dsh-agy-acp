/**
 * Defensive tests for the Antigravity auth surface (P1-08): one cancellable
 * login attempt with an epoch guard, a logout reset that survives a failing
 * ACP/pool step, single-redemption callbacks, 2xx-only loopback exchange,
 * kill escalation, a cancellable usage probe, and the lifetime reaper.
 *
 * Every fixture here is synthetic: fake child processes (EventEmitter +
 * PassThrough), a fake fetch, and loopback URLs that are never actually
 * dialled. No real `agy`, no network, no credential file, no host/profile.
 *
 * Runs against the built host artifacts, like the sibling bridge tests:
 * rebuild lib first (`pnpm run build:host`), never against a stale lib.
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, it } from 'node:test'
import { clearObservedAgyTier } from '../../lib/host/acp/agent-link.js'
import {
  AgyAuthManager,
  AuthCallbackValidationError,
  LOGIN_FAILURE,
  buildSanitizedAgyEnv,
  loginExitFailureMessage,
  parseAgyUsageJson,
  parseOAuthLoginOutput,
  validateLocalCallbackUrl,
} from '../../lib/host/acp/auth-manager.js'
import { classifyLoginOutput } from '../../lib/host/acp/auth-parsers.js'

const GOOGLE_LOOPBACK_URL =
  'https://accounts.google.com/o/oauth2/auth?client_id=synthetic&redirect_uri=http%3A%2F%2F127.0.0.1%3A55123%2Fcb&response_type=code&state=xyz'
const GOOGLE_CODE_URL =
  'https://accounts.google.com/o/oauth2/auth?client_id=synthetic&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=xyz'

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function until(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('condition not reached in time')
    await sleep(5)
  }
}

interface FakeChildOptions {
  /** Ignore SIGTERM so the SIGKILL escalation path is observable. */
  readonly ignoreSigterm?: boolean
}

type FakeChild = EventEmitter & {
  readonly stdout: PassThrough
  readonly stderr: PassThrough
  readonly stdin: PassThrough
  readonly signals: string[]
  stdinText: string
  exitCode: number | null
  killed: boolean
  closed: boolean
  kill(signal?: NodeJS.Signals): boolean
  close(code?: number | null): void
}

/** A synthetic child process: pipes plus an explicit, observable lifecycle. */
function createFakeChild(options: FakeChildOptions = {}): FakeChild {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const stdin = new PassThrough()
  const signals: string[] = []
  const child = new EventEmitter() as unknown as FakeChild & Record<string, unknown>
  Object.assign(child, { stdout, stderr, stdin, signals, stdinText: '', exitCode: null, killed: false, closed: false })
  stdin.on('data', (chunk: Buffer) => { child.stdinText += chunk.toString('utf8') })
  child.close = (code: number | null = 0): void => {
    if (child.closed) return
    child.closed = true
    child.exitCode = typeof code === 'number' ? code : null
    child.emit('close', code)
  }
  child.kill = (signal: NodeJS.Signals = 'SIGTERM'): boolean => {
    signals.push(signal)
    child.killed = true
    if (signal === 'SIGKILL' || !options.ignoreSigterm) {
      queueMicrotask(() => { child.close(signal === 'SIGKILL' ? null : 0) })
    }
    return true
  }
  return child
}
describe('auth parsers (pure, synthetic strings)', () => {
  it('keeps only the allowlisted child env and never a secret', () => {
    const env = buildSanitizedAgyEnv({
      HOME: '/home/synthetic',
      PATH: '/usr/bin',
      LANG: 'en_US.UTF-8',
      HTTPS_PROXY: 'http://127.0.0.1:7890',
      NO_PROXY: 'localhost,127.0.0.1',
      DEEPSEEK_API_KEY: 'sk-synthetic-secret',
      DSH_AUTH_TOKEN: 'synthetic-token',
    })
    assert.deepEqual(env, {
      HOME: '/home/synthetic',
      PATH: '/usr/bin',
      LANG: 'en_US.UTF-8',
      HTTPS_PROXY: 'http://127.0.0.1:7890',
      NO_PROXY: 'localhost,127.0.0.1',
    })
  })

  it('parses agy usage --json and rejects malformed payloads', () => {
    const sample = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [{
            name: 'Gemini Models',
            buckets: [{ id: 'gemini-weekly', name: 'Weekly Limit Remaining', remaining_fraction: 0.42, reset_time: null }],
          }],
        },
      },
    })
    const parsed = parseAgyUsageJson(sample)
    assert.equal(parsed.signedIn, true)
    assert.equal(parsed.quotaGroups[0]?.buckets[0]?.remainingFraction, 0.42)
    assert.deepEqual(parseAgyUsageJson('not-json'), { signedIn: false, quotaGroups: [] })
    assert.deepEqual(parseAgyUsageJson('{"status":"ERROR"}'), { signedIn: false, quotaGroups: [] })
  })

  it('accepts official sign-in origins and flags every other https string', () => {
    const official = parseOAuthLoginOutput(`Open this URL:\n${GOOGLE_LOOPBACK_URL}\n`)
    assert.equal(official?.authUrl, GOOGLE_LOOPBACK_URL)
    assert.equal(official?.expectedPort, 55123)
    assert.equal(classifyLoginOutput(`see ${GOOGLE_CODE_URL}`).kind, 'url')
    assert.equal(classifyLoginOutput('nothing to see here').kind, 'none')
    const foreign = classifyLoginOutput('browse https://evil.example/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A55123%2Fcb')
    assert.equal(foreign.kind, 'unrecognized')
    assert.equal(parseOAuthLoginOutput('browse https://evil.example/auth'), null)
    // An allowlisted origin that is not an authorization request is not a login URL.
    assert.equal(classifyLoginOutput('docs: https://antigravity.google/docs/start').kind, 'unrecognized')
  })

  it('derives the callback port only from the selected URL redirect_uri, floored at 1024', () => {
    const privileged = parseOAuthLoginOutput(
      'https://accounts.google.com/o/oauth2/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A80%2Fcb',
    )
    assert.equal(privileged?.expectedPort, null)
    const noiseThenCodeFlow = parseOAuthLoginOutput(`listener on http://127.0.0.1:55123/ping\n${GOOGLE_CODE_URL}`)
    assert.equal(noiseThenCodeFlow?.expectedPort, null)
    const remoteRedirect = parseOAuthLoginOutput(
      'https://accounts.google.com/o/oauth2/auth?redirect_uri=http%3A%2F%2Fevil.example%3A55123%2Fcb',
    )
    // CE-4: a login link whose redirect_uri is neither loopback nor an official Google origin is rejected outright.
    assert.equal(remoteRedirect, null)
    assert.equal(classifyLoginOutput('https://accounts.google.com/o/oauth2/auth?redirect_uri=http%3A%2F%2Fevil.example%3A55123%2Fcb').kind, 'unrecognized')
  })

  it('strictly validates loopback callback URLs (host, scheme, credentials, port)', () => {
    assert.equal(validateLocalCallbackUrl('http://127.0.0.1:55123/cb?code=abc', 55123).hostname, '127.0.0.1')
    assert.equal(validateLocalCallbackUrl('http://localhost:55123/cb?code=abc', 55123).hostname, 'localhost')
    const rejected: Array<[string, number | null]> = [
      ['http://127.0.0.1:55123/cb', null],
      ['http://127.0.0.1:55123/cb', 80],
      ['http://127.0.0.1:9999/cb', 55123],
      ['https://127.0.0.1:55123/cb', 55123],
      ['http://evil.example.com:55123/cb', 55123],
      ['http://169.254.169.254:55123/latest/meta-data', 55123],
      ['http://user:pass@127.0.0.1:55123/cb', 55123],
    ]
    for (const [url, port] of rejected) {
      assert.throws(() => validateLocalCallbackUrl(url, port), AuthCallbackValidationError, url)
    }
  })
})
function createManager(overrides: Record<string, unknown>): AgyAuthManager {
  return new AgyAuthManager({
    getAgyBin: () => 'agy',
    getRemark: () => 'synthetic-remark',
    ...overrides,
  } as never)
}

/** A usage child that reports one signed-in quota group. */
function createSignedInUsageChild(): FakeChild {
  const child = createFakeChild()
  queueMicrotask(() => {
    child.stdout.write(JSON.stringify({
      status: 'SUCCESS',
      groups: [{ displayName: 'Gemini Models', buckets: [{ id: 'g-5h', name: '5h', remainingFraction: 0.8 }] }],
    }))
    child.close(0)
  })
  return child
}

function createSignedOutUsageChild(): FakeChild {
  const child = createFakeChild()
  queueMicrotask(() => {
    child.stdout.write('{"status":"UNAUTHENTICATED"}')
    child.close(1)
  })
  return child
}

describe('login attempt lifecycle and epoch guard', () => {
  it('decodes a multibyte URL split across chunks and accepts a pasted code', async () => {
    const login = createFakeChild()
    const output = Buffer.from(`请打开：${GOOGLE_CODE_URL}\n输入授权码：\n`, 'utf8')
    const split = output.indexOf(Buffer.from('请', 'utf8')) + 1 // inside the 3-byte char
    assert.ok(split > 0 && split < output.length)
    login.stdin.on('data', (chunk: Buffer) => {
      if (!chunk.toString('utf8').includes('\n')) return
      login.stdout.write('Logged in as alice.dev@gmail.com.\n')
      login.close(0)
    })
    const manager = createManager({
      spawnProcess: ((_bin: string, args: readonly string[]) => {
        if (args[0] === 'usage') return createSignedInUsageChild()
        queueMicrotask(() => {
          login.stdout.write(output.subarray(0, split))
          setTimeout(() => login.stdout.write(output.subarray(split)), 5)
        })
        return login
      }) as never,
      fetchImpl: (async () => { throw new Error('no loopback fetch expected') }) as never,
      loginUrlTimeoutMs: 500,
      usageCacheTtlMs: 60_000,
    })

    const started = await manager.startLogin()
    assert.equal(started.loginState, 'pending')
    assert.equal(started.authUrl, GOOGLE_CODE_URL)

    const done = await manager.submitCallbackUrl('4/0Ab-synthetic-code')
    assert.equal(login.stdinText, '4/0Ab-synthetic-code\n')
    assert.equal(done.signedIn, true)
    assert.equal(done.loginState, 'idle')
    assert.equal(done.accountEmail, 'alice.dev@gmail.com')
    assert.equal(done.loginError, null)
    await manager.dispose()
  })

  it('ignores a stale close(0) from the attempt killed by logout', async () => {
    let login: FakeChild | undefined
    const manager = createManager({
      spawnProcess: ((_bin: string, args: readonly string[]) => {
        if (args[0] === 'usage') return createSignedOutUsageChild()
        login = createFakeChild({ ignoreSigterm: true })
        queueMicrotask(() => login?.stdout.write(`${GOOGLE_LOOPBACK_URL}\n`))
        return login
      }) as never,
      killGraceMs: 20,
      loginUrlTimeoutMs: 500,
      usageCacheTtlMs: 60_000,
    })
    await manager.startLogin()
    assert.ok(login)

    const signedOut = await manager.logout()
    assert.equal(signedOut.signedIn, false)
    assert.equal(signedOut.loginState, 'idle')
    assert.equal(signedOut.authUrl, null)

    // The killed attempt closes only after the SIGKILL escalation.
    await until(() => login?.closed === true)
    const status = manager.getCachedStatus()
    assert.equal(status.signedIn, false)
    assert.equal(status.loginState, 'idle')
    assert.equal(status.accountEmail, null)
    assert.deepEqual(status.quotaGroups, [])
    await manager.dispose()
  })

  it('ignores callbacks from an older attempt once a newer login owns the epoch', async () => {
    const logins: FakeChild[] = []
    const manager = createManager({
      spawnProcess: ((_bin: string, args: readonly string[]) => {
        if (args[0] === 'usage') return createSignedOutUsageChild()
        const index = logins.length
        const child = createFakeChild({ ignoreSigterm: index === 0 })
        logins.push(child)
        const url = index === 0 ? GOOGLE_LOOPBACK_URL : GOOGLE_CODE_URL
        queueMicrotask(() => child.stdout.write(`${url}\n`))
        return child
      }) as never,
      killGraceMs: 20,
      loginUrlTimeoutMs: 500,
      usageCacheTtlMs: 60_000,
    })
    await manager.startLogin()
    const second = await manager.startLogin()
    assert.equal(second.authUrl, GOOGLE_CODE_URL)
    assert.equal(second.loginState, 'pending')
    const [older, newer] = logins
    assert.ok(older && newer)
    older.close(0) // a late success from the superseded attempt
    await tick()
    const status = manager.getCachedStatus()
    assert.equal(status.signedIn, false)
    assert.equal(status.loginState, 'pending')
    assert.equal(status.authUrl, GOOGLE_CODE_URL)
    await manager.dispose()
  })
  it('resets every field on logout even when the ACP link step fails', async () => {
    const login = createFakeChild()
    login.stdin.on('data', () => {
      login.stdout.write('Logged in as bob@example.com.\n')
      login.close(0)
    })
    const manager = createManager({
      spawnProcess: ((_bin: string, args: readonly string[]) => {
        if (args[0] === 'usage') return createSignedInUsageChild()
        queueMicrotask(() => login.stdout.write(`${GOOGLE_CODE_URL}\n`))
        return login
      }) as never,
      pool: { ensureLink: async () => { throw new Error('ACP link unavailable (synthetic)') } },
      loginUrlTimeoutMs: 500,
      usageCacheTtlMs: 60_000,
    })

    await manager.startLogin()
    const signedIn = await manager.submitCallbackUrl('4/0Ab-synthetic-code')
    assert.equal(signedIn.signedIn, true)
    assert.equal(signedIn.accountEmail, 'bob@example.com')
    assert.ok(signedIn.quotaGroups.length > 0)

    const out = await manager.logout()
    assert.equal(out.signedIn, false)
    assert.equal(out.accountEmail, null)
    assert.equal(out.tierName, null)
    assert.deepEqual(out.quotaGroups, [])
    assert.equal(out.loginState, 'idle')
    assert.equal(out.authUrl, null)
    assert.equal(out.loginError, null)
    await manager.dispose()
  })

  it('redeems one loopback callback once and refuses a concurrent second submit', async () => {
    const login = createFakeChild()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const fetches: Array<{ url: string; init: RequestInit | undefined }> = []
    const manager = createManager({
      spawnProcess: ((_bin: string, args: readonly string[]) => {
        if (args[0] === 'usage') return createSignedInUsageChild()
        queueMicrotask(() => login.stdout.write(`${GOOGLE_LOOPBACK_URL}\n`))
        return login
      }) as never,
      fetchImpl: (async (url: string, init?: RequestInit) => {
        fetches.push({ url, init })
        await gate
        login.close(0)
        return new Response('ok', { status: 200 })
      }) as never,
      loginUrlTimeoutMs: 500,
      usageCacheTtlMs: 60_000,
    })
    await manager.startLogin()

    // The pasted host is discarded: the request is always built for 127.0.0.1.
    const first = manager.submitCallbackUrl('http://localhost:55123/cb?code=one')
    await until(() => fetches.length === 1)
    await assert.rejects(
      manager.submitCallbackUrl('http://127.0.0.1:55123/cb?code=two'),
      (err: unknown) => err instanceof AuthCallbackValidationError && /already being processed/.test(err.message),
    )
    release()
    const done = await first
    assert.equal(fetches.length, 1)
    assert.equal(fetches[0]?.url, 'http://127.0.0.1:55123/cb?code=one')
    assert.equal(fetches[0]?.init?.method, 'GET')
    assert.equal(fetches[0]?.init?.redirect, 'manual')
    assert.equal(done.signedIn, true)
    await manager.dispose()
  })

  it('accepts only a 2xx loopback answer and always cancels the body', async () => {
    const login = createFakeChild()
    const statuses = [302, 400, 503]
    const cancelled: number[] = []
    let calls = 0
    const manager = createManager({
      spawnProcess: ((_bin: string, args: readonly string[]) => {
        if (args[0] === 'usage') return createSignedOutUsageChild()
        queueMicrotask(() => login.stdout.write(`${GOOGLE_LOOPBACK_URL}\n`))
        return login
      }) as never,
      fetchImpl: (async () => {
        const status = statuses[calls] ?? 200
        const index = calls++
        return {
          status,
          body: { cancel: async () => { cancelled.push(index) } },
        }
      }) as never,
      loginUrlTimeoutMs: 500,
      usageCacheTtlMs: 60_000,
    })
    await manager.startLogin()

    await assert.rejects(
      manager.submitCallbackUrl('http://127.0.0.1:55123/cb?code=one'),
      (err: unknown) => err instanceof AuthCallbackValidationError && /HTTP 302/.test(err.message),
    )
    await assert.rejects(
      manager.submitCallbackUrl('http://127.0.0.1:55123/cb?code=one'),
      (err: unknown) => err instanceof AuthCallbackValidationError && /HTTP 400/.test(err.message),
    )
    await assert.rejects(
      manager.submitCallbackUrl('http://127.0.0.1:55123/cb?code=one'),
      (err: unknown) => err instanceof Error && !(err instanceof AuthCallbackValidationError) && /HTTP 503/.test(err.message),
    )
    assert.deepEqual(cancelled.sort(), [0, 1, 2])
    await manager.dispose()
  })
  it('never exposes child stderr or a callback URL in the public status', async () => {
    const login = createFakeChild()
    const debugLog: string[] = []
    const secret = 'fatal code=4/0Ab-synthetic-secret-code at http://127.0.0.1:55123/cb?code=4%2F0Ab-synthetic-secret-code'
    const manager = createManager({
      spawnProcess: ((_bin: string, args: readonly string[]) => {
        if (args[0] === 'usage') return createSignedOutUsageChild()
        queueMicrotask(() => {
          login.stderr.write(`${secret}\n`)
          login.close(1)
        })
        return login
      }) as never,
      logger: { debug: (...args: unknown[]) => { debugLog.push(args.map(String).join(' ')) } },
      loginUrlTimeoutMs: 500,
      usageCacheTtlMs: 60_000,
    })

    const snap = await manager.startLogin()
    assert.equal(snap.loginState, 'error')
    assert.equal(snap.loginError, loginExitFailureMessage(1))
    const publicBody = JSON.stringify(snap)
    assert.equal(publicBody.includes('synthetic-secret-code'), false)
    assert.equal(publicBody.includes('127.0.0.1:55123'), false)
    const retained = debugLog.join('\n')
    assert.equal(retained.includes('synthetic-secret-code'), false)
    assert.match(retained, /<redacted-url>/)
    await manager.dispose()
  })

  it('escalates SIGTERM to SIGKILL but cancels escalation on an observed close', async () => {
    const stubborn = createFakeChild({ ignoreSigterm: true })
    const cooperative = createFakeChild()
    let logins = 0
    const manager = createManager({
      spawnProcess: ((_bin: string, args: readonly string[]) => {
        if (args[0] === 'usage') return createSignedOutUsageChild()
        return logins++ === 0 ? stubborn : cooperative
      }) as never,
      killGraceMs: 20,
      loginUrlTimeoutMs: 30,
      usageCacheTtlMs: 60_000,
    })

    const first = await manager.startLogin()
    assert.equal(first.loginError, LOGIN_FAILURE.urlTimeout)
    await until(() => stubborn.signals.includes('SIGKILL'))
    assert.deepEqual(stubborn.signals, ['SIGTERM', 'SIGKILL'])

    const second = await manager.startLogin()
    assert.equal(second.loginError, LOGIN_FAILURE.urlTimeout)
    await until(() => cooperative.signals.includes('SIGTERM'))
    await sleep(80)
    assert.deepEqual(cooperative.signals, ['SIGTERM'])
    await manager.dispose()
  })

  it('cancels the in-flight usage probe on dispose and discards its result', async () => {
    const usage = createFakeChild({ ignoreSigterm: true })
    const manager = createManager({
      spawnProcess: ((_bin: string, args: readonly string[]) => (args[0] === 'usage' ? usage : createFakeChild())) as never,
      killGraceMs: 20,
      usageCacheTtlMs: 60_000,
    })
    const pending = manager.getStatus(true)
    await until(() => usage.listenerCount('close') > 0)
    await manager.dispose()
    const snap = await pending
    assert.equal(snap.signedIn, false)
    assert.deepEqual(snap.quotaGroups, [])
    assert.equal(usage.signals[0], 'SIGTERM')
  })

  it('fires the login lifetime reaper while the child is still open', async () => {
    const login = createFakeChild({ ignoreSigterm: true })
    const manager = createManager({
      spawnProcess: ((_bin: string, args: readonly string[]) => (args[0] === 'usage' ? createSignedOutUsageChild() : login)) as never,
      loginUrlTimeoutMs: 5_000,
      loginMaxLifetimeMs: 25,
      killGraceMs: 15,
      usageCacheTtlMs: 60_000,
    })
    const startedAt = Date.now()
    const snap = await manager.startLogin()
    assert.ok(Date.now() - startedAt < 2_000)
    assert.equal(snap.loginState, 'error')
    assert.equal(snap.loginError, LOGIN_FAILURE.expired)
    await until(() => login.signals.includes('SIGTERM'))
    await manager.dispose()
    await until(() => login.closed)
  })
})

afterEach(() => {
  clearObservedAgyTier()
})