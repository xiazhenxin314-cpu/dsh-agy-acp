/**
 * Defensive seam tests for the ACP session mapping, its reuse conditions, the
* post-settlement sync watermark, and the standalone system-prompt assembly.
*
 * Imported from `lib/` like the rest of this suite, so it must run against a
 * build of this source. Every fixture is synthetic (fake link, fake catalog,
 * synthetic session) — no host, ACP process, profile, or credential is touched,
 * and nothing here reproduces an exploit.
*/
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { AcpSessionStore } from '../../lib/host/acp/session-store.js'
import {
  buildDriverPromptBlocks,
  commitSyncWatermark,
  openOrReuseAcpSession,
  resolveLiveCwd,
  syncAcpSessionOptions,
  unsettledWatermark,
} from '../../lib/host/driver/driver-helpers.js'
import { assembleAcpSystemPrompt, filterAntigravityRuntimeContexts } from '../../lib/host/adapter/trajectory-prompt.js'
import { sanitizeRuntimeContextText } from '../../lib/host/adapter/compaction-guard.js'
import { buildForwardedSystemPromptParts, formatForwardedSystemPromptAppend } from '../../lib/host/adapter/prompt-parts.js'
import { registerSubmoduleActivation } from '../../lib/host/submodules/registry.js'

/** One durable mapping record with optional overrides. */
function record(over = {}) {
  return { acpSessionId: 'acp-1', cwd: '/work', syncedMessageCount: 4, lastSurfaceReplaceGeneration: 0, linkIdentity: 'link-a', ...over }
}

/** A link double that records the session lifecycle calls it receives. */
function fakeLink(options = {}) {
  const calls = { load: [], create: [], close: [] }
  return {
    identity: options.identity ?? 'link-a',
    supportsLoadSession: options.supportsLoadSession ?? true,
    supportsCloseSession: options.supportsCloseSession ?? false,
    calls,
    async loadSession(acpSessionId, cwd) {
      calls.load.push({ acpSessionId, cwd })
      if (options.loadError) throw options.loadError
      return {}
    },
    async newSession(cwd) {
      calls.create.push(cwd)
      return { sessionId: 'acp-new' }
    },
    async closeSession(acpSessionId) {
      calls.close.push(acpSessionId)
      return true
    },
  }
}

/** Open options that reuse every field unless a case overrides it. */
function openOptions(over) {
  const released = []
  const committed = []
  return {
    released,
    committed,
    link: over.link,
    sessionId: 'dsh-1',
    cwd: over.cwd ?? '/work',
    currentReplaceGen: over.currentReplaceGen ?? 0,
    saved: over.saved,
    systemPromptAppend: undefined,
    prepareMcp: async () => ({ mcpServers: [], tenantKey: 'tenant-1' }),
    commitTenant: (tenantKey) => { committed.push(tenantKey) },
    mcpBridge: { releaseTenant: (tenantKey) => { released.push(tenantKey) } },
    signal: new AbortController().signal,
  }
}

