/**
 * Command authority: engine family comes from the durable store, mode changes are
 * applied only through the session's own link with an ACK, and user messages are
 * admitted by the host instead of agent.followup/agent.steer.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { AcpSessionStore } from '../../lib/host/acp/session-store.js'
import { getSessionTurboAutoApprove } from '../../lib/host/approval/permission-bridge.js'
import {
  clearSessionCommandState,
  getSessionDesiredAcpMode,
  installAcpCommandBridge,
  mapAgyCommandsToSkillEntries,
} from '../../lib/host/commands/acp-command-bridge.js'
import { installAgySkillCatalogIsolation, isAgySessionId } from '../../lib/host/commands/skill-catalog.js'

const SESSION_ID = 'authority-sess'
const ACP_SESSION_ID = 'acp-authority-1'

async function createDurableStore(): Promise<AcpSessionStore> {
  const media = new Map<string, Record<string, Record<string, unknown>>>()
  const unit = (name: string) => {
    const tables = media.get(name) ?? Object.create(null) as Record<string, Record<string, unknown>>
    media.set(name, tables)
    return {
      loadAll: async () => ({ tables: structuredClone(tables), global: null }),
      putRecord: async (table: string, key: string, value: unknown) => {
        (tables[table] ??= Object.create(null))[key] = structuredClone(value)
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

interface FixtureOptions {
  readonly family?: 'agy-acp' | 'dsh'
  readonly failMode?: string
  readonly admitFails?: boolean
  readonly noLink?: boolean
  /** Identity of the process-global link; the durable record always names 'link-test'. */
  readonly linkIdentity?: string
}

interface Fixture {
  readonly store: AcpSessionStore
  readonly session: Session
  readonly agent: any
  readonly commands: Map<string, any>
  readonly admitted: any[]
  readonly modeCalls: string[]
  readonly emit: (event: string, ...args: any[]) => void
  readonly dispose: () => void
}

async function createFixture(options: FixtureOptions = {}): Promise<Fixture> {
  const store = await createDurableStore()
  const session = Session.create(SessionId(SESSION_ID))
  if ((options.family ?? 'agy-acp') === 'agy-acp') {
    await store.saveEngine(session, { family: 'agy-acp', turnStarted: false })
  }
  await store.set(SESSION_ID, {
    acpSessionId: ACP_SESSION_ID,
    cwd: '/tmp/proj',
    syncedMessageCount: 0,
    lastSurfaceReplaceGeneration: 0,
    linkIdentity: 'link-test',
  })

  const commands = new Map<string, any>()
  const admitted: any[] = []
  const modeCalls: string[] = []
  const modes = new Map<string, string>()
  const listeners = new Map<string, Array<(...args: any[]) => any>>()

  const agent: any = {
    id: SESSION_ID,
    session,
    // Deliberately stale: the durable engine row is the only authority.
    model: { current: () => ({ provider: 'dsh', model: 'stale-selection' }) },
    followup() {
      throw new Error('agent.followup must not drive an AGY turn')
    },
    steer() {
      throw new Error('agent.steer must not drive an AGY turn')
    },
    ctx: {
      commands: {
        register(def: any) {
          commands.set(def.name, def)
          return () => {
            if (commands.get(def.name) === def) commands.delete(def.name)
          }
        },
      },
      effect(fn: () => (() => void) | void) {
        return fn()
      },
      inject(_deps: string[], fn: (scoped: any) => void) {
        const scopedEffect = fn(agent.ctx)
        return {
          dispose() {
            if (typeof scopedEffect === 'function') scopedEffect()
            commands.clear()
          },
        }
      },
    },
  }

  const link: any = {
    identity: options.linkIdentity ?? 'link-test',
    async setSessionMode(acpSessionId: string, mode: string) {
      modeCalls.push(mode)
      if (options.failMode === mode) throw new Error('agent refused the mode')
      modes.set(acpSessionId, mode)
    },
    getSessionMode: (acpSessionId: string) => modes.get(acpSessionId) ?? 'default',
    getSessionCommands: () => [{ name: 'agy-native-skill', description: 'AGY native skill' }],
  }
  const pool: any = {
    currentLink: () => (options.noLink ? undefined : link),
    probeBinary: async () => ({ installed: true }),
    discoverModels: async () => [],
  }

  const ctx: any = {
    logger: { debug() {}, info() {}, warn() {} },
    agents: { list: () => [agent], get: (id: string) => (id === SESSION_ID ? agent : undefined) },
    effect(fn: () => (() => void) | void) {
      const disposable = fn()
      return () => disposable?.()
    },
    inject(_deps: string[], fn: (scoped: any) => void) {
      fn(ctx)
      return { dispose() {} }
    },
    on(event: string, listener: (...args: any[]) => any) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {
        const current = listeners.get(event)
        if (current) listeners.set(event, current.filter((entry) => entry !== listener))
      }
    },
  }

  const dispose = installAcpCommandBridge({
    ctx,
    config: {} as any,
    pool,
    sessionStore: store,
      observedAgySessions: new Set<string>(),
    admitAcpMessage: async (_agent: any, message: any) => {
      if (options.admitFails) throw new Error('admission denied')
      admitted.push(message)
      return { accepted: true as const }
    },
  })

  return {
    store,
    session,
    agent,
    commands,
    admitted,
    modeCalls,
    emit: (event: string, ...args: any[]) => {
      for (const listener of [...(listeners.get(event) ?? [])]) listener(...args)
    },
    dispose,
  }
}

