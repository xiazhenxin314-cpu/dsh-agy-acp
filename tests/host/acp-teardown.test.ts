import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { AcpAgentLink } from '../../lib/host/acp/agent-link.js'
import { AgyProcessPool } from '../../lib/host/acp/process-pool.js'
import { openOrReuseAcpSession } from '../../lib/host/driver/driver-helpers.js'

function fakeChild(exitsOn: 'SIGTERM' | 'SIGKILL') {
  const signals: string[] = []
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null,
    kill(signal: string) {
      signals.push(signal)
      if (signal === 'SIGKILL' || signal === exitsOn) {
        queueMicrotask(() => { child.exitCode = 0; child.emit('exit', 0) })
      }
      return true
    },
  })
  return { child, signals }
}

/** Minimal ACP agent double: answers initialize/session/new/session/close and logs each method. */
const FAKE_AGENT = [
  '#!/usr/bin/env node',
  "const fs = require('node:fs'), readline = require('node:readline')",
  "const log = (m) => { try { fs.appendFileSync(process.env.ACP_FAKE_LOG, m + '\\n') } catch {} }",
  "const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n')",
  "readline.createInterface({ input: process.stdin }).on('line', (line) => {",
  '  let msg; try { msg = JSON.parse(line) } catch { return }',
  "  log(msg.method ?? 'response')",
  '  const answer = () => {',
  "    if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } } } })",
  "    else if (msg.method === 'session/new') send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'fake-session' } })",
  "    else if (msg.method === 'session/close') send({ jsonrpc: '2.0', id: msg.id, result: {} })",
  '  }',
  "  const delay = Number(process.env.ACP_FAKE_INIT_DELAY_MS)",
  "  if (msg.method === 'initialize' && delay > 0) setTimeout(answer, delay)",
  '  else answer()',
  '})',
  "process.stdin.on('end', () => process.exit(0))",
].join('\n')

function fakePoolWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), 'agy-teardown-'))
  const bin = join(dir, 'fake-agy')
  writeFileSync(bin, FAKE_AGENT)
  chmodSync(bin, 0o755)
  const log = join(dir, 'frames.log')
  writeFileSync(log, '')
  const saved = { log: process.env.ACP_FAKE_LOG, delay: process.env.ACP_FAKE_INIT_DELAY_MS }
  process.env.ACP_FAKE_LOG = log
  process.env.ACP_FAKE_INIT_DELAY_MS = '0'
  const restore = () => {
    for (const [key, value] of [['ACP_FAKE_LOG', saved.log], ['ACP_FAKE_INIT_DELAY_MS', saved.delay]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value
    }
    rmSync(dir, { recursive: true, force: true })
  }
  const pool = () => new AgyProcessPool({ logger: { debug() {}, warn() {} } } as never, () => bin, () => {})
  const frames = () => readFileSync(log, 'utf8').split('\n').filter(Boolean)
  return { restore, pool, frames }
}

test('link close escalates to SIGKILL and resolves only after the child exit event', async () => {
  const { child, signals } = fakeChild('SIGKILL')
  const link = new AcpAgentLink(child as never, undefined, undefined, { closeGraceMs: 40 })
  let closed = false
  const closing = link.close().then(() => { closed = true })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(signals, ['SIGTERM'])
  assert.equal(closed, false)
  await closing
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL'])
})

test('a link whose child already exited closes without signalling it again', async () => {
  const { child, signals } = fakeChild('SIGTERM')
  const link = new AcpAgentLink(child as never)
  child.exitCode = 0
  child.emit('exit', 0)
  await link.close()
  assert.deepEqual(signals, [])
})

test('pool.dispose() during a connect aborts and closes the new link promptly', async () => {
  const ws = fakePoolWorkspace()
  process.env.ACP_FAKE_INIT_DELAY_MS = '2000'
  const pool = ws.pool()
  try {
    const connecting = pool.ensureLink()
    const started = Date.now()
    await pool.dispose()
    assert.ok(Date.now() - started < 1000, 'dispose aborts in-flight connect instead of waiting for peer timeout')
    await assert.rejects(connecting, /disposed during connect/)
    await assert.rejects(pool.ensureLink(), /disposed/)
  } finally {
    await pool.dispose()
    ws.restore()
  }
})