describe('openOrReuseAcpSession', () => {
  it('reuses a saved session only on the same link identity with session/load', async () => {
    const link = fakeLink()
    const opts = openOptions({ link, saved: record() })
    const opened = await openOrReuseAcpSession(opts)
    assert.deepEqual(opened, { acpSessionId: 'acp-1', isFreshAcpSession: false })
    assert.deepEqual(link.calls.load, [{ acpSessionId: 'acp-1', cwd: '/work' }])
    assert.deepEqual(link.calls.create, [])
    assert.deepEqual(opts.committed, ['tenant-1'])
  })

  it('opens a fresh session when the saved session belongs to another process', async () => {
    const link = fakeLink({ identity: 'link-b' })
    const opts = openOptions({ link, saved: record({ linkIdentity: 'link-a' }) })
    const opened = await openOrReuseAcpSession(opts)
    assert.deepEqual(opened, { acpSessionId: 'acp-new', isFreshAcpSession: true })
    assert.deepEqual(link.calls.load, [])
    assert.deepEqual(link.calls.create, ['/work'])
  })

  it('loads persisted native ACP across a native reconnect, but does not cross bridge ownership', async () => {
    const oldId = '15df42e7-3ac7-4ac3-a57d-dd5d86c0e8a4'
    const newId = '79c69265-973a-4b12-952c-ff20a8d99a2d'
    const cases = [
      { old: oldId, next: newId, native: true, reused: true },
      { old: oldId, next: newId, native: false, reused: false },
      { old: `dsh-bridge:${oldId}`, next: newId, native: true, reused: false },
      { old: `dsh-bridge:${oldId}`, next: `dsh-bridge:${newId}`, native: false, reused: false },
    ]
    for (const item of cases) {
      const link = fakeLink({ identity: item.next })
      const opts = { ...openOptions({ link, saved: record({ linkIdentity: item.old }) }), allowNativeDiskLoad: item.native }
      const opened = await openOrReuseAcpSession(opts)
      assert.deepEqual(opened, item.reused
        ? { acpSessionId: 'acp-1', isFreshAcpSession: false }
        : { acpSessionId: 'acp-new', isFreshAcpSession: true })
      assert.deepEqual(link.calls.load, item.reused ? [{ acpSessionId: 'acp-1', cwd: '/work' }] : [])
    }
  })

  it('opens a fresh session when the mapping predates link identities', async () => {
    const { linkIdentity: _retired, ...preV3 } = record()
    const link = fakeLink()
    const opts = openOptions({ link, saved: preV3 })
    const opened = await openOrReuseAcpSession(opts)
    assert.equal(opened.isFreshAcpSession, true)
    assert.deepEqual(link.calls.load, [])
  })

  it('never reuses a saved session for a new link instance of the same process', async () => {
    // Both links are the first of their own process: the retired process-local
    // counter gave them the same number, which is why identity replaced it.
    const previousProcess = fakeLink({ identity: 'link-1' })
    const newProcess = fakeLink({ identity: 'link-2' })
    const opened = await openOrReuseAcpSession(
      openOptions({ link: newProcess, saved: record({ linkIdentity: previousProcess.identity }) }),
    )
    assert.deepEqual(opened, { acpSessionId: 'acp-new', isFreshAcpSession: true })
    assert.deepEqual(newProcess.calls.load, [])
    assert.deepEqual(newProcess.calls.create, ['/work'])
  })

  it('opens a fresh session when the agent does not advertise session/load', async () => {
    const link = fakeLink({ supportsLoadSession: false })
    const opts = openOptions({ link, saved: record() })
    const opened = await openOrReuseAcpSession(opts)
    assert.deepEqual(opened, { acpSessionId: 'acp-new', isFreshAcpSession: true })
    assert.deepEqual(link.calls.load, [])
  })

  it('opens a fresh session when the working directory moved', async () => {
    const link = fakeLink()
    const opts = openOptions({ link, saved: record({ cwd: '/old' }), cwd: '/work' })
    const opened = await openOrReuseAcpSession(opts)
    assert.equal(opened.isFreshAcpSession, true)
    assert.deepEqual(link.calls.load, [])
  })

  it('opens a fresh session after a surface replacement', async () => {
    const link = fakeLink()
    const opts = openOptions({ link, saved: record({ lastSurfaceReplaceGeneration: 2 }), currentReplaceGen: 3 })
    const opened = await openOrReuseAcpSession(opts)
    assert.equal(opened.isFreshAcpSession, true)
  })

  it('falls back to a fresh session and frees the tenant when session/load fails', async () => {
    const link = fakeLink({ loadError: new Error('unknown session') })
    const opts = openOptions({ link, saved: record() })
    const opened = await openOrReuseAcpSession(opts)
    assert.deepEqual(opened, { acpSessionId: 'acp-new', isFreshAcpSession: true })
    assert.deepEqual(opts.released, ['tenant-1'])
    assert.deepEqual(link.calls.create, ['/work'])
  })

  it('releases the superseded session of this link after a rebuild', async () => {
    const link = fakeLink({ supportsCloseSession: true })
    const opts = openOptions({ link, saved: record({ lastSurfaceReplaceGeneration: 1 }), currentReplaceGen: 2 })
    const opened = await openOrReuseAcpSession(opts)
    assert.equal(opened.isFreshAcpSession, true)
    assert.deepEqual(link.calls.close, ['acp-1'])
  })

  it('hot-reuses a live session on the same link without session/load or MCP tenant churn', async () => {
    const link = fakeLink()
    let prepareCalls = 0
    const opts = {
      ...openOptions({ link, saved: record() }),
      liveSession: { acpSessionId: 'acp-1', linkIdentity: 'link-a', cwd: '/work', replaceGen: 0 },
      prepareMcp: async () => { prepareCalls += 1; return { mcpServers: [], tenantKey: 'tenant-2' } },
    }
    const opened = await openOrReuseAcpSession(opts)
    assert.deepEqual(opened, { acpSessionId: 'acp-1', isFreshAcpSession: false, reusedLive: true })
    assert.equal(prepareCalls, 0)
    assert.deepEqual(link.calls.load, [])
    assert.deepEqual(link.calls.create, [])
    assert.deepEqual(opts.committed, [])
  })

  it('skips unchanged setConfigOption calls on live reuse and applies only changed options', async () => {
    const calls = []
    const link = {
      closed: false,
      catalog: { modelOptionId: 'model', thoughtOptionId: 'thought_level', modeOptionId: null, models: [] },
      async setConfigOption(_sid, configId, value) { calls.push({ configId, value }) },
    }
    await syncAcpSessionOptions(
      {}, link, 'acp-1', 'dsh-1', {}, {},
      { modelId: 'gemini-4-hydrogen', reasoningEffort: 'high' },
      undefined,
      { modelId: 'gemini-4-hydrogen', reasoningEffort: 'high' },
    )
    assert.deepEqual(calls, [])
    const applied2 = await syncAcpSessionOptions(
      {}, link, 'acp-1', 'dsh-1', {}, {},
      { modelId: 'gemini-4-hydrogen', reasoningEffort: 'xhigh' },
      undefined,
      { modelId: 'gemini-4-hydrogen', reasoningEffort: 'high' },
    )
    assert.deepEqual(calls, [{ configId: 'thought_level', value: 'xhigh' }])
    assert.deepEqual(applied2, { modelId: 'gemini-4-hydrogen', reasoningEffort: 'xhigh' })
  })

  it('does not cache a failed setConfigOption so the next turn retries it', async () => {
    let attempts = 0
    const link = {
      closed: false,
      catalog: { modelOptionId: 'model', thoughtOptionId: 'thought_level', modeOptionId: null, models: [] },
      async setConfigOption(_sid, configId) {
        if (configId === 'thought_level') {
          attempts += 1
          if (attempts === 1) throw new Error('temporary reject')
        }
      },
    }
    const first = await syncAcpSessionOptions(
      {}, link, 'acp-1', 'dsh-1', {}, {},
      { modelId: 'gemini-4-hydrogen', reasoningEffort: 'xhigh' },
    )
    assert.deepEqual(first, { modelId: 'gemini-4-hydrogen' })
    const second = await syncAcpSessionOptions(
      {}, link, 'acp-1', 'dsh-1', {}, {},
      { modelId: 'gemini-4-hydrogen', reasoningEffort: 'xhigh' },
      undefined,
      first,
    )
    assert.equal(attempts, 2)
    assert.deepEqual(second, { modelId: 'gemini-4-hydrogen', reasoningEffort: 'xhigh' })
  })

  it('re-asserts the same reasoning effort under the newly selected model, and stays quiet otherwise', async () => {
    const calls = []
    const link = {
      closed: false,
      catalog: { modelOptionId: 'model', thoughtOptionId: 'thought_level', modeOptionId: null, models: [] },
      async setConfigOption(_sid, configId, value) { calls.push({ configId, value }) },
    }
    const sync = (target, applied) => syncAcpSessionOptions(
      {}, link, 'acp-1', 'dsh-1', {}, {}, target, undefined, applied,
    )

    // A fresh session confirms both options once.
    const first = await sync({ modelId: 'gemini-4-neon', reasoningEffort: 'high' })
    assert.deepEqual(calls, [
      { configId: 'model', value: 'gemini-4-neon' },
      { configId: 'thought_level', value: 'high' },
    ])

    // A truly unchanged adjacent turn writes nothing.
    calls.length = 0
    const second = await sync({ modelId: 'gemini-4-neon', reasoningEffort: 'high' }, first)
    assert.deepEqual(calls, [])
    assert.deepEqual(second, first)

    // A -> B keeps the requested 'high', but the confirmation belonged to A: re-assert it under B.
    calls.length = 0
    const third = await sync({ modelId: 'gemini-4-hydrogen', reasoningEffort: 'high' }, second)
    assert.deepEqual(calls, [
      { configId: 'model', value: 'gemini-4-hydrogen' },
      { configId: 'thought_level', value: 'high' },
    ])
    assert.deepEqual(third, { modelId: 'gemini-4-hydrogen', reasoningEffort: 'high' })

    // B is confirmed now, so the next unchanged turn is quiet again.
    calls.length = 0
    assert.deepEqual(await sync({ modelId: 'gemini-4-hydrogen', reasoningEffort: 'high' }, third), third)
    assert.deepEqual(calls, [])
  })

  it('keeps the confirmed effort when the model push itself fails', async () => {
    const calls = []
    const link = {
      closed: false,
      catalog: { modelOptionId: 'model', thoughtOptionId: 'thought_level', modeOptionId: null, models: [] },
      async setConfigOption(_sid, configId, value) {
        if (configId === 'model') throw new Error('rejected model')
        calls.push({ configId, value })
      },
    }
    const applied = await syncAcpSessionOptions(
      { logger: { warn() {} } }, link, 'acp-1', 'dsh-1', {}, {},
      { modelId: 'gemini-4-hydrogen', reasoningEffort: 'high' },
      undefined,
      { modelId: 'gemini-4-neon', reasoningEffort: 'high' },
    )
    // The agent still runs the previously selected model, whose effort is already confirmed.
    assert.deepEqual(calls, [])
    assert.deepEqual(applied, { reasoningEffort: 'high' })
  })
})

