import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  LlmAdapter,
  type GenerateOptions,
  type LlmModelInfo,
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type ReasoningEffortId,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { AGY_PROVIDER_ID, DEFAULT_CONTEXT_WINDOW } from '../../shared/constants.js'
import type { AgyAdvertisedModel } from '../../shared/contracts.js'
import type { AcpAgentLink } from '../acp/agent-link.js'
import type { AgyProcessPool } from '../acp/process-pool.js'
import type { AcpSessionStore } from '../acp/session-store.js'
import { InFlightAcpTurn, TurnBridgeManager } from '../acp/turn-bridge.js'
import { bridgeAcpPermission } from '../approval/permission-bridge.js'
import { buildAcpPromptForTurn, buildAuxiliaryPrompt } from './compaction-guard.js'

const FALLBACK_MODELS: readonly AgyAdvertisedModel[] = [
  {
    id: 'gemini-4-hydrogen-high',
    name: 'Gemini 4 Hydrogen (High)',
    contextWindow: DEFAULT_CONTEXT_WINDOW,
    efforts: [],
  },
  {
    id: 'gemini-4-neon-high',
    name: 'Gemini 4 Neon (High)',
    contextWindow: DEFAULT_CONTEXT_WINDOW,
    efforts: [],
  },
]

function toDshModelInfo(m: AgyAdvertisedModel): LlmModelInfo {
  return {
    provider: AGY_PROVIDER_ID,
    id: m.id,
    name: m.name,
    ...(m.description ? { description: m.description } : {}),
    inputModalities: ['text'],
  }
}

export class AgyAcpLlmAdapter extends LlmAdapter {
  constructor(
    private readonly ctx: Context,
    private readonly pool: AgyProcessPool,
    private readonly sessionStore: AcpSessionStore,
    private readonly turnBridge: TurnBridgeManager,
  ) {
    super()
  }

  override providerInfo(_provider: string): LlmProviderInfo {
    return {
      id: AGY_PROVIDER_ID,
      name: 'Antigravity ACP',
    }
  }

  override async listModels(_provider: string): Promise<readonly LlmModelInfo[]> {
    const cached = this.pool.getCachedModels()
    if (cached.length > 0) return cached.map(toDshModelInfo)

    try {
      const discovered = await this.pool.discoverModels(process.cwd())
      if (discovered.length > 0) return discovered.map(toDshModelInfo)
    } catch (err) {
      this.ctx.logger.debug('dsh-agy-acp: listModels discovery fallback:', err)
    }
    return FALLBACK_MODELS.map(toDshModelInfo)
  }

  override async resolveModel(_provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    let entry = this.pool.getCachedModels().find((m) => m.id === model)
    if (!entry) {
      try {
        const discovered = await this.pool.discoverModels(process.cwd(), signal)
        entry = discovered.find((m) => m.id === model)
      } catch {
        // use fallback metadata
      }
    }
    if (!entry) {
      entry = FALLBACK_MODELS.find((m) => m.id === model) ?? {
        id: model,
        name: model,
        contextWindow: DEFAULT_CONTEXT_WINDOW,
        efforts: [],
      }
    }

    return {
      ...toDshModelInfo(entry),
      context: { contextWindow: entry.contextWindow || DEFAULT_CONTEXT_WINDOW },
      systemPromptUpdate: 'in-history',
      toolUpdate: 'in-history',
      ...(entry.efforts.length > 0
        ? {
            reasoning: {
              efforts: entry.efforts.map((e) => ({
                id: brandString<ReasoningEffortId>(e.id),
                name: e.name,
              })),
              ...(entry.defaultEffort
                ? { defaultEffort: brandString<ReasoningEffortId>(entry.defaultEffort) }
                : {}),
            },
          }
        : {}),
    }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (options.purpose !== undefined) {
      yield* this.streamAuxiliary(options)
      return
    }

    const dshSessionId = options.sessionId ? String(options.sessionId) : undefined
    const agents = (this.ctx as unknown as { agents?: { get(id: unknown): Agent | undefined; turnBoundaryOf(s: Agent['session']): { lastTurn: number } } }).agents
    const agent = dshSessionId && options.sessionId ? agents?.get(options.sessionId) : undefined
    const turnNumber = agent && agents ? agents.turnBoundaryOf(agent.session).lastTurn : 1

    if (dshSessionId) {
      const existingTurn = this.turnBridge.get(dshSessionId, turnNumber)
      if (existingTurn && !existingTurn.isDone && !existingTurn.isAborted) {
        try {
          yield* existingTurn.pumpStep(options.signal)
        } finally {
          if (existingTurn.isDone || existingTurn.isAborted) {
            this.turnBridge.delete(dshSessionId, turnNumber)
          }
        }
        return
      }
    }

    const link = await this.pool.ensureLink(options.signal)
    const cwd = resolveSessionCwd(agent)
    const currentReplaceGen = agent?.session.surface.replaceGeneration ?? 0
    const saved = dshSessionId ? this.sessionStore.get(dshSessionId) : undefined

    let acpSessionId: string | undefined
    let isFreshAcpSession = false

    if (saved && saved.lastSurfaceReplaceGeneration === currentReplaceGen && saved.cwd === cwd) {
      try {
        // Attempt reuse on live link; if server restarted, try session/load.
        if (link.capabilities?.loadSession) {
          await link.loadSession(saved.acpSessionId, cwd, options.signal)
        }
        acpSessionId = saved.acpSessionId
      } catch {
        acpSessionId = undefined
      }
    }

    if (!acpSessionId) {
      const created = await link.newSession(cwd, options.signal)
      acpSessionId = created.sessionId
      isFreshAcpSession = true
    }

    await this.applyModelSelection(link, acpSessionId, options.model, options.reasoningEffort, options.signal)

    const prevSynced = isFreshAcpSession ? 0 : (saved?.syncedMessageCount ?? 0)
    const { blocks, nextSyncedCount } = buildAcpPromptForTurn(options.messages, prevSynced, isFreshAcpSession)

    const turn = new InFlightAcpTurn(
      dshSessionId ?? `ephemeral-${Date.now()}`,
      turnNumber,
      acpSessionId,
      () => link.cancel(acpSessionId),
    )

    if (dshSessionId) {
      await this.sessionStore.set(dshSessionId, {
        acpSessionId,
        cwd,
        syncedMessageCount: nextSyncedCount,
        lastSurfaceReplaceGeneration: currentReplaceGen,
        currentModel: options.model,
        ...(options.reasoningEffort ? { currentEffort: String(options.reasoningEffort) } : {}),
      })
      this.turnBridge.set(turn)
    }

    const unregister = link.registerSession(acpSessionId, {
      onUpdate: (update) => turn.onUpdate(update),
      onPermission: async (req, sig) => {
        if (!agent) return { outcome: { outcome: 'cancelled' } }
        return bridgeAcpPermission(this.ctx, agent, req, sig)
      },
    })

    void link.prompt(acpSessionId, blocks, options.signal).then(
      (res) => {
        unregister()
        turn.onPromptComplete(res)
      },
      (err) => {
        unregister()
        turn.onPromptError(err)
      },
    )

    try {
      yield* turn.pumpStep(options.signal)
    } finally {
      if (dshSessionId && (turn.isDone || turn.isAborted)) {
        this.turnBridge.delete(dshSessionId, turnNumber)
      }
    }
  }

