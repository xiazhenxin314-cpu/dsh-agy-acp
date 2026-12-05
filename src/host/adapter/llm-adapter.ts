import type { McpServer } from '@agentclientprotocol/sdk'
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
import {
  AGY_PROVIDER_ID,
  contextWindowForAgyModel,
} from '../../shared/constants.js'
import type { AgyAdvertisedModel } from '../../shared/contracts.js'
import type { AcpAgentLink, SessionOpenOptions } from '../acp/agent-link.js'
import type { AgyProcessPool } from '../acp/process-pool.js'
import type { AcpSessionStore } from '../acp/session-store.js'
import { InFlightAcpTurn, TurnBridgeManager } from '../acp/turn-bridge.js'
import { bridgeAcpPermission } from '../approval/permission-bridge.js'
import { getSessionDesiredAcpMode } from '../commands/acp-command-bridge.js'
import type { AgyAcpPluginConfig } from '../config.js'
import type { McpBridge, McpBridgeToolDescriptor } from '../mcp/mcp-bridge.js'
import { getOptionalService } from '../service-lookup.js'
import { getCapturedPromptSections, isMemoryPluginEnabled } from '../submodules/registry.js'
import { recordAgyContextUsage, recordAgyTurnTelemetry } from '../telemetry/projection.js'
import type { McpToolCatalog } from '../tools/mcp-catalog.js'
import type { AgyBrainReader } from '../workbench/brain-reader.js'
import { buildAcpPromptForTurn, buildAuxiliaryPrompt } from './compaction-guard.js'
import {
  buildForwardedSystemPromptParts,
  formatForwardedSystemPromptAppend,
} from './prompt-parts.js'

export interface AgyAdapterDeps {
  readonly mcpBridge?: McpBridge
  readonly mcpCatalog?: McpToolCatalog
  readonly config?: Partial<AgyAcpPluginConfig>
  readonly brainReader?: AgyBrainReader
}

const DEFAULT_FALLBACK_EFFORTS: readonly { readonly id: string; readonly name: string }[] = [
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
]

