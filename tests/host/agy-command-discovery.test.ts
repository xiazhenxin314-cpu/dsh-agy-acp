/**
 * Host unit & route tests for automatic AGY command/skill discovery,
 * link-identity isolation, empty-update clearing, disk-mtime cooldown probes,
 * and `/api/agy-acp/commands` authorization.
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chmodSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, it } from 'node:test'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { AcpAgentLink, getAcpCommandsRevision, getLatestAcpCommands } from '../../lib/host/acp/agent-link.js'
import { AgyProcessPool } from '../../lib/host/acp/process-pool.js'
import { AcpSessionStore } from '../../lib/host/acp/session-store.js'
import {
  computeDefaultSkillRootsFingerprint,
  createAgyCommandDiscovery,
} from '../../lib/host/commands/agy-command-discovery.js'
import { resolveSessionCommands } from '../../lib/host/commands/command-helpers.js'
import { registerAgyWebRoutes } from '../../lib/host/routes/api.js'
import { buildFallbackCommandsSnapshot } from '../../lib/host/routes/helpers.js'

function createMockLink(onRequest?: (msg: any, stdout: PassThrough) => void) {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  stdin.on('data', (chunk) => {
    for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
      const msg = JSON.parse(line)
      onRequest?.(msg, stdout)
    }
  })
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr: new PassThrough(),
    exitCode: null,
    killed: false,
    kill: () => {
      child.killed = true
      queueMicrotask(() => {
        child.exitCode = 0
        child.emit('exit', 0)
      })
      return true
    },
  }) as any
  return { link: new AcpAgentLink(child), stdout }
}

async function createDurableStore(): Promise<AcpSessionStore> {
  const media = new Map<string, Record<string, Record<string, unknown>>>()
  const unit = (name: string) => {
    const tables = media.get(name) ?? (Object.create(null) as Record<string, Record<string, unknown>>)
    media.set(name, tables)
    return {
      loadAll: async () => ({ tables: structuredClone(tables), global: null }),
      putRecord: async (table: string, key: string, value: unknown) => {
        ;(tables[table] ??= Object.create(null))[key] = structuredClone(value)
      },
      close: async () => {},
    }
  }
  const storageCtx = {
    storage: { backend: { get: () => ({ kv: { open: async (spec: { name: string }) => unit(spec.name) } }) } },
    emit() {},
  }
  const store = new AcpSessionStore(
    { storageDomain: new DomainFacility(storageCtx as never, { backend: 'memory-fixture' }) } as never,
  )
  await store.init()
  return store
}

function sendAvailableCommands(stdout: PassThrough, sessionId: string, cmds: Array<{ name: string; description: string }>) {
  stdout.write(JSON.stringify({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'available_commands_update', availableCommands: cmds },
    },
  }) + '\n')
}

describe('AGY automatic command & skill discovery', () => {
  it('clears cached commands when available_commands_update sends an empty list and bumps revision', async (t) => {
    let seq = 0
    const { link, stdout } = createMockLink((msg) => {
      if (msg.method === 'session/new') {
        seq += 1
        const sid = `acp-empty-${seq}`
        if (seq === 1) {
          sendAvailableCommands(stdout, sid, [{ name: 'egm-review', description: 'Review doc' }])
        } else {
          sendAvailableCommands(stdout, sid, [])
        }
        stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: sid } }) + '\n')
      }
    })
    t.after(() => link.close())

    const r1 = await link.newSession('/tmp/proj')
    const rev1 = getAcpCommandsRevision()
    assert.deepEqual(link.getSessionCommands(r1.sessionId).map((c) => c.name), ['egm-review'])
    assert.deepEqual(getLatestAcpCommands(r1.sessionId).map((c) => c.name), ['egm-review'])

    const r2 = await link.newSession('/tmp/proj')
    const rev2 = getAcpCommandsRevision()
    assert.ok(rev2 > rev1, 'commandsRevision must bump when commands clear to empty')
    assert.deepEqual(link.getSessionCommands(r2.sessionId), [])
    assert.deepEqual(getLatestAcpCommands(r2.sessionId), [])
  })

  it('isolates non-AGY sessions, filters DSH command names, validates linkIdentity, and refreshes on disk fingerprint change with cooldown', async (t) => {
    const store = await createDurableStore()
    t.after(() => store.close())

    const agySession = Session.create(SessionId('sess-agy'))
    const dshSession = Session.create(SessionId('sess-dsh'))
    await store.saveEngine(agySession, { family: 'agy-acp', turnStarted: false })
    await store.saveEngine(dshSession, { family: 'dsh', turnStarted: false })

    let probeCount = 0
    let diskState = 'v1'
    let currentTime = 10_000

    const { link, stdout } = createMockLink((msg) => {
      if (msg.method === 'session/new') {
        probeCount += 1
        const sid = `acp-probe-${probeCount}`
        const cmds = diskState === 'v1'
          ? [
              { name: 'plan', description: 'DSH owned' },
              { name: 'model', description: 'DSH owned' },
              { name: 'grill-me', description: 'Interview' },
            ]
          : [
              { name: 'plan', description: 'DSH owned' },
              { name: 'grill-me', description: 'Interview' },
              { name: 'egm-review', description: 'EGM design review' },
            ]
        sendAvailableCommands(stdout, sid, cmds)
        stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: sid } }) + '\n')
      }
    })
    t.after(() => link.close())

    // Pre-existing bound ACP session opened during v1.
    const s1 = await link.newSession('/repo/p1')
    await store.set('sess-agy', {
      acpSessionId: s1.sessionId,
      cwd: '/repo/p1',
      syncedMessageCount: 0,
      lastSurfaceReplaceGeneration: 0,
      linkIdentity: link.identity,
    })

    // Mismatched linkIdentity must not read s1's session commands directly.
    await store.saveEngine(Session.create(SessionId('sess-foreign')), { family: 'agy-acp', turnStarted: true })
    await store.set('sess-foreign', {
      acpSessionId: 'foreign-acp-id',
      cwd: '/repo/p1',
      syncedMessageCount: 0,
      lastSurfaceReplaceGeneration: 0,
      linkIdentity: 'other-link-id',
    })

    const ctx: any = {
      agents: {
        get: (id: string) => {
          if (id === 'sess-agy') return { id, session: agySession }
          if (id === 'sess-dsh') return { id, session: dshSession }
          return undefined
        },
      },
      workingDirectory: { get: () => '/repo/p1' },
    }
    const pool: any = {
      currentLink: () => link,
      probeBinary: async () => ({ installed: true, path: '/usr/bin/agy', version: '1.5.26', versionWarning: null }),
      discoverModels: async (cwd: string) => {
        await link.newSession(cwd)
        return []
      },
      refreshCommands: async (cwd: string) => {
        const res = await link.newSession(cwd)
        return link.getSessionCommands(res.sessionId)
      },
    }

    // Foreign link falls back to cached commands rather than throwing or mixing ids.
    assert.deepEqual(resolveSessionCommands(pool, store, 'sess-foreign').map((c) => c.name), ['plan', 'model', 'grill-me'])

    const discovery = createAgyCommandDiscovery({
      ctx,
      config: {} as any,
      pool,
      sessionStore: store,
      observedAgySessions: new Set(['sess-agy']),
      cooldownMs: 5_000,
      now: () => currentTime,
      computeFingerprint: async () => ({
        globalFp: `global:${diskState}`,
        workspaceFp: `ws:${diskState}`,
        hasWorkspaceSkills: false,
      }),
    })

    await discovery.captureBaseline('/repo/p1')
    const probesAfterInit = probeCount

    // Non-AGY session fails closed with empty commands & skills.
    const dshSnap = await discovery.getCommandsSnapshot('sess-dsh')
    assert.deepEqual(dshSnap.commands, [])
    assert.deepEqual(dshSnap.skills, [])
    assert.equal(probeCount, probesAfterInit)

    // Unchanged disk fingerprint hits memory cache with zero new ACP probes.
    const snap1 = await discovery.getCommandsSnapshot('sess-agy')
    assert.deepEqual(snap1.skills?.map((s) => s.name), ['grill-me'])
    assert.equal(probeCount, probesAfterInit)

    // Simulate hot-installing `egm-review` while inside cooldown -> debounced.
    diskState = 'v2'
    currentTime += 1_000
    const snapCooldown = await discovery.getCommandsSnapshot('sess-agy')
    assert.deepEqual(snapCooldown.skills?.map((s) => s.name), ['grill-me'])
    assert.equal(probeCount, probesAfterInit)

    // After cooldown expires, single re-probe updates the already-bound session's view too.
    currentTime += 5_000
    const snap2 = await discovery.getCommandsSnapshot('sess-agy')
    assert.deepEqual(snap2.skills?.map((s) => s.name), ['grill-me', 'egm-review'])
    assert.ok((snap2.commandsRevision ?? 0) > (snap1.commandsRevision ?? 0))
    assert.equal(probeCount, probesAfterInit + 1)

    // Subsequent call with unchanged v2 fingerprint makes zero new probes.
    currentTime += 10_000
    const snap3 = await discovery.getCommandsSnapshot('sess-agy')
    assert.deepEqual(snap3.skills?.map((s) => s.name), ['grill-me', 'egm-review'])
    assert.equal(probeCount, probesAfterInit + 1)
  })

  it('computes async skill-root fingerprints reflecting nested plugin and workspace SKILL.md mutations', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'agy-fp-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const home = join(root, 'home')
    const cwd = join(root, 'repo')
    await mkdir(join(home, '.gemini', 'config', 'plugins', 'egm', 'skills', 'egm-review'), { recursive: true })
    await mkdir(join(cwd, '.agents', 'skills', 'local-skill'), { recursive: true })

    const fp1 = await computeDefaultSkillRootsFingerprint(home, cwd)
    assert.equal(fp1.hasWorkspaceSkills, true)

    await writeFile(join(home, '.gemini', 'config', 'plugins', 'egm', 'skills', 'egm-review', 'SKILL.md'), 'v1\n')
    const fp2 = await computeDefaultSkillRootsFingerprint(home, cwd)
    assert.notEqual(fp2.globalFp, fp1.globalFp)
    assert.equal(fp2.workspaceFp, fp1.workspaceFp)

    await writeFile(join(cwd, '.agents', 'skills', 'local-skill', 'SKILL.md'), 'v1\n')
    const fp3 = await computeDefaultSkillRootsFingerprint(home, cwd)
    assert.notEqual(fp3.workspaceFp, fp2.workspaceFp)
  })

  it('enforces owner admission and delegates GET /api/agy-acp/commands to getCommandsSnapshot', async () => {
    let handler: ((req: any, res: any, peer?: any) => Promise<void>) | undefined
    const seen: string[] = []
    const ctx = {
      get: (name: string) =>
        name === 'webServer'
          ? {
              register(opts: { handler: typeof handler }) {
                handler = opts.handler
                return () => {}
              },
            }
          : undefined,
    }
    const unregister = registerAgyWebRoutes({
      ctx: ctx as never,
      config: {} as never,
      pool: { probeBinary: async () => ({ installed: false, path: null, version: null, versionWarning: null }), getCachedModels: () => [] } as never,
      defaultsTracker: { getDshDefault: () => null, getAgyDefault: () => null, record() {} } as never,
      authorizeSession: async (id: string) => id === 'allowed-sess',
      getCommandsSnapshot: async (id: string) => {
        seen.push(id)
        return {
          sessionId: id,
          acpSessionId: null,
          commands: [{ name: 'egm-review', description: 'Review' }],
          skills: [{ name: 'egm-review', description: 'Review' }],
          commandsRevision: 42,
          mode: 'default',
          availableModes: ['default', 'accept-edits', 'plan'],
        }
      },
    })
    try {
      const invoke = async (url: string, peer: any) => {
        let status = 200
        let body = ''
        const res = {
          get statusCode() { return status },
          set statusCode(v: number) { status = v },
          setHeader() {},
          end(chunk: string) { body = chunk },
        }
        await handler!({ method: 'GET', url }, res, peer)
        return { status, json: JSON.parse(body) }
      }

      const viewer = await invoke('/api/agy-acp/commands?sessionId=allowed-sess', { principal: { kind: 'viewer' } })
      assert.equal(viewer.status, 403)

      const missingSession = await invoke('/api/agy-acp/commands', { principal: { kind: 'owner' } })
      assert.equal(missingSession.status, 400)

      const denied = await invoke('/api/agy-acp/commands?sessionId=other-sess', { principal: { kind: 'owner' } })
      assert.equal(denied.status, 403)

      const ok = await invoke('/api/agy-acp/commands?sessionId=allowed-sess', { principal: { kind: 'owner' } })
      assert.equal(ok.status, 200)
      assert.equal(ok.json.commandsRevision, 42)
      assert.deepEqual(ok.json.skills.map((s: any) => s.name), ['egm-review'])
      assert.deepEqual(seen, ['allowed-sess'])
    } finally {
      unregister()
    }
  })

  it('aborts GET /api/agy-acp/commands only on premature response close, not req close or ended response close', async () => {
    let handler: ((req: any, res: any, peer?: any) => Promise<void>) | undefined
    const ctx = {
      get: (name: string) =>
        name === 'webServer'
          ? {
              register(opts: { handler: typeof handler }) {
                handler = opts.handler
                return () => {}
              },
            }
          : undefined,
    }
    const observedSignals: AbortSignal[] = []
    let releaseSnapshot!: () => void
    let snapshotGate!: Promise<void>
    const resetGate = () => {
      snapshotGate = new Promise<void>((resolve) => { releaseSnapshot = resolve })
    }

    const unregister = registerAgyWebRoutes({
      ctx: ctx as never,
      config: {} as never,
      pool: { probeBinary: async () => ({ installed: false, path: null, version: null, versionWarning: null }), getCachedModels: () => [] } as never,
      defaultsTracker: { getDshDefault: () => null, getAgyDefault: () => null, record() {} } as never,
      authorizeSession: async () => true,
      getCommandsSnapshot: async (id: string, signal?: AbortSignal) => {
        if (signal) observedSignals.push(signal)
        await snapshotGate
        return {
          sessionId: id,
          acpSessionId: null,
          commands: [],
          skills: [],
          commandsRevision: 1,
          mode: 'default',
          availableModes: ['default'],
        }
      },
    })

    const makeRes = () => {
      const ee = new EventEmitter() as EventEmitter & {
        statusCode: number
        writableEnded: boolean
        setHeader(): void
        end(chunk: string): void
        body: string
      }
      ee.statusCode = 200
      ee.writableEnded = false
      ee.body = ''
      ee.setHeader = () => {}
      ee.end = (chunk: string) => {
        ee.writableEnded = true
        ee.body = chunk
      }
      return ee
    }

    try {
      // 1. req 'close' (e.g. from req.resume() middleware) must NOT abort getCommandsSnapshot;
      //    post-end res 'close' must also leave signal un-aborted and detach its listener.
      resetGate()
      const req1 = new EventEmitter() as EventEmitter & { method: string; url: string }
      req1.method = 'GET'
      req1.url = '/api/agy-acp/commands?sessionId=s1'
      const res1 = makeRes()
      const p1 = handler!(req1, res1, { principal: { kind: 'owner' } })
      await new Promise((r) => setImmediate(r))
      assert.equal(observedSignals.length, 1)
      assert.equal(res1.listenerCount('close'), 1)

      req1.emit('close')
      assert.equal(observedSignals[0]?.aborted, false)

      res1.writableEnded = true
      res1.emit('close')
      assert.equal(observedSignals[0]?.aborted, false)

      releaseSnapshot()
      await p1
      assert.equal(res1.listenerCount('close'), 0)

      // 2. Premature res 'close' (!res.writableEnded) aborts getCommandsSnapshot.
      resetGate()
      const req2 = new EventEmitter() as EventEmitter & { method: string; url: string }
      req2.method = 'GET'
      req2.url = '/api/agy-acp/commands?sessionId=s1'
      const res2 = makeRes()
      const p2 = handler!(req2, res2, { principal: { kind: 'owner' } })
      await new Promise((r) => setImmediate(r))
      assert.equal(observedSignals.length, 2)
      assert.equal(res2.listenerCount('close'), 1)

      res2.emit('close')
      assert.equal(observedSignals[1]?.aborted, true)

      releaseSnapshot()
      await p2
      assert.equal(res2.listenerCount('close'), 0)
    } finally {
      unregister()
    }
  })

  it('prevents pre-Turn-1 cross-workspace leaks, updates secondary cwds on global changes, and fails closed on empty/non-AGY fallback', async (t) => {
    const store = await createDurableStore()
    t.after(() => store.close())

    const sA = Session.create(SessionId('sess-ws-a'))
    const sB = Session.create(SessionId('sess-ws-b'))
    const sDsh = Session.create(SessionId('sess-ws-dsh'))
    await store.saveEngine(sA, { family: 'agy-acp', turnStarted: false })
    await store.saveEngine(sB, { family: 'agy-acp', turnStarted: false })
    await store.saveEngine(sDsh, { family: 'dsh', turnStarted: false })

    let globalState = 'g1'
    let nowMs = 20_000
    let probeSeq = 0

    const { link, stdout } = createMockLink((msg) => {
      if (msg.method === 'session/new') {
        probeSeq += 1
        const sid = `acp-multi-${probeSeq}`
        const cwd = msg.params?.cwd
        const cmds = [
          { name: 'global-skill', description: 'Global' },
          ...(globalState === 'g2' ? [{ name: 'global-hot-skill', description: 'Hot' }] : []),
          ...(cwd === '/repo/b' ? [{ name: 'b-secret-skill', description: 'Workspace B only' }] : []),
        ]
        sendAvailableCommands(stdout, sid, cmds)
        stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: sid } }) + '\n')
      }
    })
    t.after(() => link.close())

    // Prime workspace B first so link.cachedAvailableCommands contains b-secret-skill.
    await link.newSession('/repo/b')

    const ctx: any = {
      agents: {
        get: (id: string) => {
          if (id === 'sess-ws-a') return { id, session: sA }
          if (id === 'sess-ws-b') return { id, session: sB }
          if (id === 'sess-ws-dsh') return { id, session: sDsh }
          return undefined
        },
      },
      workingDirectory: {
        get: (session: any) => (session?.id === 'sess-ws-b' ? '/repo/b' : '/repo/a'),
      },
    }
    const pool: any = {
      currentLink: () => link,
      probeBinary: async () => ({ installed: true, path: '/usr/bin/agy', version: '1.5.26', versionWarning: null }),
      discoverModels: async () => [],
      refreshCommands: async (cwd: string) => {
        const res = await link.newSession(cwd)
        return link.getSessionCommands(res.sessionId)
      },
    }

    const discovery = createAgyCommandDiscovery({
      ctx,
      config: {} as any,
      pool,
      sessionStore: store,
      observedAgySessions: new Set(['sess-ws-a', 'sess-ws-b']),
      cooldownMs: 5_000,
      now: () => nowMs,
      computeFingerprint: async (cwd) => ({
        globalFp: globalState,
        workspaceFp: cwd === '/repo/b' ? 'ws:b' : 'ws:a',
        hasWorkspaceSkills: cwd === '/repo/b',
      }),
    })

    // Empty sessionId fails closed.
    const emptySnap = await discovery.getCommandsSnapshot('')
    assert.deepEqual(emptySnap.commands, [])
    assert.deepEqual(emptySnap.skills, [])

    // Fallback builder also fails closed for empty and non-AGY sessions.
    const fallbackDsh = buildFallbackCommandsSnapshot({ ctx, config: {}, pool, sessionStore: store, defaultsTracker: {} as any }, 'sess-ws-dsh')
    assert.deepEqual(fallbackDsh.commands, [])
    assert.deepEqual(fallbackDsh.skills, [])

    // Workspace B returns b-secret-skill, while unseen workspace A (even with hasWorkspaceSkills=false) never leaks b-secret-skill.
    const snapB1 = await discovery.getCommandsSnapshot('sess-ws-b')
    assert.deepEqual(snapB1.skills?.map((s) => s.name), ['global-skill', 'b-secret-skill'])

    const snapA1 = await discovery.getCommandsSnapshot('sess-ws-a')
    assert.deepEqual(snapA1.skills?.map((s) => s.name), ['global-skill'])

    // Global skill hot-install updates globalFp: BOTH workspace A and workspace B must refresh (B must not stay stale).
    globalState = 'g2'
    nowMs += 6_000
    const snapA2 = await discovery.getCommandsSnapshot('sess-ws-a')
    assert.deepEqual(snapA2.skills?.map((s) => s.name), ['global-skill', 'global-hot-skill'])

    const snapB2 = await discovery.getCommandsSnapshot('sess-ws-b')
    assert.deepEqual(snapB2.skills?.map((s) => s.name), ['global-skill', 'global-hot-skill', 'b-secret-skill'])
  })

  it('AgyProcessPool.refreshCommands isolates concurrent cwds, honors AbortSignal, and awaits dispose()', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'agy-pool-refresh-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const bin = join(dir, 'fake-agy')
    await writeFile(bin, `#!/usr/bin/env node
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
let seq = 0;
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }) + '\\n');
  } else if (msg.method === 'session/new') {
    seq += 1;
    const sid = 's-' + seq;
    const cwd = msg.params?.cwd;
    const delay = cwd === '/cwd-slow' ? 120 : 15;
    setTimeout(() => {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: sid, update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'cmd-' + cwd.slice(1), description: cwd }] } },
      }) + '\\n');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: sid } }) + '\\n');
    }, delay);
  } else if (msg.method === 'session/close') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
  }
});
`)
    chmodSync(bin, 0o755)

    const pool = new AgyProcessPool({ logger: { debug() {}, warn() {} } } as never, () => bin, () => {})
    t.after(() => pool.dispose())

    // Concurrent calls for distinct cwds do not collapse into each other.
    const [slowCmds, fastCmds] = await Promise.all([
      pool.refreshCommands('/cwd-slow'),
      pool.refreshCommands('/cwd-fast'),
    ])
    assert.deepEqual(slowCmds.map((c) => c.name), ['cmd-cwd-slow'])
    assert.deepEqual(fastCmds.map((c) => c.name), ['cmd-cwd-fast'])

    // AbortSignal rejects without breaking pool for subsequent calls.
    const ac = new AbortController()
    const abortedCall = pool.refreshCommands('/cwd-slow', ac.signal)
    ac.abort()
    await assert.rejects(abortedCall)

    // dispose() awaits in-flight refresh cleanly.
    const pendingBeforeDispose = pool.refreshCommands('/cwd-slow').catch((err) => err)
    await pool.dispose()
    const disposedErr = await pendingBeforeDispose
    assert.ok(disposedErr)
  })
})