  private async applyModelSelection(
    link: AcpAgentLink,
    acpSessionId: string,
    model: string,
    reasoningEffort: ReasoningEffortId | undefined,
    signal?: AbortSignal,
  ): Promise<void> {
    const catalog = link.catalog
    if (catalog.modelOptionId && model) {
      await link.setConfigOption(acpSessionId, catalog.modelOptionId, model, signal).catch((err) => {
        this.ctx.logger.warn(`dsh-agy-acp: setConfigOption(model=${model}) failed:`, err)
      })
    }
    if (catalog.thoughtOptionId && reasoningEffort) {
      await link.setConfigOption(acpSessionId, catalog.thoughtOptionId, String(reasoningEffort), signal).catch((err) => {
        this.ctx.logger.warn(`dsh-agy-acp: setConfigOption(thought_level=${String(reasoningEffort)}) failed:`, err)
      })
    }
  }

  /**
   * Isolated one-shot execution for auxiliary calls (`options.purpose`: 'session-title', 'compaction')
   * so main conversation ACP session state is never corrupted.
   */
  private async *streamAuxiliary(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const link = await this.pool.ensureLink(options.signal)
    const created = await link.newSession(process.cwd(), options.signal)
    const acpSessionId = created.sessionId
    await this.applyModelSelection(link, acpSessionId, options.model, options.reasoningEffort, options.signal)

    const blocks = buildAuxiliaryPrompt({ system: options.system, messages: options.messages })
    let textBuffer = ''
    let index = 0
    let started = false

    const chunks: string[] = []
    let wake: (() => void) | undefined
    let finished = false
    let promptError: unknown

    const unregister = link.registerSession(acpSessionId, {
      onUpdate: (upd) => {
        if (upd.sessionUpdate === 'agent_message_chunk' && upd.content.type === 'text') {
          chunks.push(upd.content.text)
          const w = wake
          wake = undefined
          w?.()
        }
      },
      onPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
    })

    void link.prompt(acpSessionId, blocks, options.signal).then(
      () => {
        finished = true
        unregister()
        const w = wake
        wake = undefined
        w?.()
      },
      (err) => {
        promptError = err
        finished = true
        unregister()
        const w = wake
        wake = undefined
        w?.()
      },
    )

    const onAbort = (): void => {
      const w = wake
      wake = undefined
      w?.()
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })

    try {
      while (!finished || chunks.length > 0) {
        if (options.signal?.aborted) {
          await link.cancel(acpSessionId).catch(() => {})
          if (started) {
            yield { type: 'block-end', index: index - 1, block: { type: 'text', text: textBuffer } }
          }
          yield {
            type: 'finish',
            reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'Auxiliary ACP call aborted' } },
          }
          return
        }
        const next = chunks.shift()
        if (next !== undefined) {
          if (!started) {
            started = true
            yield { type: 'block-start', index: index++, blockType: 'text' }
          }
          textBuffer += next
          yield { type: 'text-delta', index: index - 1, text: next }
          continue
        }
        await new Promise<void>((resolve) => {
          wake = resolve
        })
      }

      if (started) {
        yield { type: 'block-end', index: index - 1, block: { type: 'text', text: textBuffer } }
      }
      if (promptError) {
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: {
              code: 'ACP_AUX_ERROR',
              message: promptError instanceof Error ? promptError.message : String(promptError),
            },
          },
        }
        return
      }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } finally {
      options.signal?.removeEventListener('abort', onAbort)
      unregister()
    }
  }
}

function resolveSessionCwd(agent: Agent | undefined): string {
  const headerCwd = agent?.session.header.cwd
  if (typeof headerCwd === 'string' && headerCwd.trim()) return headerCwd
  return process.cwd()
}
