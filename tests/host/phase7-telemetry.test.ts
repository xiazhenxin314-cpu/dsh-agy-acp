import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, type SessionId } from '@deepseek-ai/dsh-session'
import { createAcpTurnRecorder } from '../../lib/host/driver/driver-stream.js'
import { FamilyDefaultTracker } from '../../lib/host/gate/family-defaults.js'
import { registerAgyWebRoutes } from '../../lib/host/routes/api.js'
import { getSubmodulesStatus, isTelemetryPluginEnabled } from '../../lib/host/submodules/registry.js'
import { apply as applyTelemetry, name as telemetryName } from '../../lib/host/telemetry.js'
import {
  AGY_TELEMETRY_TURN_RECORD_TYPE,
  clearLiveAgyTelemetry,
  createAgyTelemetryProjectionDefinition,
  getLiveAgyTelemetry,
  readSessionAgyTelemetry,
  recordAgyContextUsage,
  recordAgyTurnTelemetry,
} from '../../lib/host/telemetry/projection.js'
import {
  CLAUDE_CONTEXT_WINDOW,
  contextWindowForAgyModel,
  DEFAULT_CONTEXT_WINDOW,
  GEMINI_CONTEXT_WINDOW,
} from '../../lib/shared/constants.js'

const prompt = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })

/** Native v3 turn recorder over a real Session: the ACP turn telemetry producer. */
function createRecorderHarness(sessionId: string, modelId: string) {
  const session = Session.create(brandString<SessionId>(sessionId))
  const frames: Array<{ type: string }> = []
  const agent = {
    id: sessionId,
    session,
    ctx: { emit: (_name: string, payload: { frame: { type: string } }) => frames.push(payload.frame) },
  }
  let revision = 0
  let attempt = 0
  const recorder = createAcpTurnRecorder({
    ctx: { logger: { warn() {} } },
    agent,
    session,
    dshSessionId: sessionId,
    turn: 1,
    modelId,
    nextRevision: () => { revision += 1; return revision },
    nextAttempt: () => { attempt += 1; return attempt },
  } as never)
  return { session, recorder, frames }
}