function invoke(fixture: Fixture, name: string, rawInput: string, attachments: unknown[] = []) {
  const command = fixture.commands.get(name)
  assert.ok(command, `/${name} must be registered`)
  return command.handler({
    commandId: name,
    agent: fixture.agent,
    rawInput,
    attachments,
    signal: new AbortController().signal,
  })
}

describe('command authority', () => {
  it('mounts AGY commands from the durable engine row even when the selection is stale', async () => {
    const fixture = await createFixture()
    try {
      assert.deepEqual([...fixture.commands.keys()].sort(), ['goal', 'permission', 'plan'])
    } finally {
      fixture.dispose()
      await fixture.store.close()
      clearSessionCommandState(SESSION_ID)
    }
  })

  it('mounts nothing when the durable row says the session is a DSH session', async () => {
    const fixture = await createFixture({ family: 'dsh' })
    try {
      assert.equal(fixture.commands.size, 0)
    } finally {
      fixture.dispose()
      await fixture.store.close()
      clearSessionCommandState(SESSION_ID)
    }
  })

  it('unmounts and clears Turbo when the engine family changes to dsh', async () => {
    const fixture = await createFixture()
    try {
      const turbo = await invoke(fixture, 'permission', 'turbo')
      assert.equal(turbo.kind, 'success')
      assert.equal(getSessionTurboAutoApprove(SESSION_ID), true)

      await fixture.store.saveEngine(fixture.session, { family: 'dsh', turnStarted: false })
      fixture.emit('session/event', fixture.session, {
        type: 'plugin:agy-acp/engine',
        data: { family: 'dsh', turnStarted: false },
      })

      assert.equal(fixture.commands.size, 0)
      assert.notEqual(getSessionTurboAutoApprove(SESSION_ID), true)
    } finally {
      fixture.dispose()
      await fixture.store.close()
      clearSessionCommandState(SESSION_ID)
    }
  })

  it('never claims a mode Antigravity rejected and never admits the task', async () => {
    const fixture = await createFixture({ failMode: 'plan' })
    try {
      const result = await invoke(fixture, 'plan', 'design phase 7')
      assert.equal(result.kind, 'error')
      assert.match(result.text ?? '', /did not confirm/)
      assert.equal(fixture.admitted.length, 0)
      assert.equal(getSessionDesiredAcpMode(SESSION_ID, fixture.agent), 'default')
      assert.notEqual(getSessionTurboAutoApprove(SESSION_ID), true)
    } finally {
      fixture.dispose()
      await fixture.store.close()
      clearSessionCommandState(SESSION_ID)
    }
  })

  it('defers the mode without a link and keeps Turbo only for an explicit request', async () => {
    const fixture = await createFixture({ noLink: true })
    try {
      const turbo = await invoke(fixture, 'permission', 'turbo')
      assert.equal(turbo.kind, 'success')
      assert.match(turbo.text ?? '', /opens/)
      assert.equal(getSessionTurboAutoApprove(SESSION_ID), true)
      assert.equal(fixture.modeCalls.length, 0)

      const downgrade = await invoke(fixture, 'permission', 'default')
      assert.equal(downgrade.kind, 'success')
      assert.notEqual(getSessionTurboAutoApprove(SESSION_ID), true)
      assert.equal(getSessionDesiredAcpMode(SESSION_ID, fixture.agent), 'default')
    } finally {
      fixture.dispose()
      await fixture.store.close()
      clearSessionCommandState(SESSION_ID)
    }
  })

  it('never mutates a session through a link identity the durable record does not name', async () => {
    const fixture = await createFixture({ linkIdentity: 'foreign-link' })
    try {
      // The process-global link belongs to another ACP process, so it is treated
      // exactly like no live link: the desired mode waits for the owning session.
      const plan = await invoke(fixture, 'plan', 'design phase 7')
      assert.equal(plan.kind, 'success')
      assert.match(plan.text ?? '', /It applies when the Antigravity session opens/)
      assert.equal(fixture.modeCalls.length, 0)
      assert.equal(getSessionDesiredAcpMode(SESSION_ID, fixture.agent), 'plan')

      const turbo = await invoke(fixture, 'permission', 'turbo')
      assert.equal(turbo.kind, 'success')
      assert.match(turbo.text ?? '', /It applies when the Antigravity session opens/)
      assert.equal(fixture.modeCalls.length, 0)
      assert.equal(getSessionTurboAutoApprove(SESSION_ID), true)
    } finally {
      fixture.dispose()
      await fixture.store.close()
      clearSessionCommandState(SESSION_ID)
    }
  })

  it('admits /goal through the host and reports an admission refusal', async () => {
    const accepted = await createFixture()
    try {
      const result = await invoke(accepted, 'goal', 'ship release cleanly')
      assert.equal(result.kind, 'success')
      assert.equal(accepted.admitted.length, 1)
      assert.equal(accepted.admitted[0].content.at(-1).text, '/goal ship release cleanly')
    } finally {
      accepted.dispose()
      await accepted.store.close()
      clearSessionCommandState(SESSION_ID)
    }

    const refused = await createFixture({ admitFails: true })
    try {
      const result = await invoke(refused, 'goal', 'ship release cleanly')
      assert.equal(result.kind, 'error')
      assert.match(result.text ?? '', /did not accept/)
      assert.equal(refused.admitted.length, 0)
    } finally {
      refused.dispose()
      await refused.store.close()
      clearSessionCommandState(SESSION_ID)
    }
  })

  it('keeps the native /model name owned by DSH in AGY skill entries', () => {
    const entries = mapAgyCommandsToSkillEntries([
      { name: 'model', description: 'Antigravity native model switch' },
      { name: 'grill-me', description: 'Interactive interview' },
    ])
    assert.deepEqual(entries.map((entry) => entry.name), ['grill-me'])
  })

  it('warns once about an unready engine table for a live session and a cold one', () => {
    const warns: string[] = []
    // Never initialized: the engine table has not opened, so no family is readable.
    const store = new AcpSessionStore({ logger: { warn() {} } } as never)
    const live = { id: 'live-agy', session: Session.create(SessionId('live-agy')) }
    const ctx: any = {
      logger: { warn(message: string) { warns.push(message) } },
      agents: { get: (id: string) => (id === 'live-agy' ? live : undefined) },
    }
    const deps: any = { ctx, pool: {}, sessionStore: store, observedAgySessions: new Set(['live-agy', 'cold-agy']) }

    // The live branch must not answer from a table that was never read, so the
    // projection hint answers and the unreadable state is warned about once.
    assert.equal(isAgySessionId(deps, 'live-agy'), true)
    assert.equal(isAgySessionId(deps, 'cold-agy'), true)
    assert.equal(warns.length, 1)
    assert.match(warns[0] ?? '', /engine state was not ready/)
  })

  it('keeps the DSH catalog for a row-less, unobserved session (DSH default)', async () => {
    const store = await createDurableStore()
    const handled: string[] = []
    const catalog = {
      list: async (request: { sessionId: string }) => {
        handled.push(request.sessionId)
        return { skills: [{ name: 'dsh-local-skill', description: 'From ~/.dsh/skills', modelInvocable: true }] }
      },
    }
    const scoped: any = {
      sessionSkillCatalog: catalog,
      effect(fn: () => (() => void) | void) { return fn() },
    }
    const ctx: any = {
      inject(_deps: string[], fn: (scopedCtx: any) => void) { fn(scoped); return { dispose() {} } },
    }
    const pool: any = {
      currentLink: () => undefined,
      probeBinary: async () => ({ installed: false }),
      discoverModels: async () => [],
    }
    const dispose = installAgySkillCatalogIsolation({
      ctx, pool, sessionStore: store, observedAgySessions: new Set<string>(),
    })
    try {
      const result = await catalog.list({ sessionId: 'cold-dsh-default' }, new AbortController().signal)
      assert.deepEqual(result.skills.map((entry) => entry.name), ['dsh-local-skill'])
      assert.deepEqual(handled, ['cold-dsh-default'])
    } finally {
      dispose?.()
      await store.close()
    }
  })
})