describe('resolveLiveCwd', () => {
  const agent = { id: 'a1', session: { header: { cwd: '/recorded' } } }

  it('prefers the live working directory over the header', () => {
    const ctx = { get: (name) => name === 'workingDirectory' ? { get: () => '/live' } : undefined }
    assert.equal(resolveLiveCwd(ctx, agent), '/live')
  })

  it('falls back to the header cwd when no service is mounted', () => {
    assert.equal(resolveLiveCwd({ get: () => undefined }, agent), '/recorded')
  })

  it('falls back to the header cwd when the projection read fails', () => {
    const ctx = { get: (name) => name === 'workingDirectory' ? { get: () => { throw new Error('unavailable') } } : undefined }
    assert.equal(resolveLiveCwd(ctx, agent), '/recorded')
  })

  it('refuses a session with no recorded directory instead of guessing', () => {
    assert.throws(() => resolveLiveCwd({ get: () => undefined }, { id: 'a1', session: { header: {} } }), /no recorded working directory/)
  })
})

describe('commitSyncWatermark', () => {
  const commit = { acpSessionId: 'acp-1', cwd: '/work', lastSurfaceReplaceGeneration: 0 }
  /** Store double: the commit takes the session lane, so every case needs both surfaces. */
  const lane = (operation) => operation()
  const store = (set = async () => {}) => ({ serialize: async (_id, operation) => lane(operation), set })

  it('keeps the model and link facts of the previous record when the turn omitted them', async () => {
    const written = []
    const lanes = []
    const target = {
      serialize: async (id, operation) => { lanes.push(id); return operation() },
      set: async (id, value) => { written.push({ id, value }) },
    }
    const previous = record({ currentModel: 'gemini', currentEffort: 'high', linkIdentity: 'link-3' })
    const saved = await commitSyncWatermark(target, 'dsh-1', previous, 7, commit)
    assert.deepEqual(saved, {
      acpSessionId: 'acp-1', cwd: '/work', syncedMessageCount: 7, lastSurfaceReplaceGeneration: 0,
      currentModel: 'gemini', currentEffort: 'high', linkIdentity: 'link-3',
    })
    assert.deepEqual(written, [{ id: 'dsh-1', value: saved }])
    assert.deepEqual(lanes, ['dsh-1'])
  })

  it('lets this turn override the model and link identity', async () => {
    const previous = record({ currentModel: 'gemini', linkIdentity: 'link-1' })
    const saved = await commitSyncWatermark(store(), 'dsh-1', previous, 9, { ...commit, modelId: 'claude', linkIdentity: 'link-2' })
    assert.equal(saved.syncedMessageCount, 9)
    assert.equal(saved.currentModel, 'claude')
    assert.equal(saved.linkIdentity, 'link-2')
  })

  it('commits the first watermark of a session with no previous record', async () => {
    const saved = await commitSyncWatermark(store(), 'dsh-1', undefined, 0, commit)
    assert.equal(saved.syncedMessageCount, 0)
    assert.equal('currentModel' in saved, false)
  })

  it('rejects a watermark that is not a non-negative integer', async () => {
    const refusing = store(async () => { throw new Error('must not write') })
    await assert.rejects(commitSyncWatermark(refusing, 'dsh-1', undefined, -1, commit), RangeError)
    await assert.rejects(commitSyncWatermark(refusing, 'dsh-1', undefined, 1.5, commit), RangeError)
  })
})