describe('Module 2: Telemetry projection, ACP recorder usage accounting, and ./telemetry subpath', () => {
  afterEach(() => {
    clearLiveAgyTelemetry('tel-sess-1')
    clearLiveAgyTelemetry('tel-sess-k1')
    clearLiveAgyTelemetry('tel-sess-k2')
  })

  it('maps contextWindowForAgyModel accurately for Gemini 4, Claude 5.5, and fallback', () => {
    assert.equal(GEMINI_CONTEXT_WINDOW, 1_048_576)
    assert.equal(CLAUDE_CONTEXT_WINDOW, 1_000_000)
    assert.equal(contextWindowForAgyModel('gemini-4-hydrogen-high'), 1_048_576)
    assert.equal(contextWindowForAgyModel('claude-5-5-sonnet'), 1_000_000)
    assert.equal(contextWindowForAgyModel(''), DEFAULT_CONTEXT_WINDOW)
    assert.equal(contextWindowForAgyModel(null), DEFAULT_CONTEXT_WINDOW)
  })

  it('records ACP occupancy as live context plus durable turn telemetry — never a streamed usage chunk', () => {
    // K=1 turn
    const k1 = createRecorderHarness('tel-sess-k1', 'gemini-4-hydrogen-high')
    k1.recorder.startTurn(prompt('first turn'))
    k1.recorder.handleUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'think' } } as any)
    k1.recorder.handleUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello' } } as any)
    k1.recorder.handleUpdate({ sessionUpdate: 'usage_update', used: 42_000, size: 1_048_576 } as any)
    k1.recorder.completeTurn({
      stopReason: 'end_turn',
      usage: { inputTokens: 1_200, outputTokens: 350, cachedReadTokens: 800, cachedWriteTokens: 100, thoughtTokens: 50, totalTokens: 2_450 },
    } as any)

    // Occupancy is recorded, never streamed as a usage chunk.
    assert.equal(k1.frames.some((f) => f.type === 'usage'), false)
    const k1Events = k1.session.snapshotEvents()
    assert.equal(k1Events.some((e) => e.type === 'usage'), false)
    const k1Records = k1Events.filter((e) => e.type === AGY_TELEMETRY_TURN_RECORD_TYPE)
    assert.equal(k1Records.length, 1)
    const turn1 = k1Records[0]!.data as any
    assert.equal(turn1.steps, 1)
    assert.equal(turn1.inputTokens, 1_200)
    assert.equal(turn1.cachedReadTokens, 800)
    assert.equal(turn1.outputTokens, 350)
    assert.equal(turn1.contextUsed, 42_000)
    assert.equal(turn1.contextSize, 1_048_576)

    const live1 = getLiveAgyTelemetry('tel-sess-k1')
    assert.equal(live1.contextUsed, 42_000)
    assert.equal(live1.contextSize, 1_048_576)
    assert.equal(live1.turns, 1)

    // K=2 multi-step turn with tool_call
    const k2 = createRecorderHarness('tel-sess-k2', 'gemini-4-hydrogen-high')
    k2.recorder.startTurn(prompt('second turn'))
    k2.recorder.handleUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'step 1 ' } } as any)
    k2.recorder.handleUpdate({ sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: 'Read file', kind: 'read', status: 'pending' } as any)
    k2.recorder.handleUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed' } as any)
    k2.recorder.handleUpdate({ sessionUpdate: 'usage_update', used: 65_000, size: 1_048_576 } as any)
    k2.recorder.handleUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'step 2 done' } } as any)
    k2.recorder.completeTurn({
      stopReason: 'end_turn',
      usage: { inputTokens: 2_000, outputTokens: 600, cachedReadTokens: 1_500, totalTokens: 4_100 },
    } as any)
    assert.equal(k2.frames.some((f) => f.type === 'usage'), false)
    const k2Events = k2.session.snapshotEvents()
    assert.equal(k2Events.some((e) => e.type === 'usage'), false)
    const k2Record = k2Events.filter((e) => e.type === AGY_TELEMETRY_TURN_RECORD_TYPE)[0]!.data as any
    assert.equal(k2Record.steps, 2)
    assert.equal(k2Record.contextUsed, 65_000)
    assert.equal(k2Record.totalTokens, 4_100)

    // Canonical V4 shape: one assistant message advertises the batch, the result
    // settles the same call once, and the turn closes with turn/end.
    const k2Types = k2Events.map((e) => e.type)
    assert.equal(k2Types.filter((t) => t === 'tool/call').length, 1)
    assert.equal(k2Types.filter((t) => t === 'tool/result').length, 1)
    assert.equal(k2Types.at(-1), 'turn/end')

    const live2 = getLiveAgyTelemetry('tel-sess-k2')
    assert.equal(live2.contextUsed, 65_000)
    assert.equal(live2.turns, 1)
    assert.equal(live2.steps, 2)
  })

  it('folds durable telemetry-turn records, overlays live context occupancy, and serves /api/agy-acp/telemetry', async () => {
    const def = createAgyTelemetryProjectionDefinition()
    assert.equal(def.key, 'agyAcpTelemetry')

    const realSession = Session.create(brandString<SessionId>('tel-sess-1'))

    recordAgyContextUsage('tel-sess-1', { used: 12_500, size: 1_048_576 })
    recordAgyTurnTelemetry({
      session: realSession,
      dshSessionId: 'tel-sess-1',
      turnId: 'turn-1',
      turnIndex: 1,
      modelId: 'gemini-4-hydrogen-high',
      steps: 2,
      usage: { inputTokens: 1000, cachedReadTokens: 500, cachedWriteTokens: 100, outputTokens: 200, thoughtTokens: 50, totalTokens: 1850 },
      llmMs: 1200,
      ttftMs: 180,
      decodeMs: 500,
      contextUsed: 12_500,
      contextSize: 1_048_576,
    })

    // Append a second turn and fold through projection definition
    recordAgyTurnTelemetry({
      session: realSession,
      dshSessionId: 'tel-sess-1',
      turnId: 'turn-2',
      turnIndex: 2,
      modelId: 'gemini-4-hydrogen-high',
      steps: 1,
      usage: { inputTokens: 500, cachedReadTokens: 1500, cachedWriteTokens: 0, outputTokens: 300, thoughtTokens: 0, totalTokens: 2300 },
      llmMs: 800,
      ttftMs: 120,
      decodeMs: 400,
      contextUsed: 20_000,
      contextSize: 1_048_576,
    })

    const pluginEvents = realSession.snapshotEvents().filter((e) => e.type === AGY_TELEMETRY_TURN_RECORD_TYPE)
    assert.equal(pluginEvents.length, 2)
    assert.equal(pluginEvents[0]!.type, AGY_TELEMETRY_TURN_RECORD_TYPE)

    let state = def.init(realSession, 0)
    for (const evt of pluginEvents) {
      state = def.apply(state, evt)
    }
    assert.equal(state.turns, 2)
    assert.equal(state.steps, 3)
    assert.equal(state.inputTokens, 1500)
    assert.equal(state.cachedReadTokens, 2000)
    assert.equal(state.outputTokens, 500)
    assert.equal(state.decodeMs, 900)
    assert.equal(state.decodeOutputTokens, 500)
    assert.equal(state.contextUsed, 20_000)
    assert.equal(state.contextSize, 1_048_576)

    // Live context update overlays projection state cleanly
    recordAgyContextUsage('tel-sess-1', { used: 33_333, size: 1_048_576 })
    const live = getLiveAgyTelemetry('tel-sess-1')
    assert.equal(live?.contextUsed, 33_333)
    assert.equal(live?.turns, 2)

    const merged = await readSessionAgyTelemetry('tel-sess-1', {} as any)
    assert.equal(merged.contextUsed, 33_333)

    // HTTP reads: owner-Peer only, session access required, and strictly side-effect free.
    let handler: ((req: any, res: any, peer?: unknown) => Promise<void>) | undefined
    let recordCalls = 0
    const defaultsTracker = new FamilyDefaultTracker({
      initialDsh: { provider: 'deepseek', model: 'deepseek-v4' },
      initialAgy: { provider: 'agy-acp', model: 'gemini-4-hydrogen-high' },
    })
    defaultsTracker.record = () => { recordCalls += 1 }
    const unregister = registerAgyWebRoutes({
      ctx: {
        webServer: {
          register(opts: any) {
            handler = opts.handler
            return () => {}
          },
        },
      } as any,
      config: {} as any,
      pool: { probeBinary: async () => ({ installed: false, path: null, version: null, versionWarning: null }), getCachedModels: () => [] } as any,
      defaultsTracker,
      authorizeSession: async () => true,
    })

    const owner = { principal: { kind: 'owner' } }
    const invoke = async (url: string, peer: unknown = owner) => {
      const req = Object.assign((async function* () {})(), { method: 'GET', url })
      let statusCode = 200
      let raw = ''
      await handler!(req, {
        set statusCode(c: number) { statusCode = c },
        get statusCode() { return statusCode },
        setHeader() {},
        end(d = '') { raw = String(d) },
      }, peer)
      return { status: statusCode, json: raw ? JSON.parse(raw) : undefined }
    }

    // Owner admission is required before any session work.
    assert.equal((await invoke('/api/agy-acp/status', null)).status, 403)
    assert.equal((await invoke('/api/agy-acp/status', { principal: { kind: 'viewer' } })).status, 403)

    // Status is a read: it reports the sticky defaults but never records them.
    const statusRes = await invoke('/api/agy-acp/status')
    assert.equal(statusRes.status, 200)
    assert.deepEqual(statusRes.json.defaultDshSelection, { provider: 'deepseek', model: 'deepseek-v4' })
    assert.deepEqual(statusRes.json.defaultAgySelection, { provider: 'agy-acp', model: 'gemini-4-hydrogen-high' })
    await invoke('/api/agy-acp/status')
    assert.equal(recordCalls, 0)
    assert.deepEqual(defaultsTracker.getDshDefault(), { provider: 'deepseek', model: 'deepseek-v4' })
    assert.deepEqual(defaultsTracker.getAgyDefault(), { provider: 'agy-acp', model: 'gemini-4-hydrogen-high' })

    assert.equal((await invoke('/api/agy-acp/telemetry')).status, 400)
    const okRes = await invoke('/api/agy-acp/telemetry?sessionId=tel-sess-1')
    assert.equal(okRes.status, 200)
    assert.equal(okRes.json.contextUsed, 33_333)
    assert.equal(okRes.json.turns, 2)
    // A telemetry read never mutates live occupancy or durable totals.
    assert.equal(getLiveAgyTelemetry('tel-sess-1').turns, 2)
    assert.equal(getLiveAgyTelemetry('tel-sess-1').contextUsed, 33_333)
    assert.equal(recordCalls, 0)
    unregister()
  })

  it('activates and disposes ./telemetry subpath cleanly', () => {
    assert.equal(telemetryName, 'agy-acp-telemetry')
    const cleanups: Array<() => void> = []
    applyTelemetry({
      effect(fn: () => (() => void) | void) {
        const td = fn()
        if (typeof td === 'function') cleanups.push(td)
        return () => td?.()
      },
    } as any)
    assert.equal(isTelemetryPluginEnabled(), true)
    assert.equal(getSubmodulesStatus().telemetryPluginEnabled, true)

    for (const c of cleanups.splice(0).reverse()) c()
    assert.equal(isTelemetryPluginEnabled(), false)
    assert.equal(getSubmodulesStatus().telemetryPluginEnabled, false)
  })
})
