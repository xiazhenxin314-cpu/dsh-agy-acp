import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, it } from 'node:test'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import {
  AcpAgentLink,
  getLatestAcpCommands,
} from '../../lib/host/acp/agent-link.js'
import { AcpSessionStore } from '../../lib/host/acp/session-store.js'
import { getSessionTurboAutoApprove } from '../../lib/host/approval/permission-bridge.js'
import {
  clearSessionCommandState,
  getSessionDesiredAcpMode,
  installAcpCommandBridge,
  mapAgyCommandsToSkillEntries,
} from '../../lib/host/commands/acp-command-bridge.js'

function createMockChildLink(options: {
  onRequest?: (msg: any, stdout: PassThrough) => void
} = {}) {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const sentFrames: any[] = []
  stdin.on('data', (chunk) => {
    for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
      const msg = JSON.parse(line)
      sentFrames.push(msg)
      options.onRequest?.(msg, stdout)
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
  const link = new AcpAgentLink(child)
  return { link, stdout, sentFrames }
}


/** Durable engine/session store over an in-memory DomainFacility (no artifacts needed). */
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

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10))

function createFakeCommandHost(options: {
  provider?: string
  defaultProvider?: string
  session?: Session
  sessionId?: string
  dshSkills?: readonly { name: string; description: string; modelInvocable: boolean }[]
  presets?: Record<string, { sandbox: string; approval: string }>
} = {}) {
  const listeners = new Map<string, Array<(...args: any[]) => any>>()
  const registeredCommands = new Map<string, any>()
  const admitted: any[] = []
  const presetCalls: string[] = []
  let currentProvider = options.provider

  const session = options.session ?? Session.create(SessionId(options.sessionId ?? 'cmd-sess-1'))
  const agent = {
    id: 'cmd-sess-1',
    session,
    model: {
      current: () => (currentProvider ? { provider: currentProvider, model: 'm1' } : undefined),
    },
    followup() {
      throw new Error('agent.followup must not drive an AGY turn')
    },
    ctx: {
      commands: {
        register(def: any) {
          registeredCommands.set(def.name, def)
          return () => {
            if (registeredCommands.get(def.name) === def) {
              registeredCommands.delete(def.name)
            }
          }
        },
      },
      effect(fn: () => (() => void) | void) {
        return fn()
      },
      inject(deps: string[], fn: (scopedCtx: any) => void) {
        const td = fn(agent.ctx)
        return {
          dispose() {
            if (typeof td === 'function') td()
            if (deps.includes('commands')) {
              for (const k of [...registeredCommands.keys()]) {
                registeredCommands.delete(k)
              }
            }
          },
        }
      },
    },
  }

  const dshSkills = options.dshSkills ?? [
    { name: 'dsh-local-skill', description: 'From ~/.dsh/skills', modelInvocable: true },
  ]
  const skillCatalog = {
    async list(_req: { sessionId: string }, _signal: AbortSignal) {
      return { skills: dshSkills }
    },
  }

  const effectCleanups: Array<() => void> = []
  const ctx = {
    logger: { debug() {}, info() {}, warn() {} },
    agents: {
      list: () => [agent],
      get: (id: string) => (id === agent.id ? agent : undefined),
    },
    agentDefaultModel: {
      currentSelection: () => (options.defaultProvider ? { provider: options.defaultProvider, model: 'm1' } : undefined),
    },
    sessionSkillCatalog: skillCatalog,
    permissionPresets: options.presets
      ? {
          names: Object.keys(options.presets),
          resolve: (name: string) => options.presets![name]!,
          set: (_s: unknown, name: string) => {
            presetCalls.push(name)
          },
        }
      : undefined,
    effect(fn: () => (() => void) | void) {
      const td = fn()
      if (typeof td === 'function') effectCleanups.push(td)
      return () => td?.()
    },
    inject(_deps: string[], fn: (scopedCtx: any) => void) {
      fn(ctx)
      return {
        dispose() {
          for (const td of effectCleanups.splice(0).reverse()) td()
        },
      }
    },
    on(event: string, listener: (...args: any[]) => any) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {
        const cur = listeners.get(event)
        if (cur) listeners.set(event, cur.filter((l) => l !== listener))
      }
    },
  }

  return {
    ctx,
    agent,
    skillCatalog,
    registeredCommands,
    session,
    admitted,
    presetCalls,
    setProvider(next: string | undefined) {
      currentProvider = next
    },
    emit(event: string, ...args: any[]) {
      for (const l of [...(listeners.get(event) ?? [])]) l(...args)
    },
  }
}