describe('unsettledWatermark', () => {
  it('zeroes a fresh session and keeps the previous count of a reused one', () => {
    assert.equal(unsettledWatermark(record({ syncedMessageCount: 5 }), true), 0)
    assert.equal(unsettledWatermark(record({ syncedMessageCount: 5 }), false), 5)
    assert.equal(unsettledWatermark(undefined, false), 0)
  })
})

describe('prompt building', () => {
  it('only reports the next watermark and never persists it', () => {
    const messages = [
      { role: 'user', content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } },
      { role: 'assistant', content: [{ type: 'text', text: 'one' }] },
      { role: 'user', content: [{ type: 'text', text: 'second' }], source: { kind: 'user' } },
    ]
    const agent = { id: 'a1', session: { deriveMessages: () => messages, header: { cwd: '/work' } } }
    const built = buildDriverPromptBlocks(agent, { userMessageContent: [], latestAcpBlocks: [] }, false, 1, true)
    assert.equal(built.nextSyncedCount, 3)
    assert.deepEqual(built.blocks, [{ type: 'text', text: 'second' }])
  })

  it('CE-6 fallback: an agent without deriveMessages forwards explicit context and fabricates no turn', () => {
    const agent = { id: 'a1', session: { header: { cwd: '/work' } } }
    const contextMessages = [{ role: 'user', content: [{ type: 'text', text: 'ctx' }] }]
    const built = buildDriverPromptBlocks(agent, { userMessageContent: [], latestAcpBlocks: [], contextMessages }, false, 4, true)
    assert.deepEqual(built.blocks, [{ type: 'text', text: 'ctx' }])
    assert.equal(built.nextSyncedCount, 6)
  })

  it('CE-6 fresh session: context-sync prefix, then the live ACP blocks, then explicit context', () => {
    const messages = [
      { role: 'user', content: [{ type: 'text', text: 'u0' }], source: { kind: 'user' } },
      { role: 'assistant', content: [{ type: 'text', text: 'a1' }] },
      { role: 'user', content: [{ type: 'text', text: 'u2' }], source: { kind: 'user' } },
    ]
    const agent = { id: 'a1', session: { deriveMessages: () => messages, header: { cwd: '/work' } } }
    const contextMessages = [{ role: 'user', content: [{ type: 'text', text: 'ctx' }] }]
    const built = buildDriverPromptBlocks(
      agent,
      { userMessageContent: [], latestAcpBlocks: [{ type: 'text', text: 'now' }], contextMessages },
      true, 2, true,
    )
    assert.equal(built.blocks.length, 3)
    const texts = built.blocks.map((block) => block.text)
    assert.match(String(texts[0]), /^<session_context_sync>\nUser: u0\n<\/session_context_sync>$/)
    assert.equal(texts[1], 'now')
    assert.equal(texts[2], 'ctx')
  })
})

