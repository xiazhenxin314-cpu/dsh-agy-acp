/** Standalone ACP Agent Driver for `@xiaoxia/dsh-agy-acp`. @module host/driver/acp-agent-driver */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { TurnEndCancelCause } from '@deepseek-ai/dsh-session'
import type { SessionPromptRequest, SessionPromptValue, SessionUpdateQueueRequest, SessionUpdateQueueValue } from '@deepseek-ai/dsh-api-session-controller'
import { RemoteError, type RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { AGY_PROVIDER_ID } from '../../shared/constants.js'
import type { AcpAgentLink } from '../acp/agent-link.js'
import { parsePromptResponseUsage, parseUsageUpdate } from '../acp/turn-helpers.js'
import { assembleAcpSystemPrompt } from '../adapter/trajectory-prompt.js'
import { recordForwardedPrompt } from '../adapter/forwarded-prompt-record.js'
import { bridgeAcpPermission } from '../approval/permission-bridge.js'
import { announceEngineState, stateWithTurn } from '../gate/engine-control.js'
import type { FamilyDefaultTracker } from '../gate/family-defaults.js'
import { hasAcceptedRequest } from './admission-acceptance.js'
import { prepareAcpAdmission, prepareAcpMessage, type PreparedAdmission } from './admission.js'
import { StandaloneActivity } from './agent-activity.js'
import { buildDriverPromptBlocks, resolveLiveCwd, resolveTargetModelAndEffort, resolveBrainReader } from './driver-helpers.js'
import { DriverConversations, type ConversationDeps } from './driver-conversations.js'
import type { BrainReaderDep } from '../journal/recorder-types.js'
import { buildAcpTurnPreamble } from './driver-prompt-recording.js'
import { createAcpTurnRecorder, type SessionAppendLike } from '../journal/journal.js'
import { emitAgentSafe, recordAcpTurnTelemetry } from '../journal/output.js'
import { AcpEmptyResponseError } from '../journal/turn-tail.js'
import { ParkedPromptManager, runPromptWithSoftYield } from './parked-prompt.js'
import { createStepUsageCursor, type StepUsageCursor } from '../journal/step-usage.js'
import { AcpPromptQueue, type AcpSteeringMode, type AcpSteeringProbe } from './prompt-queue.js'
import { clearSubagentsSession, subscribeSubagentWakeups } from '../subagents-host.js'
import { AcpWakeupQueue, isSubagentWakeupMessage } from './wakeup-queue.js'

export interface AcpAgentDriverDeps extends ConversationDeps {
  /** The live Swarm reader, or a getter resolved once per turn inside executeTurn. */
  readonly brainReader?: BrainReaderDep | undefined
  readonly defaultsTracker?: FamilyDefaultTracker
  readonly assertCanRun?: (agent: Agent) => void | Promise<void>
  readonly quietMs?: { readonly withText?: number; readonly withoutText?: number }
  readonly compaction?: DriverCompactionHooks
  readonly steeringProbe?: AcpSteeringProbe
}

/** Sidecar for native DSH compaction; a prompt never executes a summary through the turn recorder. */
export interface DriverCompactionHooks {
  noteTurnStarted(agent: Agent, binding: { readonly link: AcpAgentLink; readonly acpSessionId: string }): void
  observeOccupancy(sessionId: string, usage: { used: number; size: number }): void
  noteTurnSettled(agent: Agent, options?: { readonly deferStart?: boolean }): void | Promise<void>
  forget?(sessionId: string): void
}

interface ActiveAgyTurn {
  readonly controller: AbortController
  cancelCause?: TurnEndCancelCause
  done?: Promise<void>
  checkCompaction?: boolean
}

export class AcpAgentDriver {
  private readonly activeTurns = new Map<string, ActiveAgyTurn>()
  private readonly conversations: DriverConversations
  private readonly streamRevisions = new Map<string, number>()
  /** Live attempt counter, monotone within one attached Agent lifecycle and reset with the revisions. */
  private readonly streamAttempts = new Map<string, number>()
  private readonly activity: StandaloneActivity
  private readonly parkedPrompts: ParkedPromptManager
  private readonly promptQueue: AcpPromptQueue
  private readonly wakeupQueue = new AcpWakeupQueue()
  private readonly unsubscribeWakeups: () => void
  private disposed = false

  constructor(private readonly deps: AcpAgentDriverDeps) {
    this.conversations = new DriverConversations(deps)
    this.activity = new StandaloneActivity(deps.ctx)
    this.promptQueue = new AcpPromptQueue(deps.ctx, deps.steeringProbe)
    this.parkedPrompts = new ParkedPromptManager(deps.ctx, {
      onError: (error) => deps.ctx.logger.warn('dsh-agy-acp: parked prompt failure', error),
      onStopped: (sessionId) => this.promptQueue.suppressDrain(sessionId),
    })
    this.unsubscribeWakeups = subscribeSubagentWakeups((event) => {
      const agentsSvc = (deps.ctx as unknown as { agents?: { get?(id: string): Agent | undefined } }).agents
      const agent = agentsSvc?.get?.(event.parentSessionId)
      if (!agent || !this.isAgySession(agent)) return
      const message = this.wakeupQueue.settlementWakeup(event)
      if (message) this.enqueueSubagentWakeup(agent, message)
    })
  }

  private nextStreamRevision(id: string): number { const n = (this.streamRevisions.get(id) ?? 0) + 1; this.streamRevisions.set(id, n); return n }
  private nextStreamAttempt(id: string): number { const n = (this.streamAttempts.get(id) ?? 0) + 1; this.streamAttempts.set(id, n); return n }

  isAgySession(agent: Agent | undefined): boolean {
    return agent !== undefined && stateWithTurn(this.deps.ctx, this.deps.sessionStore, agent).family === AGY_PROVIDER_ID
  }

  isActive(agent: Agent): boolean { return this.activeTurns.has(agent.id) || agent.status === 'running' }

  compactionBinding(agent: Agent) {
    if (this.disposed || this.isActive(agent) || this.parkedPrompts.has(agent.id)
      || this.conversations.isRetiring(agent.id) || !this.isAgySession(agent)) {
      throw this.busy('Antigravity compaction requires an idle and trusted ACP conversation.')
    }
    return this.conversations.current(agent)
  }

  retireCompactionBinding(agent: Agent, acpSessionId: string): Promise<void> {
    return this.conversations.retire(agent.id, acpSessionId)
  }

  canSteer(agent: Agent): AcpSteeringMode { return this.promptQueue.canSteer(agent) }

  private isBusyForImmediateTurn(agent: Agent): boolean { return this.isActive(agent) || this.parkedPrompts.has(agent.id) || this.conversations.isRetiring(agent.id) }
  updateQueue(agent: Agent, request: SessionUpdateQueueRequest): SessionUpdateQueueValue { return this.promptQueue.updateQueue(agent, request, this.isBusyForImmediateTurn(agent)) }

  private finishIdleAndDrain(agent: Agent, checkCompaction: boolean): void {
    const idle = !this.disposed && !this.isBusyForImmediateTurn(agent)
    const drainUser = idle && this.promptQueue.shouldDrain(agent)
    const drainWake = !this.disposed && !drainUser && this.wakeupQueue.hasPending(agent.id) && !this.isActive(agent) && !this.parkedPrompts.has(agent.id)
    if (checkCompaction) this.checkCompaction(agent, drainUser || drainWake)
    if (drainUser) this.drainNextQueued(agent)
    else if (drainWake) this.drainNextWakeup(agent)
  }
  private afterActivity(agent: Agent, active: ActiveAgyTurn): void {
    if (this.activeTurns.get(agent.id) !== active) return
    this.activeTurns.delete(agent.id)
    this.finishIdleAndDrain(agent, Boolean(active.checkCompaction))
  }

  private drainNextQueued(agent: Agent): void {
    if (this.disposed || this.deps.sessionStore.isChanging(agent.id) || !this.isAgySession(agent)) return
    if (this.isBusyForImmediateTurn(agent) || !this.promptQueue.shouldDrain(agent)) return
    const nextMessage = this.promptQueue.peekNext(agent)
    if (nextMessage === undefined) return
    this.promptQueue.markClaiming(agent.id, nextMessage.id)
    try {
      const onCommitted = () => { this.promptQueue.clearClaiming(agent.id, nextMessage.id); this.promptQueue.removeById(agent, nextMessage.id) }
      const onPreCommitFailure = (e: unknown) => { this.promptQueue.clearClaiming(agent.id, nextMessage.id); this.promptQueue.suppressDrain(agent.id); this.deps.ctx.logger.warn('dsh-agy-acp: failed to dispatch queued prompt', e) }
      void this.launchTurn(agent, new AbortController().signal, (s) => prepareAcpMessage(this.deps.ctx, agent, nextMessage, s), { onCommitted, onPreCommitFailure }).catch(() => {})
    } catch {
      this.promptQueue.clearClaiming(agent.id, nextMessage.id)
      void Promise.resolve(agent.whenIdle?.()).then(() => this.drainNextQueued(agent)).catch(() => {})
    }
  }

  private checkCompaction(agent: Agent, deferStart = false): void {
    if (this.disposed || this.isActive(agent) || this.parkedPrompts.has(agent.id)) return
    const hooks = this.deps.compaction
    const warn = () => this.deps.ctx.logger.warn('dsh-agy-acp: automatic compaction failed')
    try { if (hooks) void Promise.resolve(hooks.noteTurnSettled(agent, deferStart ? { deferStart: true } : undefined)).catch(warn) } catch { warn() }
  }

  private enqueueSubagentWakeup(agent: Agent, message: UserMessage): void {
    if (this.disposed || !this.isAgySession(agent)) return
    this.watchAgent(agent); this.wakeupQueue.noteParentMessage(agent.id, message); this.wakeupQueue.enqueue(agent.id, message); this.drainNextWakeup(agent)
  }
  private drainNextWakeup(agent: Agent): void {
    if (this.disposed || !this.isAgySession(agent) || this.isActive(agent) || this.parkedPrompts.has(agent.id)) return
    if (this.deps.sessionStore.isChanging(agent.id)) { void this.deps.sessionStore.waitForPendingChange?.(agent.id).then(() => this.drainNextWakeup(agent)).catch(() => {}); return }
    if (this.conversations.isRetiring(agent.id)) { void this.conversations.clearRetired(agent.id).then(() => this.drainNextWakeup(agent)).catch(() => {}); return }
    const claimed = this.wakeupQueue.claimBatch(agent.id)
    if (!claimed) return
    const onPreCommitFailure = (e: unknown) => { this.wakeupQueue.requeueClaimed(agent.id, claimed, { countPreCommitRetry: true, retryAfterMs: 50, onRetry: () => this.drainNextWakeup(agent) }); this.deps.ctx.logger.warn('dsh-agy-acp: failed to dispatch subagent wakeup', e) }
    try { void this.launchTurn(agent, new AbortController().signal, (s) => prepareAcpMessage(this.deps.ctx, agent, claimed.message, s), { onCommitted: () => this.wakeupQueue.commitClaimed(agent.id), onPreCommitFailure }).catch(() => {}) }
    catch { this.wakeupQueue.requeueClaimed(agent.id, claimed); void Promise.resolve(agent.whenIdle?.()).then(() => this.drainNextWakeup(agent)).catch(() => {}) }
  }
  watchAgent(agent: Agent): void {
    this.activity.watch(agent, () => {
      if (this.disposed) throw this.busy('ACP driver is closing.')
      if (this.isAgySession(agent) || this.deps.sessionStore.isChanging(agent.id) || this.activeTurns.has(agent.id)) {
        throw this.busy('This session cannot wake the native DSH engine.')
      }
    }, (message) => {
      if (this.disposed || !this.isAgySession(agent) || !isSubagentWakeupMessage(message)) return false
      this.enqueueSubagentWakeup(agent, message)
      return true
    })
  }

  releaseSession(agent: Agent): void {
    const id = agent.id
    this.activity.forget(agent)
    this.streamRevisions.delete(id)
    this.streamAttempts.delete(id)
    this.deps.compaction?.forget?.(id)
    this.promptQueue.releaseSession(id)
    this.wakeupQueue.releaseSession(id)
    clearSubagentsSession(id)
    this.parkedPrompts.abort(id)
    const active = this.activeTurns.get(id)
    if (active) {
      active.cancelCause ??= { kind: 'disposed' }
      active.controller.abort()
    }
    this.conversations.release(id)
  }

  cancelSession(id: string): boolean {
    this.promptQueue.suppressDrain(id)
    const active = this.activeTurns.get(id)
    if (!active) {
      if (!this.parkedPrompts.has(id)) return false
      void this.parkedPrompts.cancelAndDrain(id).catch(() => {
        this.deps.ctx.logger.warn('dsh-agy-acp: could not retire a cancelled parked session')
      })
      return true
    }
    active.cancelCause ??= { kind: 'user' }
    active.controller.abort()
    return true
  }

  private busy(message: string) { return new RemoteError('session/agent-busy', message, { reason: message }) }
  admitPrompt(agent: Agent, request: SessionPromptRequest, signal: AbortSignal, invocation?: RemoteInvocation): Promise<SessionPromptValue> {
    return this.admit(agent, signal, (s) => prepareAcpAdmission(this.deps.ctx, agent, request, s, invocation), request.requestId, request.mode)
  }
  admitMessage(agent: Agent, message: UserMessage, signal: AbortSignal): Promise<SessionPromptValue> {
    return this.admit(agent, signal, (s) => prepareAcpMessage(this.deps.ctx, agent, message, s), undefined, 'queue')
  }

  private async admit(
    agent: Agent, caller: AbortSignal, prepare: (signal: AbortSignal) => Promise<PreparedAdmission>,
    requestId?: SessionPromptRequest['requestId'], mode?: SessionPromptRequest['mode'],
  ): Promise<SessionPromptValue> {
    caller.throwIfAborted()
    if (requestId && (hasAcceptedRequest(agent.session, requestId) || this.promptQueue.hasRequestId(agent, requestId))) {
      return { accepted: true }
    }
    const { sessionStore: store } = this.deps
    this.watchAgent(agent)
    if (this.disposed || store.isChanging(agent.id) || !this.isAgySession(agent)) {
      throw this.busy('Session is not available for a standalone ACP turn.')
    }
    const releaseInFlight = this.promptQueue.trackInFlightRequest(agent.id, requestId)
    try {
      if (this.isBusyForImmediateTurn(agent) || this.promptQueue.hasPending(agent)) {
        // Non-interrupting queue/steer & strict FIFO when inbox already has pending items (e.g. after Stop).
        this.canSteer(agent)
        await this.deps.assertCanRun?.(agent)
        using prepared = await prepare(caller)
        caller.throwIfAborted()
        if (this.disposed || store.isChanging(agent.id) || !this.isAgySession(agent)) throw this.busy('Session is not available for a standalone ACP turn.')
        if (requestId && hasAcceptedRequest(agent.session, requestId)) return { accepted: true }
        if (this.isBusyForImmediateTurn(agent) || this.promptQueue.hasPending(agent)) {
          prepared.commit()
          this.promptQueue.enqueue(agent, prepared.message, mode)
          if (!this.isBusyForImmediateTurn(agent)) this.drainNextQueued(agent)
          return { accepted: true }
        }
        return await this.launchTurn(agent, caller, async () => prepared)
      }
      this.promptQueue.allowDrain(agent.id)
      await this.conversations.clearRetired(agent.id)
      caller.throwIfAborted()
      if (this.disposed || store.isChanging(agent.id) || !this.isAgySession(agent)) throw this.busy('Session is not available for a standalone ACP turn.')
      if (this.isBusyForImmediateTurn(agent) || this.promptQueue.hasPending(agent)) { releaseInFlight(); return this.admit(agent, caller, prepare, requestId, mode) }
      return await this.launchTurn(agent, caller, prepare)
    } finally {
      releaseInFlight()
    }
  }

  private launchTurn(
    agent: Agent, caller: AbortSignal, prepare: (signal: AbortSignal) => Promise<PreparedAdmission>,
    hooks?: { readonly onCommitted?: () => void; readonly onPreCommitFailure?: (error: unknown) => void },
  ): Promise<SessionPromptValue> {
    const { sessionStore: store, ctx } = this.deps
    const active: ActiveAgyTurn = { controller: new AbortController() }
    let committed = false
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
          prepared.commit(); committed = true; hooks?.onCommitted?.(); accept({ accepted: true })
        })
      })
    } catch (error) {
      this.activeTurns.delete(agent.id)
      throw error
    }
    active.done = task.catch((error) => {
      if (!committed && hooks?.onPreCommitFailure) { hooks.onPreCommitFailure(error); active.checkCompaction = true }
      reject(error)
      ctx.logger.warn('dsh-agy-acp: standalone turn failed')
    }).finally(() => this.afterActivity(agent, active))
    return receipt
  }

  /** Execute one admitted turn over ACP, never through the DSH model loop. */
  private async executeTurn(
    agent: Agent, prepared: PreparedAdmission, active: ActiveAgyTurn, signal: AbortSignal, onAccepted: () => void,
  ): Promise<void> {
    const sessionId = String(agent.id)
    const runtime = stateWithTurn(this.deps.ctx, this.deps.sessionStore, agent)
    const session = agent.session as unknown as SessionAppendLike
    const cwd = resolveLiveCwd(this.deps.ctx, agent)
    const turnNumber = this.deps.ctx.agents.turnBoundaryOf(agent.session).lastTurn + 1
    const targetSelection = resolveTargetModelAndEffort(runtime, this.deps.defaultsTracker)

    let acpSessionId: string | undefined
    let stepUsage: StepUsageCursor | undefined
    let cancelUnconfirmed = false
    /** Set when an ACP update could not be persisted: the turn must not keep producing unwritable history. */
    let updateFailure: unknown
    const onUpdateFailure = (error: unknown) => {
      updateFailure ??= error
      if (!this.parkedPrompts.failResumedUpdate(agent.id, error)) this.activeTurns.get(agent.id)?.controller.abort(error)
    }
    const forwardWorkspaceInstructions = this.deps.config.forwardWorkspaceInstructions?.get?.() ?? true
    const promptAssembly = await assembleAcpSystemPrompt(this.deps.ctx, agent, signal)
    const turnPreamble = buildAcpTurnPreamble({
      session: agent.session, turn: turnNumber, cwd, userMessage: prepared.message, promptAssembly, forwardWorkspaceInstructions,
      ...(targetSelection.modelId ? { modelId: targetSelection.modelId } : {}),
      ...(targetSelection.reasoningEffort ? { reasoningEffort: targetSelection.reasoningEffort } : {}),
    })

    const recorder = createAcpTurnRecorder({
      ctx: this.deps.ctx, agent, session, dshSessionId: sessionId, turn: turnNumber, modelId: targetSelection.modelId,
      nextRevision: () => this.nextStreamRevision(sessionId), nextAttempt: () => this.nextStreamAttempt(sessionId),
      brainReader: resolveBrainReader(this.deps.brainReader), getAcpSessionId: () => acpSessionId,
      getStepUsage: () => stepUsage, onFailure: onUpdateFailure,
    })
    recorder.startTurn(prepared.message, turnPreamble)
    onAccepted()

    const startedAt = Date.now()

    try {
      const conversation = await this.conversations.open(agent, cwd, targetSelection, promptAssembly.append, signal)
      const { link, acpSessionId: activeAcpId } = conversation
      acpSessionId = activeAcpId
      const { blocks: acpPrompt, nextSyncedCount } = buildDriverPromptBlocks(agent, {
        userMessageContent: [...prepared.message.content], latestAcpBlocks: prepared.latestAcpBlocks, contextMessages: turnPreamble.contextMessages,
      }, conversation.isFresh, conversation.syncedCount, forwardWorkspaceInstructions)

      // CE-6 fail-closed: an empty prompt is never sent to the agent, and no text is fabricated for it.
      if (acpPrompt.length === 0) {
        throw new Error('dsh-agy-acp: refusing to send an empty ACP prompt (no user input in this turn)')
      }

      recordForwardedPrompt(this.deps.ctx, agent.session, { sectionNames: [...promptAssembly.sectionNames], forwardedContexts: [...promptAssembly.forwardedContexts] })

      let compactAfterRelease = false
      let occupancy: { used: number; size: number } | undefined
      const commitFinalWatermark = async (
        response: Awaited<ReturnType<typeof link.prompt>>, aborted: boolean, phase?: 'parked',
      ) => {
        if (phase === 'parked') {
          // Reconcile ledger and telemetry after the parked turn closes without appending orphan chat rows.
          const usage = parsePromptResponseUsage(response)
          const reconciled = stepUsage?.reconcile(usage)
          if (reconciled?.remainder && (reconciled.remainder.totalTokens ?? 0) > 0) {
            this.deps.ctx.logger.warn(
              `dsh-agy-acp: parked prompt settled with ${reconciled.remainder.totalTokens} unattributed remainder tokens after Turn ${turnNumber} closed`,
            )
          }
          if (usage) recordAcpTurnTelemetry({
            ctx: this.deps.ctx, agent, dshSessionId: sessionId, turn: turnNumber,
            modelId: targetSelection.modelId, steps: recorder.step, usage,
            elapsedMs: Date.now() - startedAt, context: occupancy ?? null,
          })
        }
        await conversation.settle(response, aborted || updateFailure !== undefined, nextSyncedCount)
        if (aborted || updateFailure !== undefined || (response.stopReason !== 'end_turn' && response.stopReason !== 'max_tokens')) return
        const owner = this.activeTurns.get(agent.id)
        if (owner) owner.checkCompaction = true
        else if (this.parkedPrompts.has(agent.id)) compactAfterRelease = true
        else this.checkCompaction(agent)
      }
      stepUsage = createStepUsageCursor(activeAcpId, {
        dataRoot: link.conversationDataRoot, fresh: conversation.isFresh,
        onWarning: (warning) => this.deps.ctx.logger.warn(warning),
      })
      this.deps.compaction?.noteTurnStarted(agent, conversation)
      const promptOutcome = await runPromptWithSoftYield({
        manager: this.parkedPrompts,
        sessionId,
        agent,
        link,
        acpSessionId: activeAcpId,
        acpPrompt,
        turnSignal: signal,
        onUpdateFailure,
        onUpdate: (update) => {
          if (update.sessionUpdate !== 'usage_update') return
          const observed = parseUsageUpdate(update)
          if (!observed) return
          occupancy = observed
          this.deps.compaction?.observeOccupancy(sessionId, observed)
        },
        onParkedFailure: (error) => {
          this.conversations.invalidate(sessionId)
          emitAgentSafe(this.deps.ctx, agent, 'agent/error', { turn: turnNumber, step: 0, error })
        },
        onInvalidated: () => this.conversations.retire(sessionId, activeAcpId),
        onReleased: () => {
          this.finishIdleAndDrain(agent, compactAfterRelease)
        },
        recorder,
        quietMs: this.deps.quietMs,
        onPermission: (req, sig) => bridgeAcpPermission(this.deps.ctx, agent, req, sig, { config: this.deps.config }),
        onFinalSettlement: commitFinalWatermark,
        createResumeRecorder: (nextTurn) => createAcpTurnRecorder({
          ctx: this.deps.ctx, agent, session, dshSessionId: sessionId, turn: nextTurn,
          modelId: targetSelection.modelId, nextRevision: () => this.nextStreamRevision(sessionId),
          nextAttempt: () => this.nextStreamAttempt(sessionId), brainReader: resolveBrainReader(this.deps.brainReader),
          getAcpSessionId: () => activeAcpId,
          getStepUsage: () => stepUsage, onFailure: onUpdateFailure,
        }),
        runResumedTurn: async (resumedAgent, run) => {
          // The old journal has yielded, but native maintenance may not yet have released its lease.
          await active.done
          if (this.disposed || this.isActive(resumedAgent)) throw this.busy('Session is not idle for ACP continuation.')
          const resumedActive: ActiveAgyTurn = { controller: new AbortController() }
          this.activeTurns.set(resumedAgent.id, resumedActive)
          try {
            resumedActive.done = this.activity.run(resumedAgent, async (nativeSig) => {
              const combined = AbortSignal.any([nativeSig, resumedActive.controller.signal])
              await run(combined, () => resumedActive.cancelCause)
            })
            await resumedActive.done
          } finally {
            this.afterActivity(resumedAgent, resumedActive)
          }
        },
      })
      if (promptOutcome.outcome === 'parked') return
      if (promptOutcome.outcome === 'cancel-unconfirmed') {
        cancelUnconfirmed = true
        await this.conversations.retire(sessionId, activeAcpId).catch(() => {
          this.deps.ctx.logger.warn('dsh-agy-acp: failed to delete an unconfirmed ACP binding; reuse remains blocked')
        })
        throw promptOutcome.error
      }
      const { response, sawOutput } = promptOutcome
      updateFailure ??= promptOutcome.updateFailure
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
      await commitFinalWatermark(response, aborted)
    } catch (err) {
      if (!signal.aborted || updateFailure !== undefined) this.conversations.invalidate(sessionId)
      // Cancel triggered by a persistence failure is an error outcome; preserve `updateFailure` as root cause.
      const failure = updateFailure ?? err
      let recorderFailure: unknown
      try {
        recorder.failTurn(failure, {
          aborted: signal.aborted && updateFailure === undefined && !cancelUnconfirmed,
          ...(active.cancelCause ? { cancelCause: active.cancelCause } : {}),
        })
      } catch (tailError: unknown) {
        // The recorder reports its own tail outcome; the turn's cause stays `failure`.
        recorderFailure = tailError
      }
      throw updateFailure ?? recorderFailure ?? err
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.unsubscribeWakeups()
    this.wakeupQueue.dispose()
    this.promptQueue.dispose()
    const active = [...this.activeTurns.values()]
    for (const turn of active) { turn.cancelCause ??= { kind: 'disposed' }; turn.controller.abort() }
    await Promise.allSettled(active.map(turn => turn.done))
    await this.parkedPrompts.disposeAll()
    await this.activity.dispose()
    this.conversations.dispose()
    this.streamRevisions.clear()
    this.streamAttempts.clear()
  }
}
