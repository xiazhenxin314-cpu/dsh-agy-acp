/** v3 standalone ACP driver: no llm/provider surface, cancel/active/release/dispose, live cwd rules. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { buildSessionHeader, Session, SessionId } from '@deepseek-ai/dsh-session'
import { AcpAgentDriver } from '../../lib/host/driver/acp-agent-driver.js'
import { registerBridgeRuntime } from '../../lib/host/bridge-host.js'
import { isTurnLeftOpen } from '../../lib/host/journal/append.js'
import { resolveLiveCwd } from '../../lib/host/driver/driver-helpers.js'
import { inject } from '../../lib/host/index.js'

const AGY = 'agy-acp'

function makeCtx(extra: Record<string, unknown> = {}): any {
  const target = {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    ...extra,
  }
  // Auto-rejection is part of the contract: an ACP-only driver never reaches ctx.llm.
  return new Proxy(target, {
    get(obj, prop) {
      if (prop === 'llm') throw new Error('the ACP driver must never read ctx.llm')
      return (obj as any)[prop]
    },
  })
}

function makeAgent(options: { cwd?: string; id?: string; withHeader?: boolean } = {}) {
  const id = SessionId(options.id ?? 'driver-sess-1')
  const header = options.withHeader === false ? undefined : buildSessionHeader(id, { cwd: options.cwd ?? '/repo' })
  const session = Session.create(id, undefined, header as never)
  const native = new AbortController()
  const agent: any = {
    id,
    session,
    status: 'idle',
    ctx: {},
    send: async () => {},
    whenIdle: async () => {},
    runMaintenance(task: (signal: AbortSignal) => Promise<unknown>) {
      return task(native.signal)
    },
    cancel() {
      native.abort()
    },
  }
  return { agent, native }
}

function makeStore(state: Record<string, unknown>, saved?: Record<string, unknown>) {
  const records = new Map<string, any>()
  let writes = 0
  if (saved) records.set(String(saved.id ?? ''), saved)
  return {
    records,
    writes: () => writes,
    stateOf: () => state,
    isChanging: () => false,
    saveEngine: async () => {},
    get: (id: string) => records.get(id),
    serialize: async (_id: string, operation: () => Promise<unknown>) => operation(),
    set: async (id: string, rec: unknown) => { writes += 1; records.set(id, rec) },
  }
}
function idleTurn() {
  return { stopReason: 'end_turn' as const }
}

function makePool(
  onPrompt?: (signal: AbortSignal, id: string) => Promise<unknown>,
  options: { identity?: string; loadSession?: boolean } = {},
) {
  const calls = { newSession: 0, prompt: 0, cancel: [] as string[], load: '' }
  const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: unknown) => void }>()
  /** First settlement wins: the peer's cancel answer races a producer result. */
  const settle = (id: string, kind: 'resolve' | 'reject', value: unknown): boolean => {
    const entry = pending.get(id)
    if (entry === undefined) return false
    pending.delete(id)
    if (kind === 'resolve') entry.resolve(value)
    else entry.reject(value)
    return true
  }
  const link = {
    identity: options.identity ?? 'link-test',
    supportsLoadSession: options.loadSession === true,
    loadSession: async (id: string) => {
      calls.load = id
      return {}
    },
    newSession: async () => {
      calls.newSession += 1
      return { sessionId: 'acp-1' }
    },
    prompt: (id: string, _blocks: unknown, signal?: AbortSignal) => {
      calls.prompt += 1
      return new Promise<unknown>((resolve, reject) => {
        pending.set(id, { resolve, reject })
        if (onPrompt) {
          void Promise.resolve(onPrompt(signal as AbortSignal, id)).then(
            (value) => { settle(id, 'resolve', value) },
            (error: unknown) => { settle(id, 'reject', error) },
          )
        } else {
          settle(id, 'resolve', idleTurn())
        }
      })
    },
    cancel: async (id: string) => {
      calls.cancel.push(id)
      // A real AGY answers `session/cancel` by settling the in-flight prompt.
      // The fixture never fakes that settlement through the SDK abort signal.
      settle(id, 'resolve', { stopReason: 'cancelled' })
    },
    registerSession: (_id: string, _callbacks?: unknown) => () => {},
  }
  return { pool: { ensureLink: async () => link }, calls }
}