/** Key-value table double with the surface `AcpSessionStore` uses. */
function tableDouble(options = {}) {
  const rows = new Map()
  return {
    rows,
    async put(key, value) {
      if (options.putError) throw options.putError
      rows.set(key, value)
    },
    get: (key) => rows.get(key),
    async delete(key) { rows.delete(key) },
    entries: () => rows.entries(),
  }
}

/** `storageDomain` double that hands the same table to every domain. */
function storageDouble(table, options = {}) {
  let opens = 0
  const closed = []
  return {
    opens: () => opens,
    closed,
    async open() {
      opens += 1
      if (options.failFirst && opens === 1) throw new Error('durable storage unavailable')
      return { table: () => table, close: async () => { closed.push(true) } }
    },
  }
}

/** Store over the given storage double. */
function storeOver(storage) {
  const ctx = { get: (name) => name === 'storageDomain' ? storage : undefined }
  return new AcpSessionStore(ctx)
}

describe('AcpSessionStore durability', () => {
  it('writes the durable table before it caches the mapping', async () => {
    const table = tableDouble()
    const store = storeOver(storageDouble(table))
    await store.init()
    await store.set('dsh-1', record({ linkIdentity: 'link-4' }))
    assert.deepEqual(table.rows.get('dsh-1'), record({ linkIdentity: 'link-4' }))
    assert.deepEqual(store.get('dsh-1'), record({ linkIdentity: 'link-4' }))
  })

  it('reads a pre-v3 row without a link identity instead of dropping it', async () => {
    // A row the previous plugin version wrote: the retired numeric counter, no identity.
    const { linkIdentity: _retired, ...preV3 } = record()
    const tables = { agy_acp: { sessions: { 'dsh-1': { ...preV3, linkGeneration: 3 } } } }
    const unit = (name: string) => {
      const rows = tables[name as keyof typeof tables] ?? {} as Record<string, Record<string, unknown>>
      return {
        loadAll: async () => ({ tables: structuredClone(rows), global: null }),
        putRecord: async (table: string, key: string, value: unknown) => {
          (rows[table] ??= {})[key] = structuredClone(value)
        },
        close: async () => {},
      }
    }
    const storageDomain = new DomainFacility({
      storage: { backend: { get: () => ({ kv: { open: async (spec: { name: string }) => unit(spec.name) } }) } },
      emit() {},
    } as never, { backend: 'memory-fixture' })
    const store = new AcpSessionStore({ storageDomain } as never)
    await store.init()
    const read = store.get('dsh-1')
    assert.equal(read?.acpSessionId, 'acp-1')
    assert.equal(read?.linkIdentity, undefined)
    assert.equal('linkGeneration' in (read ?? {}), false)
  })

  it('propagates a rejected durable write instead of caching memory-only', async () => {
    const table = tableDouble({ putError: new Error('disk full') })
    const store = storeOver(storageDouble(table))
    await store.init()
    await assert.rejects(store.set('dsh-1', record()), /disk full/)
    assert.equal(table.rows.size, 0)
    assert.equal(store.get('dsh-1'), undefined)
  })

  it('runs a nested operation inline instead of deadlocking on its own lane', async () => {
    const store = storeOver(storageDouble(tableDouble()))
    await store.init()
    const order: string[] = []
    await store.serialize('dsh-1', async () => {
      order.push('outer')
      // An engine transition holds the lane and still updates its mapping row;
      // queueing that write behind the lock it already owns would never settle.
      await store.serialize('dsh-1', async () => { order.push('inner') })
    })
    assert.deepEqual(order, ['outer', 'inner'])
  })

  it('stays not ready after a failed open and retries on the next init', async () => {
    const table = tableDouble()
    const storage = storageDouble(table, { failFirst: true })
    const store = storeOver(storage)
    await assert.rejects(store.init(), /durable storage unavailable/)
    assert.equal(store.engineReady, false)
    await store.init()
    assert.equal(store.engineReady, true)
    assert.equal(storage.opens(), 3)
  })
})

