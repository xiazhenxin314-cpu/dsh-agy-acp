/**
 * Standalone ACP Agent Driver for `@xiaoxia/dsh-agy-acp`.
 *
 * Completely decouples Antigravity ACP from DSH's `ctx.llm` provider registry and
 * `ReactLoopAgent`: DSH sessions pass through `SessionController.prompt` / `cancel`
 * untouched, while AGY sessions run directly against `agy acp` and persist native
 * DSH `SessionEvent`s.
 *
 * @module host/driver/acp-agent-driver
 */

import type { McpServer } from '@agentclientprotocol/sdk'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { AGY_PROVIDER_ID } from '../../shared/constants.js'
import { familyOfProvider } from '../../shared/family.js'
import type { AgyAcpPluginConfig } from '../config.js'
import type { AgyProcessPool } from '../acp/process-pool.js'
import type { AcpSessionStore } from '../acp/session-store.js'
import {
  buildForwardedSystemPromptParts,
  formatForwardedSystemPromptAppend,
} from '../adapter/prompt-parts.js'
import { bridgeAcpPermission } from '../approval/permission-bridge.js'
import type { AgyRuntimeProjectionState } from '../gate/projection.js'
import type { FamilyDefaultTracker } from '../gate/rpc-gate.js'
import type { McpBridge } from '../mcp/mcp-bridge.js'
import { getOptionalService } from '../service-lookup.js'
import { getCapturedPromptSections, isMemoryPluginEnabled } from '../submodules/registry.js'
import type { McpToolCatalog } from '../tools/mcp-catalog.js'
import type { AgyBrainReader } from '../workbench/brain-reader.js'
import {
  buildDriverPromptBlocks,
  openOrReuseAcpSession,
  preparePromptContent,
  resolveTargetModelAndEffort,
  syncAcpSessionOptions,
} from './driver-helpers.js'
import {
  createAcpUpdateHandler,
  createLiveStreamEmitter,
  createTurnSessionRecorder,
  emitAgentSafe,
  type SessionAppendLike,
} from './driver-stream.js'

export interface AcpAgentDriverDeps {
  readonly ctx: Context
  readonly pool: AgyProcessPool
  readonly sessionStore: AcpSessionStore
  readonly mcpBridge: McpBridge
  readonly mcpCatalog: McpToolCatalog
  readonly config: AgyAcpPluginConfig
  readonly brainReader: AgyBrainReader
  readonly defaultsTracker?: FamilyDefaultTracker
  readonly getRuntimeProjectionHandle: () => ProjectionHandle<AgyRuntimeProjectionState> | undefined
}

interface ActiveAgyTurn {
  readonly controller: AbortController
  readonly cancelRemote: () => Promise<void>
}