function makeDriver(options: {
  ctx?: any
  store?: any
  pool?: any
  mcp?: { start?: () => Promise<void>; releaseTenant?: (key: string) => void; registerTenant?: () => any }
  catalog?: any
  config?: any
  brainReader?: any
} = {}) {
  const diff: string[] = []
  const driver = new AcpAgentDriver({
    ctx: options.ctx ?? makeCtx(),
    pool: options.pool ?? makePool().pool,
    sessionStore: options.store ?? makeStore({ family: AGY, turnStarted: true, model: 'gemini-4-hydrogen-high' }),
    mcpBridge: options.mcp ?? { start: async () => {}, releaseTenant: () => {} },
    mcpCatalog: options.catalog ?? { describeForAgent: () => [], getImageGenGuidance: () => null },
    config: options.config ?? {},
    brainReader: options.brainReader ?? { recordToolUpdate: () => {} },
  } as never)
  return { driver, diff }
}

describe('Standalone AcpAgentDriver (v3) architectural and lifecycle invariants', () => {
  it('carries no llm dependency, never constructs ReactLoopAgent, and refuses a DSH-routed session', async () => {
    assert.equal((inject as readonly string[]).includes('llm'), false)
    const compiled = readFileSync(new URL('../../lib/host/driver/acp-agent-driver.js', import.meta.url), 'utf8')
    // Doc comments may name the native loop; no executable reference may import or construct it.
    assert.equal(/import[^\n]*ReactLoopAgent/.test(compiled), false)
    assert.equal(/new ReactLoopAgent/.test(compiled), false)
    assert.equal(compiled.includes('registerAdapter'), false)

    const ctx = makeCtx({})
    const { driver } = makeDriver({ ctx, store: makeStore({ family: 'dsh', turnStarted: true }) })
    try {
      const { agent } = makeAgent({ id: 'dsh-agent' })
      await assert.rejects(
        driver.admitMessage(agent, createUserMessage({ content: [{ type: 'text', text: 'hi' }] }), new AbortController().signal),
        /not available for a standalone ACP turn/,
      )
      assert.equal(driver.isAgySession(agent), false)
      assert.equal(driver.isActive(agent), false)
    } finally {
      await driver.dispose()
    }
  })

  it('derives the live cwd from the recorded header and refuses a header-less session', () => {
    const { agent } = makeAgent({ cwd: '/repo', withHeader: true })
    assert.equal(resolveLiveCwd(makeCtx(), agent), '/repo')

    const bare = makeAgent({ withHeader: false })
    assert.throws(() => resolveLiveCwd(makeCtx(), bare.agent), /no recorded working directory/)

    const live = makeCtx({ workingDirectory: { get: () => '/live/root' } })
    assert.equal(resolveLiveCwd(live, agent), '/live/root')
  })
  it('admits one turn, reports it active, cancels into an aborted turn/end, then releases and disposes', async () => {
    const ctx = makeCtx({ agents: { turnBoundaryOf: () => ({ lastTurn: 0 }) } })
    // The prompt stays open until the wire cancel notification settles it.
    const pending = makePool(() => new Promise(() => {}))
    const store = makeStore({ family: AGY, turnStarted: true, model: 'gemini-4-hydrogen-high' })
    const { driver } = makeDriver({ ctx, pool: pending.pool, store })
    const { agent } = makeAgent({ id: 'driver-sess-cancel' })
    try {
      const receipt = await driver.admitMessage(
        agent,
        createUserMessage({ content: [{ type: 'text', text: 'hi' }] }),
        new AbortController().signal,
      )
      assert.deepEqual(receipt, { accepted: true })
      await waitFor(() => pending.calls.prompt === 1)
      assert.equal(driver.isActive(agent), true)
      assert.equal(agent.status, 'running')

      const types = (agent.session.snapshotEvents?.() ?? []).map((event: any) => event.type)
      assert.equal(types.includes('turn/start'), true)
      assert.equal(types.includes('user/message'), true)

      assert.equal(driver.cancelSession('driver-sess-cancel'), true)
      await waitFor(() => driver.isActive(agent) === false)
      assert.deepEqual(pending.calls.cancel, ['acp-1'])
      const settled = (agent.session.snapshotEvents?.() ?? []).map((event: any) => event.type)
      assert.equal(settled.at(-1), 'turn/end')
      assert.equal(settled.filter((type: string) => type === 'turn/end').length, 1)

      // A finished turn is no longer cancellable, and releasing an idle Agent is a no-op.
      assert.equal(driver.cancelSession('driver-sess-cancel'), false)
      driver.releaseSession(agent)
      assert.equal(agent.status, 'idle')
    } finally {
      await driver.dispose()
    }
  })

  it('dispose aborts a live turn, releases its MCP tenant, and refuses later admissions', async () => {
    const ctx = makeCtx({ agents: { turnBoundaryOf: () => ({ lastTurn: 0 }) } })
    const pending = makePool(() => new Promise(() => {}))
    const released: string[] = []
    const { driver } = makeDriver({
      ctx,
      pool: pending.pool,
      store: makeStore({ family: AGY, turnStarted: true, model: 'gemini-4-hydrogen-high' }),
      catalog: {
        describeForAgent: () => [{ name: 'present', description: 'p', inputSchema: {} }],
        getImageGenGuidance: () => null,
      },
      mcp: {
        start: async () => {},
        registerTenant: () => ({ tenantKey: 'tenant-1', url: 'http://127.0.0.1:1/mcp', headers: [] }),
        releaseTenant: (key: string) => { released.push(key) },
      },
    })
    const disposeBridge = registerBridgeRuntime({
      describeTools: () => [{ name: 'present', description: 'p', inputSchema: {} }],
      callTool: async () => ({ content: [], isError: false }),
      assembleContext: async () => ({ sections: [], exemptRuntimePrefixes: [], exemptCompactionMarkers: [] }),
      getExemptRuntimePrefixes: () => [],
      getExemptCompactionMarkers: () => [],
      getUnwrapToolNames: () => new Set(['present']),
      getCordisDefaultEnabled: () => false,
      isSessionCordisEnabled: () => false,
      setSessionCordisEnabled: () => {},
      clearSession: () => {},
    })
    const { agent } = makeAgent({ id: 'driver-sess-dispose' })
    const receipt = await driver.admitMessage(
      agent,
      createUserMessage({ content: [{ type: 'text', text: 'long turn' }] }),
      new AbortController().signal,
    )
    assert.deepEqual(receipt, { accepted: true })
    await waitFor(() => pending.calls.prompt === 1)

    await driver.dispose()
    assert.equal(driver.isActive(agent), false)
    assert.deepEqual(pending.calls.cancel, ['acp-1'])
    assert.deepEqual(released, ['tenant-1'])
    try {
      await assert.rejects(
        driver.admitMessage(agent, createUserMessage({ content: [{ type: 'text', text: 'again' }] }), new AbortController().signal),
        /not available for a standalone ACP turn/,
      )
    } finally {
      disposeBridge()
    }
  })

  it('zeroes the watermark when a cancelled turn opened a fresh ACP session', async () => {
    const ctx = makeCtx({ agents: { turnBoundaryOf: () => ({ lastTurn: 0 }) } })
    const pool = makePool(async () => ({ stopReason: 'cancelled' }))
    const store = makeStore({ family: AGY, turnStarted: true, model: 'gemini-4-hydrogen-high' })
    const { driver } = makeDriver({ ctx, pool: pool.pool, store })
    const { agent } = makeAgent({ id: 'driver-sess-aborted', cwd: '/repo' })
    try {
      const receipt = await driver.admitMessage(
        agent,
        createUserMessage({ content: [{ type: 'text', text: 'cancelled turn' }] }),
        new AbortController().signal,
      )
      assert.deepEqual(receipt, { accepted: true })
      await waitFor(() => store.writes() === 1)
      // The cancelled turn still records the ACP session it created, but with a zero
      // watermark: none of its context ever reached that brand-new session.
      const saved = store.records.get('driver-sess-aborted')
      assert.equal(saved.syncedMessageCount, 0)
      assert.equal(saved.acpSessionId, 'acp-1')
      assert.equal(saved.linkIdentity, 'link-test')
      assert.equal(saved.cwd, '/repo')
      const ended = agent.session.snapshotEvents().at(-1)
      assert.equal(ended.type, 'turn/end')
      assert.deepEqual(ended.data.reason, { kind: 'aborted', reason: { kind: 'hook', reason: 'acp:peer-cancelled' } })
    } finally {
      await driver.dispose()
    }
  })

  it('keeps the previous watermark when a cancelled turn reused its ACP session', async () => {
    const ctx = makeCtx({ agents: { turnBoundaryOf: () => ({ lastTurn: 0 }) } })
    const pool = makePool(async () => ({ stopReason: 'cancelled' }), { loadSession: true })
    const store = makeStore(
      { family: AGY, turnStarted: true, model: 'gemini-4-hydrogen-high' },
      {
        id: 'driver-sess-reused', acpSessionId: 'acp-old', cwd: '/repo',
        syncedMessageCount: 5, lastSurfaceReplaceGeneration: 0, linkIdentity: 'link-test',
      },
    )
    const { driver } = makeDriver({ ctx, pool: pool.pool, store })
    const { agent } = makeAgent({ id: 'driver-sess-reused', cwd: '/repo' })
    try {
      const receipt = await driver.admitMessage(
        agent,
        createUserMessage({ content: [{ type: 'text', text: 'cancelled turn' }] }),
        new AbortController().signal,
      )
      assert.deepEqual(receipt, { accepted: true })
      await waitFor(() => driver.isActive(agent) === false)
      // A reused session still holds what its last settled turn committed, so the
      // cancelled turn must not roll that count back — and nothing needs rewriting.
      assert.equal(store.writes(), 0, 'the unchanged mapping is not rewritten for a cancel')
      const saved = store.records.get('driver-sess-reused')
      assert.equal(pool.calls.load, 'acp-old')
      assert.equal(saved.acpSessionId, 'acp-old')
      assert.equal(saved.syncedMessageCount, 5)
    } finally {
      await driver.dispose()
    }
  })

  it('still registers the ACP session a failed turn opened', async () => {
    const ctx = makeCtx({ agents: { turnBoundaryOf: () => ({ lastTurn: 0 }) } })
    const pool = makePool(async () => { throw new Error('agent crashed') })
    const store = makeStore({ family: AGY, turnStarted: true, model: 'gemini-4-hydrogen-high' })
    const { driver } = makeDriver({ ctx, pool: pool.pool, store })
    const { agent } = makeAgent({ id: 'driver-sess-failed', cwd: '/repo' })
    try {
      const receipt = await driver.admitMessage(
        agent,
        createUserMessage({ content: [{ type: 'text', text: 'failing turn' }] }),
        new AbortController().signal,
      )
      assert.deepEqual(receipt, { accepted: true })
      await waitFor(() => store.writes() === 1)
      // The failed turn never settled, but its ACP session exists and must be
      // addressable by the next turn instead of leaking.
      const saved = store.records.get('driver-sess-failed')
      assert.equal(saved.acpSessionId, 'acp-1')
      assert.equal(saved.linkIdentity, 'link-test')
      assert.equal(saved.syncedMessageCount, 0)
      await waitFor(() => driver.isActive(agent) === false)
    } finally {
      await driver.dispose()
    }
  })

  it('distinguishes dispose and peer-cancelled aborts from user cancels (F04)', async () => {
    const ctx = makeCtx({ agents: { turnBoundaryOf: () => ({ lastTurn: 0 }) } })
    const store = makeStore({ family: AGY, turnStarted: true, model: 'gemini-4-hydrogen-high' })
    const link = {
      identity: 'link-peer-cancel',
      supportsLoadSession: false,
      newSession: async () => ({ sessionId: 'acp-peer-1' }),
      registerSession: () => () => {},
      prompt: async () => ({ stopReason: 'cancelled' as const }),
      cancel: async () => {},
    }
    const { driver } = makeDriver({ ctx, pool: { ensureLink: async () => link }, store })
    const { agent } = makeAgent({ id: 'driver-sess-peer-cancel', cwd: '/repo' })
    const session: any = agent.session
    await driver.admitMessage(agent, createUserMessage({ content: [{ type: 'text', text: 'peer cancel' }] }), new AbortController().signal)
    await waitFor(() => driver.isActive(agent) === false)
    const ended = session.snapshotEvents().at(-1)!
    assert.equal(ended.type, 'turn/end')
    assert.deepEqual((ended.data as any).reason, { kind: 'aborted', reason: { kind: 'hook', reason: 'acp:peer-cancelled' } })
  })

  it('records disposed cancel cause when driver.dispose() aborts an in-flight turn (F04)', async () => {
    const ctx = makeCtx({ agents: { turnBoundaryOf: () => ({ lastTurn: 0 }) } })
    const store = makeStore({ family: AGY, turnStarted: true, model: 'gemini-4-hydrogen-high' })
    let releasePrompt!: () => void
    let releaseCancelled!: () => void
    const link = {
      identity: 'link-dispose-cancel',
      supportsLoadSession: false,
      newSession: async () => ({ sessionId: 'acp-disp-1' }),
      registerSession: () => () => {},
      prompt: () => new Promise((resolve) => {
        releaseCancelled = () => resolve({ stopReason: 'cancelled' as const })
        releasePrompt = () => resolve({ stopReason: 'end_turn' as const })
      }),
      // The peer's answer to the cancel notification, not a local SDK abort.
      cancel: async () => { releaseCancelled() },
    }
    const { driver } = makeDriver({ ctx, pool: { ensureLink: async () => link }, store })
    const { agent } = makeAgent({ id: 'driver-sess-dispose-cancel', cwd: '/repo' })
    const session: any = agent.session
    await driver.admitMessage(agent, createUserMessage({ content: [{ type: 'text', text: 'dispose cancel' }] }), new AbortController().signal)
    await waitFor(() => typeof releasePrompt === 'function')
    await driver.dispose()
    const ended = session.snapshotEvents().at(-1)!
    assert.equal(ended.type, 'turn/end')
    assert.deepEqual((ended.data as any).reason, { kind: 'aborted', reason: { kind: 'disposed' } })
  })

  it('ends the turn as a persistence failure when an ACP update cannot be recorded', async () => {
    const ctx = makeCtx({ agents: { turnBoundaryOf: () => ({ lastTurn: 0 }) } })
    const store = makeStore({ family: AGY, turnStarted: true, model: 'gemini-4-hydrogen-high' })
    const cancels: string[] = []
    let handler: { onUpdate: (update: unknown) => void } | undefined
    const link = {
      identity: 'link-test',
      supportsLoadSession: false,
      newSession: async () => ({ sessionId: 'acp-1' }),
      registerSession: (_id: string, registered: typeof handler) => { handler = registered; return () => {} },
      prompt: async () => {
        // A completed tool call closes a batch, which commits the assistant message.
        handler?.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read', kind: 'read', status: 'pending', rawInput: { file_path: '/repo/a.ts' } })
        handler?.onUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })
        return { stopReason: 'cancelled' as const }
      },
      cancel: async (id: string) => { cancels.push(id) },
    }
    const { driver } = makeDriver({ ctx, pool: { ensureLink: async () => link }, store })
    const { agent } = makeAgent({ id: 'driver-sess-append', cwd: '/repo' })
    const session: any = agent.session
    // The durable log rejects the assistant message, as a full disk would.
    agent.session = new Proxy(session, {
      get(target, property, receiver) {
        if (property === 'append') {
          return (type: string, data: unknown, options?: unknown) => {
            if (type === 'assistant/message') throw new Error('disk full')
            return target.append(type, data, options)
          }
        }
        const value = Reflect.get(target, property, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    try {
      const receipt = await driver.admitMessage(
        agent,
        createUserMessage({ content: [{ type: 'text', text: 'unwritable turn' }] }),
        new AbortController().signal,
      )
      assert.deepEqual(receipt, { accepted: true })
      await waitFor(() => store.writes() === 1)
      await waitFor(() => driver.isActive(agent) === false)
      // The agent was stopped at once and the turn closed as a persistence error, not a user abort.
      assert.deepEqual(cancels, ['acp-1'])
      const ended = session.snapshotEvents().at(-1)!
      assert.equal(ended.type, 'turn/end')
      assert.equal((ended.data as any).reason.kind, 'error')
      assert.equal((ended.data as any).reason.error.code, 'ACP_APPEND_FAILED')
      assert.match(String((ended.data as any).reason.error.message), /could not be persisted/)
      // Nothing of the unwritable batch reached the log: no assistant message advertises it.
      assert.equal(session.snapshotEvents().some((event: any) => event.type === 'assistant/message'), false)
      // The failed batch never committed, so the turn could still be closed validly:
      // step/end precedes the error turn/end and the session is not left open.
      const types = session.snapshotEvents().map((event: any) => event.type)
      assert.ok(types.indexOf('step/end') < types.indexOf('turn/end'))
      assert.equal(isTurnLeftOpen(agent.session), false)
    } finally {
      await driver.dispose()
    }
  })

  it('surfaces the update failure, not the prompt rejection, when the link rejects after a failed update', async () => {
    const ctx = makeCtx({ agents: { turnBoundaryOf: () => ({ lastTurn: 0 }) } })
    const store = makeStore({ family: AGY, turnStarted: true, model: 'gemini-4-hydrogen-high' })
    const cancels: string[] = []
    let handler: { onUpdate: (update: unknown) => void } | undefined
    const link = {
      identity: 'link-test',
      supportsLoadSession: false,
      newSession: async () => ({ sessionId: 'acp-1' }),
      registerSession: (_id: string, registered: typeof handler) => { handler = registered; return () => {} },
      prompt: async () => {
        // The tool result commits, then the brain-reader projection throws: an update
        // failure whose event itself persisted fine.
        handler?.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 't-sub', name: 'invoke_subagent', title: 'Spawn', kind: 'other', status: 'pending', rawInput: {} })
        handler?.onUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't-sub', status: 'in_progress' })
        handler?.onUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't-sub', status: 'completed', rawOutput: 'done' })
        throw new Error('link went away')
      },
      cancel: async (id: string) => { cancels.push(id) },
    }
    const { driver } = makeDriver({
      ctx,
      pool: { ensureLink: async () => link },
      store,
      brainReader: { recordToolUpdate: () => { throw new Error('brain reader boom') } },
    })
    const { agent } = makeAgent({ id: 'driver-sess-update-reject', cwd: '/repo' })
    try {
      const receipt = await driver.admitMessage(
        agent,
        createUserMessage({ content: [{ type: 'text', text: 'rejecting turn' }] }),
        new AbortController().signal,
      )
      assert.deepEqual(receipt, { accepted: true })
      await waitFor(() => driver.isActive(agent) === false)
      assert.deepEqual(cancels, ['acp-1'])
      const ended = agent.session.snapshotEvents().at(-1)!
      assert.equal(ended.type, 'turn/end')
      const reason = (ended.data as any).reason
      // The catch reports the update failure; the prompt rejection never replaces it.
      assert.equal(reason.kind, 'error')
      assert.match(String(reason.error.message), /brain reader boom/)
      assert.equal(String(reason.error.message).includes('link went away'), false)
    } finally {
      await driver.dispose()
    }
  })
})

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition not met before timeout')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