describe('forwarded runtime contexts', () => {
  it('drops DSH-native policy contexts by their real upstream names', () => {
    const contexts = [
      { name: 'sandbox:policy', text: 'policy' },
      { name: 'approval:policy', text: 'approval' },
      { name: 'app:web-surface', text: 'gui' },
      { name: 'working-directory:current', text: '/work' },
      { name: 'subagent:identity', text: 'identity' },
    ]
    assert.deepEqual(
      filterAntigravityRuntimeContexts(contexts, true).map((entry) => entry.name),
      ['working-directory:current', 'subagent:identity'],
    )
  })

  it('strips the rendered policy paragraphs and keeps a co-located reminder', () => {
    const snapshot = [
      'Current runtime context. This snapshot supersedes earlier runtime-context snapshots.',
      '',
      'Current DSH file policy: danger-full-access. The DSH file sandbox does not restrict file modifications by available operations.',
      '',
      'Approval prompts are disabled in this session: actions that require approval are rejected automatically.',
      '',
     'User post-prompt reminder: stay concise.',
   ].join('\n')
    // The snapshot header is truthful and kept; the two policy paragraphs are not.
    assert.equal(
      sanitizeRuntimeContextText(snapshot),
      'Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\nUser post-prompt reminder: stay concise.',
    )
  })

  it('drops a runtime-context block that carried only policy paragraphs', () => {
    const policy = 'Current DSH file policy: read-only. Any available operation enforced by the DSH file sandbox cannot modify files in the standing mode.'
    assert.equal(sanitizeRuntimeContextText('Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\n' + policy), null)
 })

  it('no longer treats the retired camel-case name as a policy paragraph', () => {
    assert.equal(sanitizeRuntimeContextText('sandboxPolicy: read-only'), 'sandboxPolicy: read-only')
  })
})

