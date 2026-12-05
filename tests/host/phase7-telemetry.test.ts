import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Session, type SessionId } from '@deepseek-ai/dsh-session'
import { InFlightAcpTurn } from '../../lib/host/acp/turn-bridge.js'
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

describe('Module 2: Telemetry projection, TurnBridge usage isolation, and ./telemetry subpath', () => {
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

  it('emits ZERO StreamChunk { type: "usage" } on both K=1 and K>=2 turns while recording usage_update + PromptResponse.usage', async () => {
    // K=1 turn
    const contextEvents: Array<{ used: number; size: number }> = []
    const completedK1: any[] = []
    const turn1 = new InFlightAcpTurn(
      'tel-sess-k1',
      1,
      'acp-tel-1',
      async () => {},
      {
        modelId: 'gemini-4-hydrogen-high',
        onContextUsage: (info) => contextEvents.push(info),
        onTurnCompleteUsage: (info) => completedK1.push(info),
      },
    )

    turn1.onUpdate({
      sessionUpdate: 'usage_update',
      used: 42_000,
      size: 1_048_576,
    } as any)
    turn1.onUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'think' } })
    turn1.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello' } })
    turn1.onPromptComplete({
      stopReason: 'end_turn',
      usage: {
        inputTokens: 1_200,
        outputTokens: 350,
        cachedReadTokens: 800,
        cachedWriteTokens: 100,
        thoughtTokens: 50,
        totalTokens: 2_450,
      },
    } as any)

    const k1Chunks: any[] = []
    for await (const c of turn1.pumpStep()) k1Chunks.push(c)

    assert.equal(k1Chunks.some((c) => c.type === 'usage'), false)
    assert.deepEqual(contextEvents, [{ used: 42_000, size: 1_048_576 }])
    assert.equal(completedK1.length, 1)
    assert.equal(completedK1[0].steps, 1)
    assert.equal(completedK1[0].usage.inputTokens, 1_200)
    assert.equal(completedK1[0].usage.cachedReadTokens, 800)
    assert.equal(completedK1[0].usage.outputTokens, 350)
    assert.equal(completedK1[0].contextUsed, 42_000)
    assert.equal(completedK1[0].contextSize, 1_048_576)

    // K=2 multi-step turn with tool_call
    const completedK2: any[] = []
    const turn2 = new InFlightAcpTurn(
      'tel-sess-k2',
      1,
      'acp-tel-2',
      async () => {},
      {
        onTurnCompleteUsage: (info) => completedK2.push(info),
      },
    )

    turn2.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'step 1 ' } })
    turn2.onUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-1',
      title: 'Read file',
      kind: 'read',
      status: 'pending',
    })
    turn2.onUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-1',
      status: 'completed',
    })
    turn2.onUpdate({
      sessionUpdate: 'usage_update',
      used: 65_000,
      size: 1_048_576,
    } as any)
    turn2.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'step 2 done' } })
    turn2.onPromptComplete({
      stopReason: 'end_turn',
      usage: {
        inputTokens: 2_000,
        outputTokens: 600,
        cachedReadTokens: 1_500,
        totalTokens: 4_100,
      },
    } as any)

    const k2Step1: any[] = []
    for await (const c of turn2.pumpStep()) k2Step1.push(c)
    const k2Step2: any[] = []
    for await (const c of turn2.pumpStep()) k2Step2.push(c)

    const allK2Chunks = [...k2Step1, ...k2Step2]
    assert.equal(allK2Chunks.some((c) => c.type === 'usage'), false)
    assert.equal(k2Step1.at(-1)?.reason?.kind, 'tool-calls')
    assert.equal(k2Step2.at(-1)?.reason?.kind, 'stop')
    assert.equal(completedK2.length, 1)
    assert.equal(completedK2[0].steps, 2)
    assert.equal(completedK2[0].contextUsed, 65_000)
    assert.equal(completedK2[0].usage.totalTokens, 4_100)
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

    // HTTP route /api/agy-acp/telemetry
    let handler: ((req: any, res: any) => Promise<void>) | undefined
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
      defaultsTracker: { getDshDefault: () => null, getAgyDefault: () => null } as any,
    })

    const invoke = async (url: string) => {
      const req = Object.assign((async function* () {})(), { method: 'GET', url })
      let statusCode = 200
      let raw = ''
      await handler!(req, {
        set statusCode(c: number) { statusCode = c },
        get statusCode() { return statusCode },
        setHeader() {},
        end(d = '') { raw = String(d) },
      })
      return { status: statusCode, json: JSON.parse(raw) }
    }

    assert.equal((await invoke('/api/agy-acp/telemetry')).status, 400)
    const okRes = await invoke('/api/agy-acp/telemetry?sessionId=tel-sess-1')
    assert.equal(okRes.status, 200)
    assert.equal(okRes.json.contextUsed, 33_333)
    assert.equal(okRes.json.turns, 2)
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
