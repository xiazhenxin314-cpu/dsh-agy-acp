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
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { TurnEndCancelCause } from '@deepseek-ai/dsh-session'
import type { SessionPromptRequest, SessionPromptValue } from '@deepseek-ai/dsh-api-session-controller'
import { RemoteError, type RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { AGY_PROVIDER_ID, parseBridgedModelId } from '../../shared/constants.js'
import type { AgyAcpPluginConfig } from '../config.js'
import type { AgyProcessPool } from '../acp/process-pool.js'
import type { AcpSessionStore } from '../acp/session-store.js'
import { extractContentText } from '../acp/turn-helpers.js'
import { assembleAcpSystemPrompt, type AcpSystemPromptAssembly } from '../adapter/trajectory-prompt.js'
import { recordForwardedPrompt } from '../adapter/forwarded-prompt-record.js'
import { bridgeAcpPermission } from '../approval/permission-bridge.js'
import { announceEngineState, stateWithTurn } from '../gate/engine-control.js'
import type { FamilyDefaultTracker } from '../gate/family-defaults.js'
import type { McpBridge } from '../mcp/mcp-bridge.js'
import { getActiveProviderRuntime } from '../provider-state.js'
import { getOptionalService } from '../service-lookup.js'
import type { McpToolCatalog } from '../tools/mcp-catalog.js'
import { hasAcceptedRequest } from './admission-acceptance.js'
import { prepareAcpAdmission, prepareAcpMessage, type PreparedAdmission } from './admission.js'
import { StandaloneActivity } from './agent-activity.js'
import {
  buildDriverPromptBlocks,
  commitSyncWatermark,
  openOrReuseAcpSession,
  resolveLiveCwd,
  resolveTargetModelAndEffort,
  syncAcpSessionOptions,
  unsettledWatermark,
  resolveBrainReader,
  type AcpSessionOpenResult,
  type LiveAcpSessionEntry,
} from './driver-helpers.js'
import type { BrainReaderDep } from './driver-recorder-types.js'
import { buildAcpTurnPreamble } from './driver-prompt-recording.js'
import { createAcpTurnRecorder, type SessionAppendLike } from './driver-stream.js'
import { AcpEmptyResponseError } from './driver-turn-tail.js'

export interface AcpAgentDriverDeps {
  readonly ctx: Context
  readonly pool: AgyProcessPool
  readonly sessionStore: AcpSessionStore
  readonly mcpBridge: McpBridge
  readonly mcpCatalog: McpToolCatalog
  readonly config: AgyAcpPluginConfig
  /** The live Swarm reader, or a getter resolved once per turn inside executeTurn. */
  readonly brainReader?: BrainReaderDep | undefined
  readonly defaultsTracker?: FamilyDefaultTracker
  readonly assertCanRun?: (agent: Agent) => void | Promise<void>
}

interface ActiveAgyTurn {
  readonly controller: AbortController
  cancelCause?: TurnEndCancelCause
  cancelRemote?: () => Promise<void>
  done?: Promise<void>
}

type DriverSessionLike = SessionAppendLike & {
  header?: { cwd?: string }
  meta?: { cwd?: string }
  surface?: { replaceGeneration?: number }
}

export class AcpAgentDriver {
  private readonly activeTurns = new Map<string, ActiveAgyTurn>()
  private readonly sessionTenants = new Map<string, string>()
  private readonly liveAcpSessions = new Map<string, LiveAcpSessionEntry>()
  private readonly streamRevisions = new Map<string, number>()
  /** Live attempt counter, monotone within one attached Agent lifecycle and reset with the revisions. */
  private readonly streamAttempts = new Map<string, number>()
  private readonly activity: StandaloneActivity
  private disposed = false

  constructor(private readonly deps: AcpAgentDriverDeps) {
    this.activity = new StandaloneActivity(deps.ctx)
  }

  private nextStreamRevision(sessionId: string): number {
    const next = (this.streamRevisions.get(sessionId) ?? 0) + 1
    this.streamRevisions.set(sessionId, next)
    return next
  }

  private nextStreamAttempt(sessionId: string): number {
    const next = (this.streamAttempts.get(sessionId) ?? 0) + 1
    this.streamAttempts.set(sessionId, next)
    return next
  }

  isAgySession(agent: Agent | undefined): boolean {
    return agent !== undefined && stateWithTurn(this.deps.ctx, this.deps.sessionStore, agent).family === AGY_PROVIDER_ID
  }

  isActive(agent: Agent): boolean { return this.activeTurns.has(agent.id) || agent.status === 'running' }

  watchAgent(agent: Agent): void {
    this.activity.watch(agent, () => {
      if (this.disposed) throw this.busy('ACP driver is closing.')
      if (this.isAgySession(agent) || this.deps.sessionStore.isChanging(agent.id) || this.activeTurns.has(agent.id)) {
        throw this.busy('This session cannot wake the native DSH engine.')
      }
    })
  }

  releaseSession(agent: Agent): void {
    const id = agent.id
    this.activity.forget(agent)
    this.streamRevisions.delete(id)
    this.streamAttempts.delete(id)
    this.liveAcpSessions.delete(id)
    const active = this.activeTurns.get(id)
    if (active) {
      active.cancelCause ??= { kind: 'disposed' }
      active.controller.abort()
    }
    const tenantKey = this.sessionTenants.get(id)
    if (tenantKey) {
      this.sessionTenants.delete(id)
      this.deps.mcpBridge.releaseTenant(tenantKey)
    }
  }

  cancelSession(id: string): boolean {
    const active = this.activeTurns.get(id)
    if (!active) return false
    active.cancelCause ??= { kind: 'user' }
    active.controller.abort()
    return true
  }

  private busy(message: string) {
    return new RemoteError('session/agent-busy', message, { reason: message })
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

  admitPrompt(agent: Agent, request: SessionPromptRequest, signal: AbortSignal, invocation?: RemoteInvocation): Promise<SessionPromptValue> {
    return this.admit(agent, signal, (s) => prepareAcpAdmission(this.deps.ctx, agent, request, s, invocation), request.requestId)
  }

  admitMessage(agent: Agent, message: UserMessage, signal: AbortSignal): Promise<SessionPromptValue> {
    return this.admit(agent, signal, (s) => prepareAcpMessage(this.deps.ctx, agent, message, s))
  }

  private async admit(
    agent: Agent, caller: AbortSignal, prepare: (signal: AbortSignal) => Promise<PreparedAdmission>,
    requestId?: SessionPromptRequest['requestId'],
  ): Promise<SessionPromptValue> {
    caller.throwIfAborted()
    if (requestId && hasAcceptedRequest(agent.session, requestId)) return { accepted: true }
    const { sessionStore: store, ctx } = this.deps
    this.watchAgent(agent)
    if (this.disposed || store.isChanging(agent.id) || this.isActive(agent) || !this.isAgySession(agent)) {
      throw this.busy('Session is not available for a standalone ACP turn.')
    }
    const active: ActiveAgyTurn = { controller: new AbortController() }
    let accept!: (value: SessionPromptValue) => void
    let reject!: (reason: unknown) => void
    const receipt = new Promise<SessionPromptValue>((resolve, fail) => { accept = resolve; reject = fail })
    this.activeTurns.set(agent.id, active)
    let task: Promise<void>
    try {
      task = this.activity.run(agent, async (nativeSignal) => {
        const turnSignal = AbortSignal.any([nativeSignal, active.controller.signal])
        const admissionSignal = AbortSignal.any([caller, turnSignal])
        await this.deps.assertCanRun?.(agent)
        using prepared = await prepare(admissionSignal)
        admissionSignal.throwIfAborted()
        const state = stateWithTurn(ctx, store, agent)
        if (state.family !== AGY_PROVIDER_ID) throw this.busy('The session is not routed to ACP.')
        const locked = { ...state, turnStarted: true }
        if (!state.turnStarted) {
          await store.saveEngine(agent.session, locked)
          announceEngineState(ctx, agent, locked)
        }
        await this.executeTurn(agent, prepared, active, turnSignal, () => {
          prepared.commit()
          accept({ accepted: true })
        })
      })
    } catch (error) {
      this.activeTurns.delete(agent.id)
      throw error
    }
    active.done = task.catch((error) => {
      reject(error)
      ctx.logger.warn('dsh-agy-acp: standalone turn failed')
    }).finally(() => {
      if (this.activeTurns.get(agent.id) === active) this.activeTurns.delete(agent.id)
    })
    return receipt
  }

  /** Execute one admitted turn over ACP, never through the DSH model loop. */
  private async executeTurn(
    agent: Agent, prepared: PreparedAdmission, active: ActiveAgyTurn, signal: AbortSignal, onAccepted: () => void,
  ): Promise<void> {
    const sessionId = String(agent.id)
    const runtime = stateWithTurn(this.deps.ctx, this.deps.sessionStore, agent)
    const session = agent.session as unknown as DriverSessionLike
    const cwd = resolveLiveCwd(this.deps.ctx, agent)
    const currentReplaceGen = session.surface?.replaceGeneration ?? 0
    const turnNumber = this.deps.ctx.agents.turnBoundaryOf(agent.session).lastTurn + 1
    const targetSelection = resolveTargetModelAndEffort(runtime, this.deps.defaultsTracker)

    let acpSessionId: string | undefined
    /** Set when an ACP update could not be persisted: the turn must not keep producing unwritable history. */
    let updateFailure: unknown
    /** Set once this turn selected an ACP session; the failure path still records it. */
    let opened: AcpSessionOpenResult | undefined
    let linkIdentity: string | undefined
    let openedMappingCommitted = false
    let saved: ReturnType<AcpSessionStore['get']>
    const forwardWorkspaceInstructions = this.deps.config.forwardWorkspaceInstructions?.get?.() ?? true
    const promptAssembly: AcpSystemPromptAssembly = await assembleAcpSystemPrompt(
      this.deps.ctx, agent, signal, this.deps.mcpCatalog, this.deps.config,
    )
    const turnPreamble = buildAcpTurnPreamble({
      session: agent.session,
      turn: turnNumber,
      cwd,
      userMessage: prepared.message,
      promptAssembly,
      forwardWorkspaceInstructions,
      ...(targetSelection.modelId ? { modelId: targetSelection.modelId } : {}),
      ...(targetSelection.reasoningEffort ? { reasoningEffort: targetSelection.reasoningEffort } : {}),
    })

    const recorder = createAcpTurnRecorder({
      ctx: this.deps.ctx,
      agent,
      session,
      dshSessionId: sessionId,
      turn: turnNumber,
      modelId: targetSelection.modelId,
      nextRevision: () => this.nextStreamRevision(sessionId),
      nextAttempt: () => this.nextStreamAttempt(sessionId),
      brainReader: resolveBrainReader(this.deps.brainReader),
      getAcpSessionId: () => acpSessionId,
    })
    recorder.startTurn(prepared.message, turnPreamble)
    onAccepted()

    const startedAt = Date.now()

    const cancelRemote = () => { void active.cancelRemote?.().catch(() => {}) }
    try {
      const bridgedTarget = parseBridgedModelId(targetSelection.modelId)
      const link = bridgedTarget
        ? await (() => {
            const providerRuntime = getActiveProviderRuntime()
            if (!providerRuntime) throw new Error('dsh-agy-acp: DSH model bridge (./provider) is disabled.')
            return providerRuntime.ensureBridgedLink(bridgedTarget, targetSelection.reasoningEffort, signal)
          })()
        : await this.deps.pool.ensureLink(signal)
      linkIdentity = link.identity
      saved = this.deps.sessionStore.get(sessionId)
      const priorLive = this.liveAcpSessions.get(sessionId)
      opened = await openOrReuseAcpSession({
        link,
        sessionId,
        cwd,
        currentReplaceGen,
        saved,
        liveSession: priorLive,
        allowNativeDiskLoad: bridgedTarget === null,
        systemPromptAppend: promptAssembly.append,
        ctx: this.deps.ctx,
        prepareMcp: () => this.prepareMcpServers(sessionId, agent),
        commitTenant: (tenantKey) => this.commitTenant(sessionId, tenantKey),
        mcpBridge: this.deps.mcpBridge,
        signal,
      })
      acpSessionId = opened.acpSessionId
      const activeAcpId = opened.acpSessionId
      if (opened.isFreshAcpSession || saved?.acpSessionId !== activeAcpId || saved?.linkIdentity !== linkIdentity) {
        saved = await commitSyncWatermark(
          this.deps.sessionStore,
          sessionId,
          saved,
          unsettledWatermark(saved, opened.isFreshAcpSession),
          {
            acpSessionId: activeAcpId,
            cwd,
            lastSurfaceReplaceGeneration: currentReplaceGen,
            linkIdentity,
            ...targetSelection,
            reasoningEffort: targetSelection.reasoningEffort,
          },
        )
        openedMappingCommitted = true
      }
      active.cancelRemote = () => link.cancel(activeAcpId)
      if (signal.aborted) cancelRemote()
      signal.addEventListener('abort', cancelRemote, { once: true })

      await syncAcpSessionOptions(
        this.deps.ctx,
        link,
        activeAcpId,
        sessionId,
        agent,
        this.deps.config,
        targetSelection,
        signal,
        opened.reusedLive ? priorLive : undefined,
      )
      this.liveAcpSessions.set(sessionId, {
        acpSessionId: activeAcpId,
        linkIdentity,
        cwd,
        replaceGen: currentReplaceGen,
        ...(targetSelection.modelId ? { modelId: targetSelection.modelId } : {}),
        ...(targetSelection.reasoningEffort ? { reasoningEffort: targetSelection.reasoningEffort } : {}),
      })

      const { blocks: acpPrompt, nextSyncedCount } = buildDriverPromptBlocks(
        agent,
        {
          userMessageContent: [...prepared.message.content],
          latestAcpBlocks: prepared.latestAcpBlocks,
          contextMessages: turnPreamble.contextMessages,
        },
        opened.isFreshAcpSession,
        opened.isFreshAcpSession ? 0 : (saved?.syncedMessageCount ?? 0),
        forwardWorkspaceInstructions,
      )

      // CE-6 fail-closed: an empty prompt is never sent to the agent, and no text is fabricated for it.
      if (acpPrompt.length === 0) {
        throw new Error('dsh-agy-acp: refusing to send an empty ACP prompt (no user input in this turn)')
      }

      recordForwardedPrompt(this.deps.ctx, agent.session, {
        sectionNames: [...promptAssembly.sectionNames],
        forwardedContexts: [...promptAssembly.forwardedContexts],
      })

      let sawOutput = false
      const unregister = link.registerSession(activeAcpId, {
        onUpdate: (update) => {
          if (
            update.sessionUpdate === 'tool_call'
            || update.sessionUpdate === 'tool_call_update'
            || ((update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk')
              && extractContentText(update.content).length > 0)
          ) {
            sawOutput = true
          }
          try {
            recorder.handleUpdate(update)
          } catch (err) {
            // Stop the agent now; the turn is closed as a persistence failure below.
            updateFailure ??= err
            active.controller.abort()
          }
        },
        onPermission: (req, sig) =>
          bridgeAcpPermission(this.deps.ctx, agent, req, AbortSignal.any([sig, signal]), { config: this.deps.config }),
      })

      let response: Awaited<ReturnType<typeof link.prompt>>
      try {
        response = await link.prompt(activeAcpId, acpPrompt, signal)
      } finally {
        unregister()
      }
      if (updateFailure !== undefined) throw updateFailure

      const aborted = signal.aborted || response.stopReason === 'cancelled'
      if (!aborted && response.stopReason === 'end_turn' && !sawOutput) {
        throw new AcpEmptyResponseError(link.getDiagnosticSummary?.())
      }
      const cancelCause: TurnEndCancelCause | undefined = signal.aborted
        ? (active.cancelCause ?? { kind: 'user' })
        : response.stopReason === 'cancelled'
          ? { kind: 'hook', reason: 'acp:peer-cancelled' }
          : undefined
      recorder.completeTurn(response, { aborted, startedAt, ...(cancelCause ? { cancelCause } : {}) })
      // Only a settled prompt may advance the watermark; an aborted or non-completed turn keeps the
      // context its next turn must still resend. The mapping identity is persisted
      // either way, because this turn did open that ACP session.
      const settledCleanly = !aborted && (response.stopReason === 'end_turn' || response.stopReason === 'max_tokens')
      const syncedMessageCount = settledCleanly ? nextSyncedCount : unsettledWatermark(saved, opened.isFreshAcpSession)
      if (settledCleanly || !openedMappingCommitted) {
        await commitSyncWatermark(this.deps.sessionStore, sessionId, saved, syncedMessageCount, {
          acpSessionId: activeAcpId,
          cwd,
          lastSurfaceReplaceGeneration: currentReplaceGen,
          linkIdentity,
          ...targetSelection,
          reasoningEffort: targetSelection.reasoningEffort,
        })
      }
    } catch (err) {
      if (!signal.aborted) this.liveAcpSessions.delete(sessionId)
      // A cancel we triggered for a persistence failure is an error outcome, not a user abort.
      // The update failure is the original cause: a rejected prompt only reports the
      // aborted link, so the turn is closed with, and later rethrown as, that failure.
      const failure = updateFailure ?? err
      let recorderFailure: unknown
      try {
        recorder.failTurn(failure, {
          aborted: signal.aborted && updateFailure === undefined,
          ...(active.cancelCause ? { cancelCause: active.cancelCause } : {}),
        })
      } catch (tailError: unknown) {
        // The recorder reports its own tail outcome; the turn's cause stays `failure`.
        recorderFailure = tailError
      }
      // A failed turn keeps no context, but it did open an ACP session: register it
      // with the same conservative watermark, best effort, so the next turn can
      // address it instead of leaking it. The turn's own error stays the outcome.
      if (opened !== undefined && acpSessionId !== undefined && !openedMappingCommitted) {
        await commitSyncWatermark(this.deps.sessionStore, sessionId, saved,
          unsettledWatermark(saved, opened.isFreshAcpSession), {
            acpSessionId,
            cwd,
            lastSurfaceReplaceGeneration: currentReplaceGen,
            linkIdentity,
            ...targetSelection,
            reasoningEffort: targetSelection.reasoningEffort,
          }).catch((error: unknown) => {
            this.deps.ctx.logger?.warn?.('dsh-agy-acp: the ACP session opened by a failed turn was not recorded:', error)
          })
      }
      throw updateFailure ?? recorderFailure ?? err
    } finally {
      signal.removeEventListener('abort', cancelRemote)
      active.cancelRemote = undefined
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    const active = [...this.activeTurns.values()]
    for (const turn of active) { turn.cancelCause ??= { kind: 'disposed' }; turn.controller.abort() }
    await Promise.allSettled(active.map(turn => turn.done))
    await this.activity.dispose()
    for (const key of this.sessionTenants.values()) this.deps.mcpBridge.releaseTenant(key)
    this.sessionTenants.clear()
    this.liveAcpSessions.clear()
    this.streamRevisions.clear()
    this.streamAttempts.clear()
  }
}