test('model discovery releases its throwaway session when the agent advertises session/close', async () => {
  const ws = fakePoolWorkspace()
  const pool = ws.pool()
  try {
    assert.deepEqual(await pool.discoverModels('/work'), [])
    assert.deepEqual(ws.frames().filter((frame) => frame.startsWith('session/')), ['session/new', 'session/close'])
  } finally {
    await pool.dispose()
    ws.restore()
  }
})

test('a link spawned by a new process never reuses a session saved by the previous one', async () => {
  const ws = fakePoolWorkspace()
  const first = ws.pool()
  const second = ws.pool()
  try {
    const previousProcess = await first.ensureLink()
    const newProcess = await second.ensureLink()
    // Both are the first link of their own process: the retired process-local
    // counter gave them the same number, so identity is what separates them.
    assert.notEqual(previousProcess.identity, newProcess.identity)
    const opened = await openOrReuseAcpSession({
      link: newProcess,
      sessionId: 'dsh-1',
      cwd: '/work',
      currentReplaceGen: 0,
      saved: {
        acpSessionId: 'old-session',
        cwd: '/work',
        syncedMessageCount: 3,
        lastSurfaceReplaceGeneration: 0,
        linkIdentity: previousProcess.identity,
      },
      systemPromptAppend: undefined,
      prepareMcp: async () => ({}),
      commitTenant: () => {},
      mcpBridge: { releaseTenant: () => {} },
      // A regression that reuses the id would issue session/load, which this fake
      // agent never answers; fail the test instead of hanging on it.
      signal: AbortSignal.timeout(5_000),
    })
    assert.deepEqual(opened, { acpSessionId: 'fake-session', isFreshAcpSession: true })
    assert.deepEqual(ws.frames().filter((frame) => frame.startsWith('session/')), ['session/new'])
  } finally {
    await first.dispose()
    await second.dispose()
    ws.restore()
  }
})

test('child exit marks link.closed (even on signal death), closes connection, and records bounded stderr diagnostics', async () => {
  const { child } = fakeChild('SIGTERM')
  const link = new AcpAgentLink(child as never)
  child.stderr.write('x'.repeat(5000) + 'TAIL_MARKER')
  await new Promise((resolve) => setTimeout(resolve, 10))

  // Start an RPC that will never get a peer response; child exit must fail it immediately.
  const pending = link.initialize()
  // Signal death leaves exitCode === null and killed === false on raw mocks.
  child.emit('exit', null, 'SIGKILL')

  assert.equal(link.closed, true)
  await assert.rejects(pending)
  const diag = link.getDiagnosticSummary()
  assert.match(diag, /exited via SIGKILL/)
  assert.match(diag, /TAIL_MARKER/)
  assert.ok(diag.length <= 4200, 'stderr tail must remain bounded')
})

test('stopWaitingOnCancel rejects a hung ACP RPC immediately when signal aborts', async () => {
  const { child } = fakeChild('SIGTERM')
  const link = new AcpAgentLink(child as never)
  const ac = new AbortController()
  const started = Date.now()
  const req = link.prompt('s-1', [{ type: 'text', text: 'hi' }], ac.signal)
  ac.abort(new Error('user cancelled'))
  await assert.rejects(req)
  assert.ok(Date.now() - started < 500, 'RPC must not wait for unresponsive peer after cancel')
  await link.close()
})

