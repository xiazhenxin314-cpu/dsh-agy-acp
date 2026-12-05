import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, it } from 'node:test'
import { AcpAgentLink, clearObservedAgyTier } from '../../lib/host/acp/agent-link.js'
import {
  AgyAuthManager,
  AuthCallbackValidationError,
  buildSanitizedAgyEnv,
  parseAgyUsageJson,
  parseOAuthLoginOutput,
  validateLocalCallbackUrl,
} from '../../lib/host/acp/auth-manager.js'
import { FamilyDefaultTracker } from '../../lib/host/gate/rpc-gate.js'
import { registerAgyWebRoutes } from '../../lib/host/routes/api.js'

function createFakeChild() {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const child = Object.assign(new EventEmitter(), {
    stdout,
    stderr,
    exitCode: null as number | null,
    killed: false,
    kill() {
      child.killed = true
      if (child.exitCode === null) {
        child.exitCode = 0
        child.emit('close', 0)
      }
      return true
    },
  })
  return child
}

describe('AgyAuthManager helpers and SSRF validation', () => {
  it('sanitizes environment keeping HOME/PATH/LANG and proxy vars while stripping secrets', () => {
    const env = buildSanitizedAgyEnv({
      HOME: '/home/test',
      PATH: '/usr/bin',
      LANG: 'en_US.UTF-8',
      HTTPS_PROXY: 'http://127.0.0.1:7890',
      NO_PROXY: 'localhost,127.0.0.1',
      DEEPSEEK_API_KEY: 'sk-secret',
      DSH_AUTH_TOKEN: 'secret-token',
    })
    assert.deepEqual(env, {
      HOME: '/home/test',
      PATH: '/usr/bin',
      LANG: 'en_US.UTF-8',
      HTTPS_PROXY: 'http://127.0.0.1:7890',
      NO_PROXY: 'localhost,127.0.0.1',
    })
  })

  it('parses agy usage --json output and rejects malformed payloads', () => {
    const sample = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-weekly',
                  name: 'Weekly Limit Remaining',
                  remaining_fraction: 0.42,
                  reset_time: '2026-12-08T12:00:00Z',
                },
                {
                  id: 'gemini-5h',
                  name: 'Five Hour Limit Remaining',
                  remaining_fraction: 0.9,
                  reset_time: '2026-12-05T04:00:00Z',
                },
              ],
            },
          ],
        },
      },
    })
    const parsed = parseAgyUsageJson(sample)
    assert.equal(parsed.signedIn, true)
    assert.equal(parsed.quotaGroups.length, 1)
    assert.equal(parsed.quotaGroups[0]?.name, 'Gemini Models')
    assert.equal(parsed.quotaGroups[0]?.buckets[0]?.remainingFraction, 0.42)

    assert.deepEqual(parseAgyUsageJson('not-json'), { signedIn: false, quotaGroups: [] })
    assert.deepEqual(parseAgyUsageJson('{"status":"ERROR"}'), { signedIn: false, quotaGroups: [] })
  })

  it('parses OAuth URL + redirect_uri loopback port from login output', () => {
    const text = 'Open this URL in your browser:\nhttps://accounts.google.com/o/oauth2/v2/auth?client_id=abc&redirect_uri=http%3A%2F%2Flocalhost%3A43219%2Foauth2callback&response_type=code\n'
    const parsed = parseOAuthLoginOutput(text)
    assert.ok(parsed)
    assert.match(parsed.authUrl, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth/)
    assert.equal(parsed.expectedPort, 43219)
  })

  it('strictly validates loopback callback URLs to prevent SSRF', () => {
    const ok1 = validateLocalCallbackUrl('http://localhost:43219/oauth2callback?code=123', 43219)
    assert.equal(ok1.hostname, 'localhost')
    const ok2 = validateLocalCallbackUrl('http://127.0.0.1:43219/cb?code=123', 43219)
    assert.equal(ok2.hostname, '127.0.0.1')

    assert.throws(() => validateLocalCallbackUrl('http://localhost:43219/cb', null), AuthCallbackValidationError)
    assert.throws(() => validateLocalCallbackUrl('http://localhost:9999/cb', 43219), AuthCallbackValidationError)
    assert.throws(() => validateLocalCallbackUrl('https://localhost:43219/cb', 43219), AuthCallbackValidationError)
    assert.throws(() => validateLocalCallbackUrl('http://evil.example.com:43219/cb', 43219), AuthCallbackValidationError)
    assert.throws(() => validateLocalCallbackUrl('http://169.254.169.254:43219/latest/meta-data', 43219), AuthCallbackValidationError)
    assert.throws(() => validateLocalCallbackUrl('http://user:pass@localhost:43219/cb', 43219), AuthCallbackValidationError)
  })
})