describe('assembleAcpSystemPrompt', () => {
  it('runs the real DSH prompt service for this agent and reports only what is forwarded', async () => {
    const ctx = new Context()
    ctx.plugin(SessionProjections)
    ctx.plugin(SystemPrompt)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const activation = registerSubmoduleActivation('memory')
    const observed = []
    const disposeListener = ctx.on('system-prompt/assemble', async (assembly, context, next) => {
      observed.push(context?.agent?.id)
      return next()
    })
    ctx.systemPrompt.section({ name: 'deployment:soul', order: 0, text: 'SOUL BODY' })
    ctx.systemPrompt.section({ name: 'deployment:memory', order: 10, text: 'MEMORY BODY' })
    ctx.systemPrompt.context({ name: 'sandbox:policy', order: 20, text: () => 'Current DSH file policy: read-only.', required: true })
    ctx.systemPrompt.context({ name: 'working-directory:current', order: 30, text: () => 'Current working directory: /work', required: true })

    const session = { id: 'agent-7', header: { cwd: '/work' }, inheritedEventCount: 0, snapshotEvents: () => [] }
    const catalog = { describeForAgent: () => [], getImageGenGuidance: () => null }
    const assembled = await assembleAcpSystemPrompt(
      ctx,
      { id: 'agent-7', session },
      undefined,
      catalog,
      { soulMemoryEnabled: { get: () => true } },
    )

    assert.deepEqual(assembled.sectionNames, ['dsh:soul', 'dsh:memory'])
    assert.match(assembled.append, /<dsh_soul>\nSOUL BODY\n<\/dsh_soul>/)
    assert.match(assembled.append, /<dsh_memory>\nMEMORY BODY\n<\/dsh_memory>/)
    assert.equal(
      assembled.append,
      formatForwardedSystemPromptAppend(buildForwardedSystemPromptParts({ soul: 'SOUL BODY', memory: 'MEMORY BODY' })),
    )
    assert.deepEqual(assembled.forwardedContexts, ['working-directory:current'])
    assert.deepEqual(observed, ['agent-7'])
    disposeListener()
    activation()
  })
})