interface SessionControllerLike {
  prompt(request: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>
  cancel(request: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>
  resolveAgent?(sessionId: string): Promise<Agent>
}

type DriverSessionLike = SessionAppendLike & {
  header?: { cwd?: string }
  meta?: { cwd?: string }
  surface?: { replaceGeneration?: number }
}

export class AcpAgentDriver {
  private readonly activeTurns = new Map<string, ActiveAgyTurn>()
  private readonly sessionTenants = new Map<string, string>()
  private readonly streamRevisions = new Map<string, number>()

  constructor(private readonly deps: AcpAgentDriverDeps) {}

  private readRuntimeState(agent: Agent | undefined): AgyRuntimeProjectionState | undefined {
    if (!agent) return undefined
    const handle = this.deps.getRuntimeProjectionHandle()
    if (!handle) return undefined
    try {
      return handle.stateOf(agent.session)
    } catch {
      return undefined
    }
  }

  private nextStreamRevision(sessionId: string): number {
    const next = (this.streamRevisions.get(sessionId) ?? 0) + 1
    this.streamRevisions.set(sessionId, next)
    return next
  }

  isAgySession(agent: Agent | undefined): boolean {
    if (!agent) return false
    const state = this.readRuntimeState(agent)
    if (!state) return false
    const isLocked = Boolean(state.locked || state.turnStarted)
    if (isLocked && state.family === 'dsh') return false
    if (isLocked && state.family === AGY_PROVIDER_ID) return true
    if (isLocked && state.lockedProvider) {
      return familyOfProvider(state.lockedProvider) === AGY_PROVIDER_ID
    }
    if (state.family !== null) return state.family === AGY_PROVIDER_ID
    if (state.pendingProvider) return familyOfProvider(state.pendingProvider) === AGY_PROVIDER_ID
    const currentProvider = (agent as { model?: { current?: () => { provider?: string } | undefined } }).model?.current?.()?.provider
    return Boolean(currentProvider && familyOfProvider(currentProvider) === AGY_PROVIDER_ID)
  }

  releaseSession(sessionId: string): void {
    this.streamRevisions.delete(sessionId)
    const tenantKey = this.sessionTenants.get(sessionId)
    if (tenantKey) {
      this.sessionTenants.delete(sessionId)
      this.deps.mcpBridge.releaseTenant(tenantKey)
    }
    const active = this.activeTurns.get(sessionId)
    if (active) {
      this.activeTurns.delete(sessionId)
      active.controller.abort()
      void active.cancelRemote().catch(() => {})
    }
  }

  async cancelSession(sessionId: string): Promise<boolean> {
    const active = this.activeTurns.get(sessionId)
    if (!active) return false
    active.controller.abort()
    await active.cancelRemote().catch(() => {})
    return true
  }

  private buildSystemPromptAppend(sessionId: string, agent: Agent): string | undefined {
    const memoryActive = isMemoryPluginEnabled() && (this.deps.config.soulMemoryEnabled?.get?.() ?? true)
    const sections = memoryActive ? getCapturedPromptSections(sessionId) : undefined
    const parts = buildForwardedSystemPromptParts({
      soul: sections?.soul ?? null,
      memory: sections?.memory ?? null,
      mcpDescriptors: this.deps.mcpCatalog.describeForAgent(agent, sessionId),
      imageGenDefaultHint: this.deps.mcpCatalog.getImageGenGuidance?.(sessionId) ?? null,
    })
    return formatForwardedSystemPromptAppend(parts)
  }

  private async prepareMcpServers(sessionId: string, agent: Agent): Promise<{
    mcpServers?: McpServer[]
    tenantKey?: string
  }> {
    const descriptors = this.deps.mcpCatalog.describeForAgent(agent, sessionId)
    if (descriptors.length === 0) return {}
    await this.deps.mcpBridge.start()
    const reg = this.deps.mcpBridge.registerTenant({
      listTools: () => this.deps.mcpCatalog.describeForAgent(agent, sessionId),
      callTool: (name, args, sig) => this.deps.mcpCatalog.callTool(sessionId, agent, name, args, sig),
    })
    return {
      tenantKey: reg.tenantKey,
      mcpServers: [{
        type: 'http',
        name: 'dsh',
        url: reg.url,
        headers: reg.headers.map((h) => ({ name: h.name, value: h.value })),
      }],
    }
  }

  private commitTenant(sessionId: string, tenantKey: string | undefined): void {
    if (!tenantKey) return
    const prev = this.sessionTenants.get(sessionId)
    if (prev) this.deps.mcpBridge.releaseTenant(prev)
    this.sessionTenants.set(sessionId, tenantKey)
  }

  /** Executes one interactive user turn directly against `agy acp` and writes native DSH `SessionEvent`s. */
  async executeTurn(
    agent: Agent,
    request: { readonly sessionId: string; readonly content: readonly unknown[] },
    externalSignal?: AbortSignal,
  ): Promise<{ readonly accepted: true }> {
    const sessionId = String(agent.id)
    const runtime = this.readRuntimeState(agent)
    const runtimeLocked = Boolean(runtime?.locked || runtime?.turnStarted)
    if (runtimeLocked && runtime?.family !== AGY_PROVIDER_ID) {
      throw new Error(`Session "${sessionId}" is locked to "${runtime?.family ?? 'unknown'}" and cannot run on ${AGY_PROVIDER_ID}.`)
    }

    const session = agent.session as unknown as DriverSessionLike
    const cwd = session.header?.cwd || session.meta?.cwd || process.cwd()
    const currentReplaceGen = session.surface?.replaceGeneration ?? 0
    const agentsSvc = getOptionalService<{
      turnBoundaryOf?: (s: Agent['session']) => { lastTurn?: number } | undefined
    }>(this.deps.ctx, 'agents')
    const turnNumber = (agentsSvc?.turnBoundaryOf?.(agent.session)?.lastTurn ?? 0) + 1
    const stepNumber = 1

    const turnController = new AbortController()
    const onExternalAbort = () => turnController.abort()
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true })

    emitAgentSafe(this.deps.ctx, agent, 'agent/status', { status: 'running' })
    const liveStream = createLiveStreamEmitter(
      this.deps.ctx,
      agent,
      turnNumber,
      stepNumber,
      () => this.nextStreamRevision(sessionId),
    )

    let prepared: Awaited<ReturnType<typeof preparePromptContent>>
    try {
      prepared = await preparePromptContent(this.deps.ctx, agent, request.content, turnController.signal)
    } catch (err) {
      externalSignal?.removeEventListener('abort', onExternalAbort)
      emitAgentSafe(this.deps.ctx, agent, 'agent/status', { status: 'idle' })
      throw err
    }

    let acpSessionId: string | undefined
    const recorder = createTurnSessionRecorder({
      ctx: this.deps.ctx,
      agent,
      session,
      dshSessionId: sessionId,
      turnNumber,
      stepNumber,
      brainReader: this.deps.brainReader,
      liveStream,
      getAcpSessionId: () => acpSessionId,
    })
    recorder.recordUserTurnStart(prepared.userMessageContent)

    const startedAt = Date.now()
    let reasoningText = ''
    let answerText = ''
    let latestContextUsed: number | null = null
    let latestContextSize: number | null = null
    const targetSelection = resolveTargetModelAndEffort(runtime, this.deps.defaultsTracker)

    try {
      const link = await this.deps.pool.ensureLink(turnController.signal)
      const saved = this.deps.sessionStore.get(sessionId)
      const opened = await openOrReuseAcpSession({
        link,
        sessionId,
        cwd,
        currentReplaceGen,
        saved,
        systemPromptAppend: this.buildSystemPromptAppend(sessionId, agent),
        prepareMcp: () => this.prepareMcpServers(sessionId, agent),
        commitTenant: (tenantKey) => this.commitTenant(sessionId, tenantKey),
        mcpBridge: this.deps.mcpBridge,
        signal: turnController.signal,
      })
      acpSessionId = opened.acpSessionId
      const activeAcpId = opened.acpSessionId
      this.activeTurns.set(sessionId, {
        controller: turnController,
        cancelRemote: () => link.cancel(activeAcpId),
      })

      await syncAcpSessionOptions(
        this.deps.ctx,
        link,
        activeAcpId,
        sessionId,
        agent,
        this.deps.config,
        targetSelection,
        turnController.signal,
      )

      const { blocks: acpPrompt, nextSyncedCount } = buildDriverPromptBlocks(
        agent,
        prepared,
        opened.isFreshAcpSession,
        opened.isFreshAcpSession ? 0 : (saved?.syncedMessageCount ?? 0),
        this.deps.config.forwardWorkspaceInstructions?.get?.() ?? true,
      )

      await Promise.resolve(this.deps.sessionStore.set(sessionId, {
        acpSessionId: activeAcpId,
        cwd,
        lastSurfaceReplaceGeneration: currentReplaceGen,
        syncedMessageCount: nextSyncedCount,
        ...(targetSelection.modelId ? { currentModel: targetSelection.modelId } : {}),
        ...(targetSelection.reasoningEffort ? { currentEffort: targetSelection.reasoningEffort } : {}),
      }))

      const handleUpdate = createAcpUpdateHandler({
        dshSessionId: sessionId,
        modelId: targetSelection.modelId,
        liveStream,
        recorder,
        onThought: (chunk) => { reasoningText += chunk },
        onText: (chunk) => { answerText += chunk },
        onContextUsage: (used, size) => {
          latestContextUsed = used
          latestContextSize = size
        },
      })

      const unregister = link.registerSession(activeAcpId, {
        onUpdate: handleUpdate,
        onPermission: (req, sig) =>
          bridgeAcpPermission(this.deps.ctx, agent, req, sig, { config: this.deps.config }),
      })

      liveStream.start()
      let response: Awaited<ReturnType<typeof link.prompt>>
      try {
        response = await link.prompt(activeAcpId, acpPrompt, turnController.signal)
      } finally {
        unregister()
      }

      const aborted = turnController.signal.aborted || response.stopReason === 'cancelled'
      recorder.completeTurn({
        response,
        aborted,
        reasoningText,
        answerText,
        modelId: targetSelection.modelId,
        startedAt,
        contextUsed: latestContextUsed,
        contextSize: latestContextSize,
      })
      return { accepted: true }
    } catch (err) {
      recorder.failTurn({
        err,
        aborted: turnController.signal.aborted,
        reasoningText,
        answerText,
        modelId: targetSelection.modelId,
      })
      throw err
    } finally {
      this.activeTurns.delete(sessionId)
      externalSignal?.removeEventListener('abort', onExternalAbort)
      emitAgentSafe(this.deps.ctx, agent, 'agent/status', { status: 'idle' })
    }
  }