describe('AgyAuthManager lifecycle & HTTP routes', () => {
  afterEach(() => {
    clearObservedAgyTier()
  })

  it('runs login -> callback -> pool recycle -> usage probe -> ACP logout cleanly', async () => {
    let usageSignedIn = false
    let recycled = 0
    const fetchedUrls: string[] = []
    const sentRpcMethods: string[] = []
    let activeLoginChild: ReturnType<typeof createFakeChild> | undefined

    const makeMockLink = () => {
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      stdin.on('data', (chunk) => {
        for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
          const req = JSON.parse(line)
          sentRpcMethods.push(req.method)
          stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: {} }) + '\n')
        }
      })
      const linkChild = Object.assign(new EventEmitter(), {
        stdin,
        stdout,
        stderr: new PassThrough(),
        exitCode: null as number | null,
        killed: false,
        kill() {
          linkChild.killed = true
          queueMicrotask(() => {
            linkChild.exitCode = 0
            linkChild.emit('exit', 0)
          })
          return true
        },
      }) as any
      return new AcpAgentLink(linkChild)
    }
    let currentLink = makeMockLink()

    const manager = new AgyAuthManager({
      getAgyBin: () => 'agy',
      getRemark: () => 'test-remark',
      pool: {
        ensureLink: async () => {
          if (currentLink.closed) currentLink = makeMockLink()
          return currentLink
        },
      },
      recyclePool: async () => {
        recycled += 1
        await currentLink.close()
      },
      spawnProcess: ((_cmd: string, args: readonly string[]) => {
        const child = createFakeChild()
        if (args[0] === 'usage') {
          queueMicrotask(() => {
            if (usageSignedIn) {
              child.stdout.write(JSON.stringify({
                status: 'SUCCESS',
                command: {
                  data: {
                    groups: [{ name: 'Gemini Models', buckets: [{ id: 'g-5h', name: '5h', remaining_fraction: 0.8, reset_time: null }] }],
                  },
                },
              }))
            }
            child.exitCode = usageSignedIn ? 0 : 1
            child.emit('close', child.exitCode)
          })
        } else if (args[0] === 'acp' && args[1] === '--login') {
          activeLoginChild = child
          queueMicrotask(() => {
            child.stdout.write('Visit https://accounts.google.com/o/oauth2/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A55123%2Fcb\n')
          })
        }
        return child as any
      }) as any,
      fetchImpl: (async (url: string) => {
        fetchedUrls.push(String(url))
        usageSignedIn = true
        if (activeLoginChild) {
          activeLoginChild.exitCode = 0
          activeLoginChild.emit('close', 0)
        }
        return new Response('ok', { status: 200 })
      }) as any,
      usageCacheTtlMs: 0,
      loginUrlTimeoutMs: 2000,
    })

    const initial = await manager.getStatus(true)
    assert.equal(initial.signedIn, false)
    assert.equal(initial.remark, 'test-remark')

    // Wire HTTP routes to verify auth endpoints and SSRF 400 rejection
    let handler: ((req: any, res: any) => Promise<void>) | undefined
    const unregister = registerAgyWebRoutes({
      ctx: {
        webServer: {
          register(opts: any) {
            handler = opts.handler
            return () => {}
          },
        },
        llm: { listProviders: () => [], listModels: async () => [] },
      } as any,
      config: { agyBin: 'agy', strictSingleModelLock: false } as any,
      pool: { probeBinary: async () => ({ installed: true, path: 'agy', version: '1.5.24', versionWarning: null }), getCachedModels: () => [] } as any,
      defaultsTracker: new FamilyDefaultTracker(),
      authManager: manager,
    })

    const callRoute = async (method: string, url: string, body?: unknown) => {
      const chunks = body !== undefined ? [Buffer.from(JSON.stringify(body), 'utf8')] : []
      const req = Object.assign((async function* () { yield* chunks })(), { method, url })
      let statusCode = 200
      let raw = ''
      const res = {
        set statusCode(c: number) { statusCode = c },
        get statusCode() { return statusCode },
        setHeader() {},
        end(d = '') { raw = String(d) },
      }
      await handler!(req, res)
      return { status: statusCode, json: JSON.parse(raw) }
    }

    const loginRes = await callRoute('POST', '/api/agy-acp/auth/login')
    assert.equal(loginRes.status, 200)
    assert.equal(loginRes.json.loginState, 'pending')
    assert.match(loginRes.json.authUrl, /^https:\/\/accounts\.google\.com\//)

    // SSRF attempt -> HTTP 400
    const ssrfRes = await callRoute('POST', '/api/agy-acp/auth/callback', {
      callbackUrl: 'http://evil.com:55123/cb?code=stolen',
    })
    assert.equal(ssrfRes.status, 400)
    const wrongPortRes = await callRoute('POST', '/api/agy-acp/auth/callback', {
      callbackUrl: 'http://127.0.0.1:9999/cb?code=x',
    })
    assert.equal(wrongPortRes.status, 400)

    // Valid loopback callback -> HTTP 200, signedIn=true, pool recycled
    const cbRes = await callRoute('POST', '/api/agy-acp/auth/callback', {
      callbackUrl: 'http://localhost:55123/cb?code=valid-code',
    })
    assert.equal(cbRes.status, 200)
    assert.equal(cbRes.json.signedIn, true)
    assert.equal(cbRes.json.quotaGroups[0].buckets[0].remainingFraction, 0.8)
    assert.deepEqual(fetchedUrls, ['http://127.0.0.1:55123/cb?code=valid-code'])
    assert.equal(recycled, 1)

    // ACP v1 logout -> sends 'logout', recycles pool, clears status
    const logoutRes = await callRoute('POST', '/api/agy-acp/auth/logout')
    assert.equal(logoutRes.status, 200)
    assert.equal(logoutRes.json.signedIn, false)
    assert.deepEqual(logoutRes.json.quotaGroups, [])
    assert.equal(logoutRes.json.tierName, null)
    assert.equal(sentRpcMethods.includes('logout'), true)
    assert.equal(recycled, 2)

    unregister()
    await manager.dispose()
  })

  it('supports headless antigravity.google/oauth-callback code-paste via stdin and captures signed-in email', async () => {
    const { PassThrough } = await import('node:stream')
    let writtenToStdin = ''
    let signedInNow = false

    const spawnMock = (_bin: string, args: readonly string[]) => {
      if (args[0] === 'usage') {
        const proc = new EventEmitter() as unknown as ChildProcess
        const out = new PassThrough()
        const err = new PassThrough()
        Object.assign(proc, { stdout: out, stderr: err, killed: false, kill: () => true })
        queueMicrotask(() => {
          out.end(JSON.stringify(signedInNow ? {
            status: 'SUCCESS',
            groups: [{ displayName: 'Gemini Models', buckets: [{ id: 'g', name: 'Five Hour Limit Remaining', remainingFraction: 0.9 }] }],
          } : { status: 'UNAUTHENTICATED', groups: [] }))
          proc.emit('close', signedInNow ? 0 : 1)
        })
        return proc
      }

      const proc = new EventEmitter() as unknown as ChildProcess
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      const stderr = new PassThrough()
      Object.assign(proc, { stdin, stdout, stderr, killed: false, kill: () => { (proc as unknown as { killed: boolean }).killed = true; return true } })

      stdin.on('data', (buf: Buffer) => {
        writtenToStdin += buf.toString('utf8')
        if (writtenToStdin.includes('\n')) {
          signedInNow = true
          stdout.write('Logged in as alice.dev@gmail.com.\n')
          stdout.end()
          proc.emit('close', 0)
        }
      })

      // Emit chunk-split OAuth URL (testing P1 #1 line-safe parsing too)
      queueMicrotask(() => {
        stdout.write('Open this link:\n  https://accounts.google.com/o/oauth2/auth?redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback')
        setTimeout(() => {
          stdout.write('&state=xyz123\nThen paste the authorization code:\n')
        }, 15)
      })
      return proc
    }

    const manager = new AgyAuthManager({
      getAgyBin: () => 'agy',
      getRemark: () => '',
      pool: {} as never,
      spawnProcess: spawnMock as never,
      usageCacheTtlMs: 0,
      loginUrlTimeoutMs: 2000,
    })

    const loginSnap = await manager.startLogin()
    assert.equal(loginSnap.loginState, 'pending')
    assert.equal(
      loginSnap.authUrl,
      'https://accounts.google.com/o/oauth2/auth?redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=xyz123',
    )

    const doneSnap = await manager.submitCallbackUrl('4/0Abco6U-test-auth-code')
    assert.equal(writtenToStdin.trim(), '4/0Abco6U-test-auth-code')
    assert.equal(doneSnap.signedIn, true)
    assert.equal(doneSnap.loginState, 'idle')
    assert.equal(doneSnap.accountEmail, 'alice.dev@gmail.com')

    await manager.dispose()
  })

  it('kills hung agy acp --login child process when loginUrlTimeoutMs expires', async () => {
    const { PassThrough } = await import('node:stream')
    let killed = false

    const spawnMock = () => {
      const proc = new EventEmitter() as unknown as ChildProcess
      Object.assign(proc, {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        killed: false,
        kill: () => { killed = true; (proc as unknown as { killed: boolean }).killed = true; return true },
      })
      return proc
    }

    const manager = new AgyAuthManager({
      getAgyBin: () => 'agy',
      getRemark: () => '',
      pool: {} as never,
      spawnProcess: spawnMock as never,
      loginUrlTimeoutMs: 60,
    })

    const snap = await manager.startLogin()
    assert.equal(snap.loginState, 'error')
    assert.equal(killed, true)

    await manager.dispose()
  })
})