const FALLBACK_MODELS: readonly AgyAdvertisedModel[] = [
  {
    id: 'gemini-4-hydrogen-high',
    name: 'Gemini 4 Hydrogen (High)',
    contextWindow: contextWindowForAgyModel('gemini-4-hydrogen-high'),
    efforts: DEFAULT_FALLBACK_EFFORTS,
    defaultEffort: 'medium',
  },
  {
    id: 'gemini-4-neon-high',
    name: 'Gemini 4 Neon (High)',
    contextWindow: contextWindowForAgyModel('gemini-4-neon-high'),
    efforts: DEFAULT_FALLBACK_EFFORTS,
    defaultEffort: 'medium',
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

function buildSystemPromptAppend(
  dshSessionId: string | undefined,
  descriptors: readonly McpBridgeToolDescriptor[],
  deps: AgyAdapterDeps,
): string | undefined {
  const memoryActive = isMemoryPluginEnabled() && (deps.config?.soulMemoryEnabled?.get?.() ?? true)
  const sections = memoryActive && dshSessionId ? getCapturedPromptSections(dshSessionId) : undefined
  const imageGenDefaultHint = deps.mcpCatalog?.getImageGenGuidance?.(dshSessionId) ?? null

  const parts = buildForwardedSystemPromptParts({
    soul: sections?.soul ?? null,
    memory: sections?.memory ?? null,
    mcpDescriptors: descriptors.map((d) => ({ name: d.name, description: d.description })),
    imageGenDefaultHint,
  })
  return formatForwardedSystemPromptAppend(parts)
}

export class AgyAcpLlmAdapter extends LlmAdapter {
  private readonly sessionTenants = new Map<string, string>()

  constructor(
    private readonly ctx: Context,
    private readonly pool: AgyProcessPool,
    private readonly sessionStore: AcpSessionStore,
    private readonly turnBridge: TurnBridgeManager,
    private readonly deps: AgyAdapterDeps = {},
  ) {
    super()
  }

  releaseSession(dshSessionId: string): void {
    const tenantKey = this.sessionTenants.get(dshSessionId)
    if (tenantKey) {
      this.sessionTenants.delete(dshSessionId)
      this.deps.mcpBridge?.releaseTenant(tenantKey)
    }
  }

  dispose(): void {
    for (const tenantKey of this.sessionTenants.values()) {
      this.deps.mcpBridge?.releaseTenant(tenantKey)
    }
    this.sessionTenants.clear()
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
        contextWindow: contextWindowForAgyModel(model),
        efforts: DEFAULT_FALLBACK_EFFORTS,
        defaultEffort: 'medium',
      }
    }

    return {
      ...toDshModelInfo(entry),
      context: { contextWindow: entry.contextWindow || contextWindowForAgyModel(entry.id) },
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
    const agents = getOptionalService<{ get(id: unknown): Agent | undefined; turnBoundaryOf(s: Agent['session']): { lastTurn: number } }>(this.ctx, 'agents')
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
    let ephemeralTenantKey: string | undefined

    const prepareSessionOpen = async (): Promise<{
      openArg: AbortSignal | SessionOpenOptions | undefined
      pendingTenantKey: string | undefined
    }> => {
      const descriptors = this.deps.mcpCatalog?.listDescriptorsForSession(dshSessionId) ?? []
      const systemPromptAppend = buildSystemPromptAppend(dshSessionId, descriptors, this.deps)
      let mcpServers: McpServer[] | undefined
      let pendingTenantKey: string | undefined

      if (descriptors.length > 0 && this.deps.mcpBridge && this.deps.mcpCatalog) {
        const bridge = this.deps.mcpBridge
        const catalog = this.deps.mcpCatalog
        await bridge.start()
        const reg = bridge.registerTenant({
          listTools: () => catalog.listDescriptorsForSession(dshSessionId),
          callTool: (name, args, sig) => catalog.callTool(dshSessionId, agent, name, args, sig),
        })
        pendingTenantKey = reg.tenantKey
        mcpServers = [
          {
            type: 'http',
            name: 'dsh',
            url: reg.url,
            headers: reg.headers.map((h) => ({ name: h.name, value: h.value })),
          },
        ]
      }

      if (!mcpServers && !systemPromptAppend) {
        return { openArg: options.signal, pendingTenantKey: undefined }
      }

      return {
        pendingTenantKey,
        openArg: {
          ...(mcpServers ? { mcpServers } : {}),
          ...(systemPromptAppend ? { systemPromptAppend } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        },
      }
    }

    const commitTenant = (pendingTenantKey: string | undefined): void => {
      if (!pendingTenantKey) return
      if (dshSessionId) {
        this.releaseSession(dshSessionId)
        this.sessionTenants.set(dshSessionId, pendingTenantKey)
      } else {
        ephemeralTenantKey = pendingTenantKey
      }
    }

    const caps = link.capabilities as { loadSession?: unknown; sessionCapabilities?: { load?: unknown } } | undefined
    const supportsLoad = Boolean(caps?.loadSession || caps?.sessionCapabilities?.load)

    if (saved && saved.lastSurfaceReplaceGeneration === currentReplaceGen && saved.cwd === cwd) {
      if (supportsLoad) {
        const { openArg, pendingTenantKey } = await prepareSessionOpen()
        try {
          await link.loadSession(saved.acpSessionId, cwd, openArg)
          commitTenant(pendingTenantKey)
          acpSessionId = saved.acpSessionId
        } catch {
          this.deps.mcpBridge?.releaseTenant(pendingTenantKey)
          acpSessionId = undefined
        }
      } else {
        acpSessionId = saved.acpSessionId
      }
    }

    if (!acpSessionId) {
      const { openArg, pendingTenantKey } = await prepareSessionOpen()
      try {
        const created = await link.newSession(cwd, openArg)
        commitTenant(pendingTenantKey)
        acpSessionId = created.sessionId
        isFreshAcpSession = true
      } catch (err) {
        this.deps.mcpBridge?.releaseTenant(pendingTenantKey)
        throw err
      }
    }

    try {
      await this.applyModelSelection(link, acpSessionId, options.model, options.reasoningEffort, options.signal)
      await this.applySessionPermissionMode(link, acpSessionId, dshSessionId, agent, options.signal)

      const prevSynced = isFreshAcpSession ? 0 : (saved?.syncedMessageCount ?? 0)
      const forwardWorkspaceInstructions = this.deps.config?.forwardWorkspaceInstructions?.get?.() ?? false
      const { blocks, nextSyncedCount } = buildAcpPromptForTurn(options.messages, prevSynced, isFreshAcpSession, {
        forwardWorkspaceInstructions,
      })

      const turn = new InFlightAcpTurn(
        dshSessionId ?? `ephemeral-${Date.now()}`,
        turnNumber,
        acpSessionId,
        () => link.cancel(acpSessionId),
        {
          modelId: options.model,
          onContextUsage: ({ used, size }) => {
            if (typeof link.updateModelContextWindow === 'function') {
              link.updateModelContextWindow(options.model, size)
            }
            if (dshSessionId) {
              recordAgyContextUsage(dshSessionId, { used, size, modelId: options.model })
            }
          },
          onTurnCompleteUsage: ({ usage, steps, llmMs, ttftMs, decodeMs, contextUsed, contextSize }) => {
            if (dshSessionId) {
              recordAgyTurnTelemetry({
                session: agent?.session,
                dshSessionId,
                turnId: `turn-${turnNumber}`,
                turnIndex: turnNumber,
                modelId: options.model,
                steps,
                usage,
                llmMs,
                ttftMs,
                decodeMs,
                contextUsed,
                contextSize,
              })
            }
          },
          onSubagentOrSwarmToolUpdate: ({ dshSessionId: sid, acpSessionId: aid, state, meta }) => {
            this.deps.brainReader?.recordToolUpdate({
              dshSessionId: sid,
              acpSessionId: aid,
              state,
              meta,
            })
          },
        },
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
          return bridgeAcpPermission(this.ctx, agent, req, sig, { config: this.deps.config })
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
    } finally {
      if (ephemeralTenantKey) {
        this.deps.mcpBridge?.releaseTenant(ephemeralTenantKey)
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

  private async applySessionPermissionMode(
    link: AcpAgentLink,
    acpSessionId: string,
    dshSessionId: string | undefined,
    agent: Agent | undefined,
    signal?: AbortSignal,
  ): Promise<void> {
    if (typeof link.setSessionMode !== 'function' || typeof link.getSessionMode !== 'function') {
      return
    }
    const desiredMode = getSessionDesiredAcpMode(dshSessionId, agent, this.deps.config)
    const currentMode = link.getSessionMode(acpSessionId)
    if (desiredMode !== currentMode) {
      await link.setSessionMode(acpSessionId, desiredMode, signal).catch((err) => {
        this.ctx.logger.warn(`dsh-agy-acp: setSessionMode(${desiredMode}) failed:`, err)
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
