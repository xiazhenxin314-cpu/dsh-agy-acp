import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { apply, inject } from '../../lib/host/index.js'
import { AcpAgentDriver, installAcpAgentDriver } from '../../lib/host/driver/acp-agent-driver.js'
import { createAgyRuntimeProjectionDefinition } from '../../lib/host/gate/projection.js'
import { FamilyDefaultTracker } from '../../lib/host/gate/rpc-gate.js'
import { registerAgyWebRoutes } from '../../lib/host/routes/api.js'
import { isAllowedMcpToolName } from '../../lib/host/tools/mcp-catalog.js'
import { AGY_ENGINE_EVENT_TYPE, AGY_PROVIDER_ID } from '../../lib/shared/constants.js'

describe('Standalone AcpAgentDriver & anti-reverse-proxy architectural invariants', () => {
  it('never injects llm and never registers agy-acp on ctx.llm', () => {
    assert.equal((inject as readonly string[]).includes('llm'), false)

    let llmRegisterCalls = 0
    const effects: Array<() => void> = []
    const fakeCtx = {
      llm: {
        registerAdapter: () => {
          llmRegisterCalls += 1
          return () => {}
        },
      },
      agents: { get: () => undefined, list: () => [] },
      sessionProjections: {
        register: async () => ({
          stateOf: () => ({ locked: false, turnStarted: false, family: null }),
          dispose: async () => {},
        }),
      },
      logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      on: () => () => {},
      emit: () => {},
      inject: () => ({ dispose: () => {} }),
      effect: (fn: () => (() => void) | void) => {
        const cleanup = fn()
        if (typeof cleanup === 'function') effects.push(cleanup)
        return () => {}
      },
    }

    const fakeConfig = {
      agyBin: 'nonexistent-agy-bin-for-test',
      strictSingleModelLock: false,
    }

    apply(fakeCtx as never, fakeConfig as never)
    assert.equal(llmRegisterCalls, 0)
    for (const cleanup of effects.reverse()) cleanup()
  })

  it('folds ignorable agy-acp/engine events for blank-session DSH <-> AGY switching and locks after turn/start', () => {
    const def = createAgyRuntimeProjectionDefinition(() => false)
    let state = def.init({ id: 's-1' } as never)
    assert.equal(state.family, null)
    assert.equal(state.locked, false)

    // Switch blank session to AGY
    state = def.apply(state, {
      type: AGY_ENGINE_EVENT_TYPE,
      data: { engine: AGY_PROVIDER_ID, model: 'gemini-3-pro' },
    } as never)
    assert.equal(state.family, 'agy-acp')
    assert.equal(state.pendingModel, 'gemini-3-pro')
    assert.equal(state.locked, false)

    // Switch back to DSH before Turn 1
    state = def.apply(state, {
      type: AGY_ENGINE_EVENT_TYPE,
      data: { engine: 'dsh' },
    } as never)
    assert.equal(state.family, 'dsh')
    assert.equal(state.locked, false)

    // Switch back to AGY and start Turn 1 -> locks permanently
    state = def.apply(state, {
      type: AGY_ENGINE_EVENT_TYPE,
      data: { engine: AGY_PROVIDER_ID, model: 'claude-4.5' },
    } as never)
    state = def.apply(state, { type: 'turn/start', data: { turn: 1 } } as never)
    assert.equal(state.locked, true)
    assert.equal(state.family, 'agy-acp')

    // Subsequent engine switches are ignored once locked
    const afterAttempt = def.apply(state, {
      type: AGY_ENGINE_EVENT_TYPE,
      data: { engine: 'dsh' },
    } as never)
    assert.equal(afterAttempt.family, 'agy-acp')
  })

  it('routes DSH sessions untouched and drives AGY sessions directly with native SessionEvents', async () => {
    const appended: Array<{ type: string; data: unknown }> = []
    const dshPrompts: unknown[] = []

    const fakeAgyAgent = {
      id: 'sess-agy',
      session: {
        meta: { cwd: '/workspace' },
        append: (type: string, data: unknown) => {
          appended.push({ type, data })
        },
      },
      ctx: {},
    }
    const fakeDshAgent = {
      id: 'sess-dsh',
      session: { meta: { cwd: '/workspace' }, append: () => {} },
      ctx: {},
    }

    const fakeController = {
      prompt: async (req: Record<string, unknown>) => {
        dshPrompts.push(req)
        return { accepted: true, route: 'native-dsh' }
      },
      cancel: async () => ({ cancelled: false }),
    }

    let registeredHandlers: { onUpdate: (u: unknown) => void } | undefined
    const fakePool = {
      ensureLink: async () => ({
        newSession: async () => ({ sessionId: 'acp-sess-1' }),
        registerSession: (_sid: string, handlers: { onUpdate: (u: unknown) => void }) => {
          registeredHandlers = handlers
          return () => { registeredHandlers = undefined }
        },
        cancel: async () => {},
        prompt: async () => {
          registeredHandlers?.onUpdate({
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', text: 'Checking file...' },
          })
          registeredHandlers?.onUpdate({
            sessionUpdate: 'tool_call',
            toolCallId: 'tc-1',
            kind: 'read',
            title: 'Read README.md',
            status: 'completed',
            locations: [{ path: '/workspace/README.md' }],
            rawInput: { AbsolutePath: '/workspace/README.md' },
            content: [{ type: 'content', content: { type: 'text', text: '# Hello' } }],
          })
          registeredHandlers?.onUpdate({
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Done reading README.md.' },
          })
          return { stopReason: 'end_turn' }
        },
      }),
    }

    const fakeStore = new Map<string, unknown>()
    const fakeCtx = {
      agents: {
        get: (id: string) => (id === 'sess-agy' ? fakeAgyAgent : fakeDshAgent),
        turnBoundaryOf: () => ({ lastTurn: 0 }),
      },
      sessionController: fakeController,
      logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    }

    const driver = new AcpAgentDriver({
      ctx: fakeCtx as never,
      pool: fakePool as never,
      sessionStore: {
        get: (id: string) => fakeStore.get(id),
        set: (id: string, rec: unknown) => fakeStore.set(id, rec),
      } as never,
      mcpBridge: { start: async () => {}, releaseTenant: () => {} } as never,
      mcpCatalog: {
        describeForAgent: () => [],
        getImageGenGuidance: () => null,
      } as never,
      config: {} as never,
      brainReader: { recordToolUpdate: () => {} } as never,
      getRuntimeProjectionHandle: () =>
        ({
          stateOf: (s: unknown) =>
            s === fakeAgyAgent.session
              ? { family: 'agy-acp', pendingProvider: 'agy-acp', pendingModel: 'gemini-3-pro' }
              : { family: 'dsh', pendingProvider: 'deepseek', pendingModel: 'v4' },
        }) as never,
    })

    const dispose = installAcpAgentDriver(fakeCtx as never, driver)

    // 1. DSH session passes straight through untouched
    const dshRes = await fakeController.prompt({ sessionId: 'sess-dsh', content: [{ type: 'text', text: 'hi' }] })
    assert.deepEqual(dshRes, { accepted: true, route: 'native-dsh' })
    assert.equal(dshPrompts.length, 1)

    // 2. AGY session runs through AcpAgentDriver and writes native DSH SessionEvents
    const agyRes = await fakeController.prompt({ sessionId: 'sess-agy', content: [{ type: 'text', text: 'read readme' }] })
    assert.deepEqual(agyRes, { accepted: true })
    assert.equal(dshPrompts.length, 1) // Never hit DSH ReactLoopAgent!

    const eventTypes = appended.map((e) => e.type)
    assert.deepEqual(eventTypes, [
      'turn/start',
      'user/message',
      'step/start',
      'tool/call',
      'tool/result',
      'assistant/message',
      'step/end',
      'turn/end',
    ])

    const toolCall = appended.find((e) => e.type === 'tool/call')?.data as { name: string; arguments: string }
    assert.equal(toolCall.name, 'read')
    assert.deepEqual(JSON.parse(toolCall.arguments), { file_path: '/workspace/README.md' })

    const toolResult = appended.find((e) => e.type === 'tool/result')?.data as { meta: { path: string } }
    assert.equal(toolResult.meta.path, '/workspace/README.md')

    dispose()
    driver.dispose()
  })

  it('mcp-catalog uses conflict blacklist (blocking local bash/read/run_code while allowing external MCP tools)', () => {
    assert.equal(isAllowedMcpToolName('run_code'), false)
    assert.equal(isAllowedMcpToolName('bash'), false)
    assert.equal(isAllowedMcpToolName('read'), false)
    assert.equal(isAllowedMcpToolName('edit'), false)
    assert.equal(isAllowedMcpToolName('write'), false)
    assert.equal(isAllowedMcpToolName('present'), true)
    assert.equal(isAllowedMcpToolName('memory_recall'), true)
    assert.equal(isAllowedMcpToolName('github_search_issues'), true)
    assert.equal(isAllowedMcpToolName('feishu_read_doc'), true)
  })

  it('forwards model, reasoningEffort, sessionMode, image/file attachments, live stream frames, and compaction sync', async () => {
    const appended: Array<{ type: string; data: unknown; opts?: unknown }> = []
    const emitted: Array<{ event: string; payload: any }> = []
    const configCalls: Array<[string, string, string]> = []
    const modeCalls: Array<[string, string]> = []
    const sentPrompts: Array<[string, any[]]> = []
    let newSessionCount = 0
    let replaceGen = 0
    const derivedMessages: any[] = [
      { role: 'user', content: [{ type: 'text', text: 'Compacted summary of Turn 1' }] },
      { role: 'user', content: [{ type: 'text', text: 'Inspect image' }] },
    ]

    const agent = {
      id: 'sess-full',
      session: {
        header: { cwd: '/repo' },
        surface: { get replaceGeneration() { return replaceGen } },
        deriveMessages: () => derivedMessages,
        append: (type: string, data: unknown, opts?: unknown) => {
          const seq = appended.length
          appended.push({ type, data, opts })
          return { type, seq, data }
        },
      },
      ctx: { emit: (event: string, payload: unknown) => emitted.push({ event, payload }) },
    }

    let handlers: { onUpdate: (u: unknown) => void } | undefined
    const fakePool = {
      ensureLink: async () => ({
        catalog: { modelOptionId: 'model', thoughtOptionId: 'thought_level', modeOptionId: 'mode', models: [] },
        newSession: async () => ({ sessionId: `acp-${++newSessionCount}` }),
        registerSession: (_sid: string, h: { onUpdate: (u: unknown) => void }) => {
          handlers = h
          return () => { handlers = undefined }
        },
        setConfigOption: async (sid: string, id: string, val: string) => { configCalls.push([sid, id, val]) },
        setSessionMode: async (sid: string, mode: string) => { modeCalls.push([sid, mode]) },
        cancel: async () => {},
        prompt: async (sid: string, blocks: any[]) => {
          sentPrompts.push([sid, blocks])
          handlers?.onUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Looking' } })
          handlers?.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'It is a chart.' } })
          return { stopReason: 'end_turn' }
        },
      }),
    }

    const store = new Map<string, any>([
      ['sess-full', { acpSessionId: 'acp-stale', cwd: '/repo', lastSurfaceReplaceGeneration: 0, syncedMessageCount: 2 }],
    ])
    replaceGen = 1 // Simulates /compact incrementing surface.replaceGeneration
    const tracker = new FamilyDefaultTracker()
    tracker.record({ provider: AGY_PROVIDER_ID, model: 'gemini-4-hydrogen-high', reasoningEffort: 'high' })

    const driver = new AcpAgentDriver({
      ctx: {
        agents: { turnBoundaryOf: () => ({ lastTurn: 1 }) },
        attachments: {
          readImage: async () => ({ ref: { mediaType: 'image/webp' }, data: Buffer.from('img-bytes') }),
          fileHostPath: () => '/dsh/files/spec.md',
        },
        logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      } as never,
      pool: fakePool as never,
      sessionStore: {
        get: (id: string) => store.get(id),
        set: async (id: string, rec: unknown) => { store.set(id, rec) },
      } as never,
      mcpBridge: { start: async () => {}, releaseTenant: () => {} } as never,
      mcpCatalog: { describeForAgent: () => [], getImageGenGuidance: () => null } as never,
      config: { acpPermissionMode: { get: () => 'accept-edits', set: () => {} } } as never,
      brainReader: { recordToolUpdate: () => {} } as never,
      defaultsTracker: tracker,
      getRuntimeProjectionHandle: () => ({
        stateOf: () => ({
          locked: true, turnStarted: true, family: 'agy-acp',
          lockedProvider: AGY_PROVIDER_ID, lockedModel: null, lockedReasoningEffort: null,
          pendingProvider: AGY_PROVIDER_ID, pendingModel: null, pendingReasoningEffort: null,
        }),
      }) as never,
    })

    await driver.executeTurn(agent as never, {
      sessionId: 'sess-full',
      content: [
        { type: 'image', attachment: { attachmentId: 'att-1', mediaType: 'image/png', name: 'chart.png' } },
        { type: 'file', attachment: { attachmentId: 'file-1', name: 'spec.md', bytes: 12 } },
        { type: 'text', text: 'Inspect image' },
      ],
    })

    assert.equal(newSessionCount, 1)
    assert.deepEqual(configCalls, [
      ['acp-1', 'model', 'gemini-4-hydrogen-high'],
      ['acp-1', 'thought_level', 'high'],
    ])
    assert.deepEqual(modeCalls, [['acp-1', 'accept-edits']])
    assert.equal(sentPrompts.length, 1)
    assert.match(sentPrompts[0]![1][0].text, /^<session_context_sync>\nUser: Compacted summary of Turn 1/)
    assert.deepEqual(sentPrompts[0]![1].slice(1), [
      { type: 'image', data: Buffer.from('img-bytes').toString('base64'), mimeType: 'image/webp' },
      { type: 'text', text: '[Attached file: spec.md (/dsh/files/spec.md)]' },
      { type: 'text', text: 'Inspect image' },
    ])
    assert.equal(store.get('sess-full').lastSurfaceReplaceGeneration, 1)

    const statuses = emitted.filter((e) => e.event === 'agent/status').map((e) => e.payload.status)
    assert.deepEqual(statuses, ['running', 'idle'])
    const frames = emitted.filter((e) => e.event === 'agent/assistant-stream').map((e) => e.payload.frame)
    assert.equal(frames[0].type, 'start')
    assert.deepEqual(
      frames.filter((f) => f.type === 'chunk').map((f) => [f.index, f.chunk.type]),
      [[0, 'block-start'], [1, 'reasoning-delta'], [2, 'block-end'], [3, 'block-start'], [4, 'text-delta'], [5, 'block-end']],
    )
    const assistantIdx = appended.findIndex((e) => e.type === 'assistant/message')
    assert.deepEqual(frames.at(-1).outcome, { kind: 'committed', eventType: 'assistant/message', seq: assistantIdx })
    assert.deepEqual(appended[assistantIdx]?.opts, { surfaceOp: 'append' })

    // Locked DSH sessions are rejected by both isAgySession and executeTurn
    const dshDriver = new AcpAgentDriver({
      ctx: { logger: { warn: () => {} } } as never,
      pool: fakePool as never,
      sessionStore: { get: () => undefined, set: async () => {} } as never,
      mcpBridge: { start: async () => {}, releaseTenant: () => {} } as never,
      mcpCatalog: { describeForAgent: () => [] } as never,
      config: {} as never,
      brainReader: {} as never,
      getRuntimeProjectionHandle: () => ({
        stateOf: () => ({ locked: true, turnStarted: true, family: 'dsh', lockedProvider: 'deepseek', pendingProvider: AGY_PROVIDER_ID }),
      }) as never,
    })
    assert.equal(dshDriver.isAgySession(agent as never), false)
    await assert.rejects(() => dshDriver.executeTurn(agent as never, { sessionId: 'sess-full', content: [] }), /locked to "dsh"/)
  })

  it('emits abandoned end frame on error and handles session-engine lock, sticky defaults, and live link updates', async () => {
    const emitted: Array<{ event: string; payload: any }> = []
    const errDriver = new AcpAgentDriver({
      ctx: { agents: { turnBoundaryOf: () => ({ lastTurn: 0 }) }, logger: { warn: () => {} } } as never,
      pool: {
        ensureLink: async () => ({
          catalog: {},
          newSession: async () => ({ sessionId: 'acp-err' }),
          registerSession: () => () => {},
          cancel: async () => {},
          prompt: async () => { throw new Error('stream failed') },
        }),
      } as never,
      sessionStore: { get: () => undefined, set: async () => {} } as never,
      mcpBridge: { start: async () => {}, releaseTenant: () => {} } as never,
      mcpCatalog: { describeForAgent: () => [] } as never,
      config: {} as never,
      brainReader: {} as never,
      getRuntimeProjectionHandle: () => ({ stateOf: () => ({ locked: false, family: 'agy-acp' }) }) as never,
    })
    const errAgent = {
      id: 'sess-err',
      session: { append: () => {} },
      ctx: { emit: (event: string, payload: unknown) => emitted.push({ event, payload }) },
    }
    await assert.rejects(() => errDriver.executeTurn(errAgent as never, { sessionId: 'sess-err', content: [{ type: 'text', text: 'hi' }] }), /stream failed/)
    const errFrames = emitted.filter((e) => e.event === 'agent/assistant-stream').map((e) => e.payload.frame)
    assert.deepEqual(errFrames.at(-1)?.outcome, { kind: 'abandoned' })
    assert.equal(emitted.at(-1)?.payload.status, 'idle')

    // Projection + POST /api/agy-acp/session-engine integration
    let strictLock = false
    const projDef = createAgyRuntimeProjectionDefinition(() => strictLock)
    const sessionEvents: any[] = []
    let projState = projDef.init({ id: 'sess-api' } as never, 0)
    const fakeAgent = {
      id: 'sess-api',
      session: {
        append: (type: string, data: unknown) => {
          const ev = { type, data }
          sessionEvents.push(ev)
          projState = projDef.apply(projState, ev as never)
          return ev
        },
      },
    }
    const configCalls: Array<[string, string, string]> = []
    const tracker = new FamilyDefaultTracker()
    const store = new Map<string, any>([['sess-api', { acpSessionId: 'acp-live', cwd: '/repo', syncedMessageCount: 1, lastSurfaceReplaceGeneration: 0 }]])
    let handler: ((req: any, res: any) => Promise<void>) | undefined
    const cfg = { get strictSingleModelLock() { return strictLock } }
    const unregister = registerAgyWebRoutes({
      ctx: {
        agents: { get: (id: string) => (id === 'sess-api' ? fakeAgent : undefined) },
        webServer: { register: (opts: any) => { handler = opts.handler; return () => {} } },
        logger: { warn: () => {} },
      } as never,
      config: cfg as never,
      pool: {
        getActiveLink: () => ({
          closed: false,
          catalog: { modelOptionId: 'model', thoughtOptionId: 'thought_level' },
          setConfigOption: async (sid: string, id: string, val: string) => { configCalls.push([sid, id, val]) },
        }),
      } as never,
      defaultsTracker: tracker,
      sessionStore: { get: (id: string) => store.get(id), set: async (id: string, rec: unknown) => { store.set(id, rec) } } as never,
      getRuntimeProjectionHandle: () => ({ stateOf: () => projState }) as never,
    })

    const postEngine = async (body: unknown) => {
      const req = Object.assign((async function* () { yield Buffer.from(JSON.stringify(body), 'utf8') })(), {
        method: 'POST', url: '/api/agy-acp/session-engine',
      })
      let status = 200
      let raw = ''
      await handler!(req, { set statusCode(c: number) { status = c }, get statusCode() { return status }, setHeader() {}, end(d = '') { raw = String(d) } })
      return { status, json: JSON.parse(raw) }
    }

    assert.equal((await postEngine({ sessionId: 'sess-api', engine: AGY_PROVIDER_ID, model: 'gemini-3-pro', reasoningEffort: 'medium' })).status, 200)
    assert.deepEqual(tracker.getAgyDefault(), { provider: AGY_PROVIDER_ID, model: 'gemini-3-pro', reasoningEffort: 'medium' })
    assert.equal(projDef.wire.view(projState).reasoningEffort, 'medium')

    // Lock to AGY at Turn 1
    projState = projDef.apply(projState, { type: 'turn/start', data: { turn: 1 } } as never)
    assert.equal((await postEngine({ sessionId: 'sess-api', engine: 'dsh', model: 'deepseek-chat' })).status, 409)
    assert.equal((await postEngine({ sessionId: 'sess-api', engine: AGY_PROVIDER_ID, model: 'claude-4.5', reasoningEffort: 'high' })).status, 200)
    assert.equal(projState.lockedModel, 'claude-4.5')
    assert.equal(projState.lockedReasoningEffort, 'high')
    assert.equal(projDef.wire.view(projState).reasoningEffort, 'high')
    assert.deepEqual(tracker.getAgyDefault(), { provider: AGY_PROVIDER_ID, model: 'claude-4.5', reasoningEffort: 'high' })
    assert.deepEqual(configCalls.slice(-2), [['acp-live', 'model', 'claude-4.5'], ['acp-live', 'thought_level', 'high']])

    strictLock = true
    assert.equal((await postEngine({ sessionId: 'sess-api', engine: AGY_PROVIDER_ID, model: 'gemini-3-pro' })).status, 409)
    assert.equal(sessionEvents.at(-1)?.type, AGY_ENGINE_EVENT_TYPE)
    unregister()
  })
})