  dispose(): void {
    for (const sessionId of [...this.activeTurns.keys()]) {
      this.releaseSession(sessionId)
    }
    for (const tenantKey of this.sessionTenants.values()) {
      this.deps.mcpBridge.releaseTenant(tenantKey)
    }
    this.sessionTenants.clear()
    this.streamRevisions.clear()
  }
}

/**
 * Installs the thin SessionController router:
 * - DSH sessions pass directly through to original `SessionController.prompt` / `cancel`.
 * - AGY sessions are routed to `AcpAgentDriver` (never entering `ReactLoopAgent` or `ctx.llm`).
 */
export function installAcpAgentDriver(ctx: Context, driver: AcpAgentDriver): () => void {
  const controller = getOptionalService<SessionControllerLike>(ctx, 'sessionController')
  if (!controller || typeof controller.prompt !== 'function') return () => {}

  const originalPrompt = controller.prompt.bind(controller)
  const originalCancel = typeof controller.cancel === 'function' ? controller.cancel.bind(controller) : undefined

  const wrappedPrompt: SessionControllerLike['prompt'] = async (request, signal) => {
    const sessionId = typeof request?.sessionId === 'string' ? request.sessionId : undefined
    if (sessionId) {
      const agentsSvc = getOptionalService<{ get?(id: unknown): Agent | undefined }>(ctx, 'agents')
      let agent = agentsSvc?.get?.(sessionId)
      if (!agent && typeof controller.resolveAgent === 'function') {
        try {
          agent = await controller.resolveAgent(sessionId)
        } catch {
          // fall through to originalPrompt
        }
      }
      if (agent && driver.isAgySession(agent)) {
        const content = Array.isArray(request.content) ? request.content : []
        return driver.executeTurn(agent, { sessionId, content }, signal)
      }
    }
    return originalPrompt(request, signal)
  }

  const wrappedCancel: SessionControllerLike['cancel'] = async (request, signal) => {
    const sessionId = typeof request?.sessionId === 'string' ? request.sessionId : undefined
    if (sessionId && (await driver.cancelSession(sessionId))) {
      return { cancelled: true }
    }
    return originalCancel ? originalCancel(request, signal) : { cancelled: false }
  }

  controller.prompt = wrappedPrompt
  if (originalCancel) controller.cancel = wrappedCancel

  return () => {
    if (controller.prompt === wrappedPrompt) controller.prompt = originalPrompt
    if (originalCancel && controller.cancel === wrappedCancel) controller.cancel = originalCancel
  }
}