test('openOrReuseAcpSession rethrows loadSession failure when signal aborted or link closed instead of calling newSession', async () => {
  let newSessionCalls = 0
  const ac = new AbortController()
  const baseOpts = {
    sessionId: 'dsh-1',
    cwd: '/work',
    currentReplaceGen: 0,
    saved: {
      acpSessionId: 'old-session',
      cwd: '/work',
      syncedMessageCount: 2,
      lastSurfaceReplaceGeneration: 0,
      linkIdentity: 'link-1',
    },
    systemPromptAppend: undefined,
    prepareMcp: async () => ({}),
    commitTenant: () => {},
    mcpBridge: { releaseTenant: () => {} },
  }

  // Case 1: signal aborted during loadSession
  await assert.rejects(
    openOrReuseAcpSession({
      ...baseOpts,
      signal: ac.signal,
      link: {
        identity: 'link-1',
        closed: false,
        supportsLoadSession: true,
        loadSession: async () => {
          ac.abort()
          throw new Error('load aborted')
        },
        newSession: async () => {
          newSessionCalls += 1
          return { sessionId: 'should-not-happen' }
        },
      } as never,
    }),
    /load aborted/,
  )
  assert.equal(newSessionCalls, 0)

  // Case 2: link closed during loadSession
  await assert.rejects(
    openOrReuseAcpSession({
      ...baseOpts,
      signal: new AbortController().signal,
      link: {
        identity: 'link-1',
        closed: true,
        supportsLoadSession: true,
        loadSession: async () => { throw new Error('link died') },
        newSession: async () => {
          newSessionCalls += 1
          return { sessionId: 'should-not-happen' }
        },
      } as never,
    }),
    /link died/,
  )
  assert.equal(newSessionCalls, 0)
})

test('discoverModels closes its discovery session with an independent cleanup signal even when caller signal aborts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-disc-cancel-'))
  const bin = join(dir, 'fake-agy')
  const log = join(dir, 'frames.log')
  writeFileSync(bin, [
    '#!/usr/bin/env node',
    "const fs = require('node:fs'), readline = require('node:readline')",
    "const log = (m) => { try { fs.appendFileSync(process.env.ACP_FAKE_LOG, m + '\\n') } catch {} }",
    "const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n')",
    "readline.createInterface({ input: process.stdin }).on('line', (line) => {",
    '  let msg; try { msg = JSON.parse(line) } catch { return }',
    "  log(msg.method ?? 'response')",
    "  if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } } } })",
    "  else if (msg.method === 'session/new') send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'disc-cancel', configOptions: [{ id: 'model', category: 'model', type: 'select', name: 'Model', currentValue: 'm1', options: [{ value: 'm1', name: 'M1' }, { value: 'm2', name: 'M2' }] }] } })",
    '  // Leave the config RPC pending until the caller cancels it.',
    "  else if (msg.method === 'session/close') send({ jsonrpc: '2.0', id: msg.id, result: {} })",
    '})',
    "process.stdin.on('end', () => process.exit(0))",
  ].join('\n'))
  chmodSync(bin, 0o755)
  writeFileSync(log, '')
  const prevLog = process.env.ACP_FAKE_LOG
  process.env.ACP_FAKE_LOG = log
  const pool = new AgyProcessPool({ logger: { debug() {}, warn() {} } } as never, () => bin, () => {})
  try {
    const ac = new AbortController()
    const deadline = AbortSignal.timeout(5_000)
    const readFrames = () => readFileSync(log, 'utf8').split('\n').filter(Boolean)
    const discovery = pool.discoverModels('/work', AbortSignal.any([ac.signal, deadline]))
    // Cancel during an observed config RPC, not during child startup on a busy host.
    const cancelDuringProbe = async () => {
      while (!readFrames().includes('session/set_config_option')) await delay(10, undefined, { signal: deadline })
      ac.abort()
    }
    await Promise.all([discovery, cancelDuringProbe()])
    const frames = readFrames()
    assert.ok(frames.includes('session/close'), `expected session/close despite aborted caller signal, got ${JSON.stringify(frames)}`)
  } finally {
    await pool.dispose()
    if (prevLog === undefined) delete process.env.ACP_FAKE_LOG
    else process.env.ACP_FAKE_LOG = prevLog
    rmSync(dir, { recursive: true, force: true })
  }
})