describe('Module 1: ACP command bridge, skill isolation, and pre-Turn-1 link capture', () => {
  afterEach(() => {
    clearSessionCommandState('cmd-sess-1')
    clearSessionCommandState('dsh-sess-1')
  })

  it('captures pre-Turn-1 available_commands_update, modes, and updates model contextWindow from usage_update', async (t) => {
    const { link, stdout, sentFrames } = createMockChildLink({
      onRequest(msg, out) {
        if (msg.method === 'session/new') {
          // Emit available_commands_update & current_mode_update BEFORE session/new resolves!
          out.write(JSON.stringify({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'acp-pre-1',
              update: {
                sessionUpdate: 'available_commands_update',
                availableCommands: [
                  { name: 'plan', description: 'Builtin DSH command name to exclude' },
                  { name: 'grill-me', description: 'Interactive plan interview', input: { hint: '<topic>' } },
                  { name: 'deep-research', description: 'Multi-agent survey' },
                ],
              },
            },
          }) + '\n')
          out.write(JSON.stringify({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'acp-pre-1',
              update: { sessionUpdate: 'current_mode_update', currentModeId: 'accept-edits' },
            },
          }) + '\n')
          out.write(JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              sessionId: 'acp-pre-1',
              modes: {
                currentModeId: 'accept-edits',
                availableModes: [{ id: 'default' }, { id: 'accept-edits' }, { id: 'plan' }],
              },
              configOptions: [
                {
                  type: 'select',
                  id: 'model',
                  category: 'model',
                  currentValue: 'gemini-4-hydrogen-high',
                  options: [{ value: 'gemini-4-hydrogen-high', name: 'Gemini 4' }],
                },
              ],
            },
          }) + '\n')
        } else if (msg.method === 'session/set_mode') {
          out.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n')
        }
      },
    })
    t.after(() => link.close())

    await link.newSession('/tmp/proj')
    assert.equal(link.getSessionMode('acp-pre-1'), 'accept-edits')
    assert.deepEqual(link.getSessionAvailableModes('acp-pre-1'), ['default', 'accept-edits', 'plan'])
    assert.equal(link.getSessionCommands('acp-pre-1').length, 3)
    assert.equal(link.catalog.models[0]?.contextWindow, 1_048_576)

    // Dynamic contextWindow override from usage_update
    link.updateModelContextWindow('gemini-4-hydrogen-high', 2_000_000)
    assert.equal(link.catalog.models[0]?.contextWindow, 2_000_000)

    await link.setSessionMode('acp-pre-1', 'plan')
    const setModeFrame = sentFrames.find((f) => f.method === 'session/set_mode')
    assert.equal(setModeFrame.params.modeId, 'plan')
    assert.equal(link.getSessionMode('acp-pre-1'), 'plan')

    // DSH command group names (`plan`) are filtered out of skill catalog entries
    const mapped = mapAgyCommandsToSkillEntries(getLatestAcpCommands('acp-pre-1'))
    assert.deepEqual(mapped.map((s) => s.name), ['grill-me', 'deep-research'])
    assert.equal(mapped[0]?.whenToUse, '<topic>')
  })

  it('mounts /plan, /goal, /permission shadows, syncs Composer permission events, and isolates ~/.dsh/skills for AGY sessions', async (t) => {
    const modeCalls: string[] = []
    const { link } = createMockChildLink({
      onRequest(msg, stdout) {
        if (msg.method === 'session/new') {
          stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'acp-cmd-1',
              update: {
                sessionUpdate: 'available_commands_update',
                availableCommands: [
                  { name: 'compact', description: 'Skip DSH cmd' },
                  { name: 'agy-native-skill', description: 'AGY native skill' },
                ],
              },
            },
          }) + '\n')
          stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp-cmd-1' } }) + '\n')
        } else if (msg.method === 'session/set_mode') {
          modeCalls.push(msg.params.modeId)
          stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n')
        }
      },
    })
    t.after(() => link.close())
    await link.newSession('/tmp/proj')

    const host = createFakeCommandHost({
      provider: 'agy-acp',
      presets: {
        'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
        'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
      },
    })
    const sessionStore = await createDurableStore()
    t.after(() => sessionStore.close())
    await sessionStore.saveEngine(host.session, { family: 'agy-acp', turnStarted: false })
    // The durable record names the link that owns the ACP session, as the driver writes it.
    await sessionStore.set('cmd-sess-1', {
      acpSessionId: 'acp-cmd-1',
      cwd: '/tmp/proj',
      syncedMessageCount: 0,
      lastSurfaceReplaceGeneration: 0,
      linkIdentity: link.identity,
    })

    const disposeBridge = installAcpCommandBridge({
      ctx: host.ctx as any,
      config: {} as any,
      pool: {
        // Only the session's own pool link may apply a mode.
        currentLink: () => link,
        probeBinary: async () => ({ installed: true }),
        discoverModels: async () => [],
      } as any,
      sessionStore,
          observedAgySessions: new Set(['cmd-sess-1']),
      admitAcpMessage: async (_agent: any, message: any) => {
        host.admitted.push(message)
        return { accepted: true as const }
      },
    })
    t.after(disposeBridge)

    assert.equal(host.registeredCommands.has('plan'), true)
    assert.equal(host.registeredCommands.has('goal'), true)
    assert.equal(host.registeredCommands.has('permission'), true)

    // /plan with task text -> enters plan mode, appends plan/mode event, admits the task via the host
    const planCmd = host.registeredCommands.get('plan')!
    const planOn = await planCmd.handler({
      commandId: 'plan',
      agent: host.agent,
      rawInput: 'design phase 7',
      attachments: [],
      signal: new AbortController().signal,
    })
    assert.equal(planOn.kind, 'success')
    assert.equal(getSessionDesiredAcpMode('cmd-sess-1', host.agent as any), 'plan')
    const planEvent = host.session.snapshotEvents().at(-1) as any
    assert.equal(planEvent?.type, 'plan/mode')
    assert.equal(planEvent?.data.active, true)
    assert.equal(host.admitted.at(-1)?.content?.[0]?.text, 'design phase 7')
    assert.equal(modeCalls.at(-1), 'plan')

    // /plan off with attachment -> error; without attachment -> exits plan mode
    const planOffAtt = await planCmd.handler({
      commandId: 'plan',
      agent: host.agent,
      rawInput: 'off',
      attachments: [{ type: 'file' }],
      signal: new AbortController().signal,
    })
    assert.equal(planOffAtt.kind, 'error')
    const planOff = await planCmd.handler({
      commandId: 'plan',
      agent: host.agent,
      rawInput: 'off',
      attachments: [],
      signal: new AbortController().signal,
    })
    assert.equal(planOff.kind, 'success')
    assert.equal(getSessionDesiredAcpMode('cmd-sess-1', host.agent as any), 'default')
    assert.equal((host.session.snapshotEvents().at(-1) as any)?.data.active, false)

    // /goal -> host admission of the native /goal line, empty -> error
    const goalCmd = host.registeredCommands.get('goal')!
    const goalEmpty = await goalCmd.handler({
      commandId: 'goal',
      agent: host.agent,
      rawInput: '   ',
      attachments: [],
      signal: new AbortController().signal,
    })
    assert.equal(goalEmpty.kind, 'error')
    const goalOk = await goalCmd.handler({
      commandId: 'goal',
      agent: host.agent,
      rawInput: 'ship release cleanly',
      attachments: [],
      signal: new AbortController().signal,
    })
    assert.equal(goalOk.kind, 'success')
    assert.equal(host.admitted.at(-1)?.content?.[0]?.text, '/goal ship release cleanly')

    // /permission -> default, accept-edits, plan, turbo, unknown
    const permCmd = host.registeredCommands.get('permission')!
    const permTurbo = await permCmd.handler({
      commandId: 'permission',
      agent: host.agent,
      rawInput: 'turbo',
      attachments: [],
      signal: new AbortController().signal,
    })
    assert.equal(permTurbo.kind, 'success')
    assert.equal(getSessionDesiredAcpMode('cmd-sess-1', host.agent as any), 'accept-edits')
    assert.equal(getSessionTurboAutoApprove('cmd-sess-1'), true)
    assert.equal(host.presetCalls.includes('danger-full-access'), true)

    const permAccept = await permCmd.handler({
      commandId: 'permission',
      agent: host.agent,
      rawInput: 'accept-edits',
      attachments: [],
      signal: new AbortController().signal,
    })
    assert.equal(permAccept.kind, 'success')
    // A downgrade clears the flag outright, so absence also means "not enabled".
    assert.equal(getSessionTurboAutoApprove('cmd-sess-1') ?? false, false)
    assert.equal(getSessionDesiredAcpMode('cmd-sess-1', host.agent as any), 'accept-edits')

    const permPlan = await permCmd.handler({
      commandId: 'permission',
      agent: host.agent,
      rawInput: 'plan',
      attachments: [],
      signal: new AbortController().signal,
    })
    assert.equal(permPlan.kind, 'success')
    assert.equal(getSessionDesiredAcpMode('cmd-sess-1', host.agent as any), 'plan')

    const permUnknown = await permCmd.handler({
      commandId: 'permission',
      agent: host.agent,
      rawInput: 'bogus',
      attachments: [],
      signal: new AbortController().signal,
    })
    assert.equal(permUnknown.kind, 'error')

    // Composer permission dropdown event sync (`danger-full-access` + `never` -> turbo + accept-edits)
    host.session.append('permission/preset', { preset: 'danger-full-access' })
    host.session.append('sandbox/mode', { mode: 'danger-full-access' })
    host.session.append('approval/policy', { policy: 'never' })
    host.emit('session/event', host.session, { type: 'approval/policy', data: { policy: 'never' } })
    await settle() // the sync applies the mode through the owning link asynchronously
    assert.equal(getSessionTurboAutoApprove('cmd-sess-1'), true)
    assert.equal(getSessionDesiredAcpMode('cmd-sess-1', host.agent as any), 'accept-edits')

    // sessionSkillCatalog.list isolates ~/.dsh/skills on AGY sessions (returns [] because AGY skills
    // are served by dsh-agy-acp's own '/' InputTriggerSource), and delegates on DSH sessions.
    const agySkills = await host.skillCatalog.list({ sessionId: 'cmd-sess-1' }, new AbortController().signal)
    assert.deepEqual(agySkills.skills, [])

    const dshSkills = await host.skillCatalog.list({ sessionId: 'dsh-sess-1' }, new AbortController().signal)
    assert.deepEqual(dshSkills.skills.map((s) => s.name), ['dsh-local-skill'])
  })
})
