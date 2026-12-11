var __addDisposableResource = (this && this.__addDisposableResource) || function (env, value, async) {
    if (value !== null && value !== void 0) {
        if (typeof value !== "object" && typeof value !== "function") throw new TypeError("Object expected.");
        var dispose, inner;
        if (async) {
            if (!Symbol.asyncDispose) throw new TypeError("Symbol.asyncDispose is not defined.");
            dispose = value[Symbol.asyncDispose];
        }
        if (dispose === void 0) {
            if (!Symbol.dispose) throw new TypeError("Symbol.dispose is not defined.");
            dispose = value[Symbol.dispose];
            if (async) inner = dispose;
        }
        if (typeof dispose !== "function") throw new TypeError("Object not disposable.");
        if (inner) dispose = function() { try { inner.call(this); } catch (e) { return Promise.reject(e); } };
        env.stack.push({ value: value, dispose: dispose, async: async });
    }
    else if (async) {
        env.stack.push({ async: true });
    }
    return value;
};
var __disposeResources = (this && this.__disposeResources) || (function (SuppressedError) {
    return function (env) {
        function fail(e) {
            env.error = env.hasError ? new SuppressedError(e, env.error, "An error was suppressed during disposal.") : e;
            env.hasError = true;
        }
        var r, s = 0;
        function next() {
            while (r = env.stack.pop()) {
                try {
                    if (!r.async && s === 1) return s = 0, env.stack.push(r), Promise.resolve().then(next);
                    if (r.dispose) {
                        var result = r.dispose.call(r.value);
                        if (r.async) return s |= 2, Promise.resolve(result).then(next, function(e) { fail(e); return next(); });
                    }
                    else s |= 1;
                }
                catch (e) {
                    fail(e);
                }
            }
            if (s === 1) return env.hasError ? Promise.reject(env.error) : Promise.resolve();
            if (env.hasError) throw env.error;
        }
        return next();
    };
})(typeof SuppressedError === "function" ? SuppressedError : function (error, suppressed, message) {
    var e = new Error(message);
    return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
});
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import { AGY_PROVIDER_ID } from '../../shared/constants.js';
import { parsePromptResponseUsage, parseUsageUpdate } from '../acp/turn-helpers.js';
import { assembleAcpSystemPrompt } from '../adapter/trajectory-prompt.js';
import { recordForwardedPrompt } from '../adapter/forwarded-prompt-record.js';
import { bridgeAcpPermission } from '../approval/permission-bridge.js';
import { announceEngineState, stateWithTurn } from '../gate/engine-control.js';
import { hasAcceptedRequest } from './admission-acceptance.js';
import { prepareAcpAdmission, prepareAcpMessage } from './admission.js';
import { StandaloneActivity } from './agent-activity.js';
import { buildDriverPromptBlocks, resolveLiveCwd, resolveTargetModelAndEffort, resolveBrainReader } from './driver-helpers.js';
import { DriverConversations } from './driver-conversations.js';
import { buildAcpTurnPreamble } from './driver-prompt-recording.js';
import { createAcpTurnRecorder } from '../journal/journal.js';
import { emitAgentSafe, recordAcpTurnTelemetry } from '../journal/output.js';
import { AcpEmptyResponseError } from '../journal/turn-tail.js';
import { ParkedPromptManager, runPromptWithSoftYield } from './parked-prompt.js';
import { createStepUsageCursor } from '../journal/step-usage.js';
import { AcpPromptQueue } from './prompt-queue.js';
import { getActiveSubagentsRuntime, subscribeSubagentWakeups } from '../subagents-host.js';
import { AcpWakeupQueue, buildSubagentWakeupMessage, isSubagentWakeupMessage } from './wakeup-queue.js';
export class AcpAgentDriver {
    deps;
    activeTurns = new Map();
    conversations;
    streamRevisions = new Map();
    /** Live attempt counter, monotone within one attached Agent lifecycle and reset with the revisions. */
    streamAttempts = new Map();
    activity;
    parkedPrompts;
    promptQueue;
    wakeupQueue = new AcpWakeupQueue();
    unsubscribeWakeups;
    disposed = false;
    constructor(deps) {
        this.deps = deps;
        this.conversations = new DriverConversations(deps);
        this.activity = new StandaloneActivity(deps.ctx);
        this.promptQueue = new AcpPromptQueue(deps.ctx, deps.steeringProbe);
        this.parkedPrompts = new ParkedPromptManager(deps.ctx, {
            onError: (error) => deps.ctx.logger.warn('dsh-agy-acp: parked prompt failure', error),
            onStopped: (sessionId) => this.promptQueue.suppressDrain(sessionId),
        });
        this.unsubscribeWakeups = subscribeSubagentWakeups((event) => {
            const agentsSvc = deps.ctx.agents;
            const agent = agentsSvc?.get?.(event.parentSessionId);
            if (!agent || !this.isAgySession(agent))
                return;
            this.enqueueSubagentWakeup(agent, buildSubagentWakeupMessage(event));
        });
    }
    nextStreamRevision(id) { const n = (this.streamRevisions.get(id) ?? 0) + 1; this.streamRevisions.set(id, n); return n; }
    nextStreamAttempt(id) { const n = (this.streamAttempts.get(id) ?? 0) + 1; this.streamAttempts.set(id, n); return n; }
    isAgySession(agent) {
        return agent !== undefined && stateWithTurn(this.deps.ctx, this.deps.sessionStore, agent).family === AGY_PROVIDER_ID;
    }
    isActive(agent) { return this.activeTurns.has(agent.id) || agent.status === 'running'; }
    compactionBinding(agent) {
        if (this.disposed || this.isActive(agent) || this.parkedPrompts.has(agent.id)
            || this.conversations.isRetiring(agent.id) || !this.isAgySession(agent)) {
            throw this.busy('Antigravity compaction requires an idle and trusted ACP conversation.');
        }
        return this.conversations.current(agent);
    }
    retireCompactionBinding(agent, acpSessionId) {
        return this.conversations.retire(agent.id, acpSessionId);
    }
    canSteer(agent) { return this.promptQueue.canSteer(agent); }
    isBusyForImmediateTurn(agent) { return this.isActive(agent) || this.parkedPrompts.has(agent.id) || this.conversations.isRetiring(agent.id); }
    updateQueue(agent, request) { return this.promptQueue.updateQueue(agent, request, this.isBusyForImmediateTurn(agent)); }
    finishIdleAndDrain(agent, checkCompaction) {
        const idle = !this.disposed && !this.isBusyForImmediateTurn(agent);
        const drainUser = idle && this.promptQueue.shouldDrain(agent);
        const drainWake = idle && !drainUser && this.wakeupQueue.hasPending(agent.id);
        if (checkCompaction)
            this.checkCompaction(agent, drainUser || drainWake);
        if (drainUser)
            this.drainNextQueued(agent);
        else if (drainWake)
            this.drainNextWakeup(agent);
    }
    afterActivity(agent, active) {
        if (this.activeTurns.get(agent.id) !== active)
            return;
        this.activeTurns.delete(agent.id);
        this.finishIdleAndDrain(agent, Boolean(active.checkCompaction));
    }
    drainNextQueued(agent) {
        if (this.disposed || this.deps.sessionStore.isChanging(agent.id) || !this.isAgySession(agent))
            return;
        if (this.isBusyForImmediateTurn(agent) || !this.promptQueue.shouldDrain(agent))
            return;
        const nextMessage = this.promptQueue.peekNext(agent);
        if (nextMessage === undefined)
            return;
        this.promptQueue.markClaiming(agent.id, nextMessage.id);
        try {
            const onCommitted = () => { this.promptQueue.clearClaiming(agent.id, nextMessage.id); this.promptQueue.removeById(agent, nextMessage.id); };
            const onPreCommitFailure = (e) => { this.promptQueue.clearClaiming(agent.id, nextMessage.id); this.promptQueue.suppressDrain(agent.id); this.deps.ctx.logger.warn('dsh-agy-acp: failed to dispatch queued prompt', e); };
            void this.launchTurn(agent, new AbortController().signal, (s) => prepareAcpMessage(this.deps.ctx, agent, nextMessage, s), { onCommitted, onPreCommitFailure }).catch(() => { });
        }
        catch {
            this.promptQueue.clearClaiming(agent.id, nextMessage.id);
            void Promise.resolve(agent.whenIdle?.()).then(() => this.drainNextQueued(agent)).catch(() => { });
        }
    }
    checkCompaction(agent, deferStart = false) {
        if (this.disposed || this.isActive(agent) || this.parkedPrompts.has(agent.id))
            return;
        const hooks = this.deps.compaction;
        const warn = () => this.deps.ctx.logger.warn('dsh-agy-acp: automatic compaction failed');
        try {
            if (hooks)
                void Promise.resolve(hooks.noteTurnSettled(agent, deferStart ? { deferStart: true } : undefined)).catch(warn);
        }
        catch {
            warn();
        }
    }
    enqueueSubagentWakeup(agent, message) {
        if (this.disposed || this.deps.sessionStore.isChanging(agent.id) || !this.isAgySession(agent))
            return;
        this.wakeupQueue.enqueue(agent.id, message);
        if (!this.isBusyForImmediateTurn(agent))
            this.drainNextWakeup(agent);
    }
    drainNextWakeup(agent) {
        if (this.disposed || this.deps.sessionStore.isChanging(agent.id) || !this.isAgySession(agent) || this.isBusyForImmediateTurn(agent))
            return;
        const batch = this.wakeupQueue.takeBatch(agent.id);
        if (!batch)
            return;
        const done = () => { this.wakeupQueue.clearClaiming(agent.id); };
        try {
            void this.launchTurn(agent, new AbortController().signal, (s) => prepareAcpMessage(this.deps.ctx, agent, batch, s), {
                onCommitted: done,
                onPreCommitFailure: (e) => { done(); this.deps.ctx.logger.warn('dsh-agy-acp: failed to dispatch subagent wakeup', e); },
            }).catch(() => { });
        }
        catch {
            done();
        }
    }
    watchAgent(agent) {
        this.activity.watch(agent, () => {
            if (this.disposed)
                throw this.busy('ACP driver is closing.');
            if (this.isAgySession(agent) || this.deps.sessionStore.isChanging(agent.id) || this.activeTurns.has(agent.id)) {
                throw this.busy('This session cannot wake the native DSH engine.');
            }
        }, (message) => {
            if (this.disposed || !this.isAgySession(agent) || !isSubagentWakeupMessage(message))
                return false;
            this.enqueueSubagentWakeup(agent, message);
            return true;
        });
    }
    releaseSession(agent) {
        const id = agent.id;
        this.activity.forget(agent);
        this.streamRevisions.delete(id);
        this.streamAttempts.delete(id);
        this.deps.compaction?.forget?.(id);
        this.promptQueue.releaseSession(id);
        this.wakeupQueue.releaseSession(id);
        getActiveSubagentsRuntime()?.clearSession(id);
        this.parkedPrompts.abort(id);
        const active = this.activeTurns.get(id);
        if (active) {
            active.cancelCause ??= { kind: 'disposed' };
            active.controller.abort();
        }
        this.conversations.release(id);
    }
    cancelSession(id) {
        this.promptQueue.suppressDrain(id);
        const active = this.activeTurns.get(id);
        if (!active) {
            if (!this.parkedPrompts.has(id))
                return false;
            void this.parkedPrompts.cancelAndDrain(id).catch(() => {
                this.deps.ctx.logger.warn('dsh-agy-acp: could not retire a cancelled parked session');
            });
            return true;
        }
        active.cancelCause ??= { kind: 'user' };
        active.controller.abort();
        return true;
    }
    busy(message) { return new RemoteError('session/agent-busy', message, { reason: message }); }
    admitPrompt(agent, request, signal, invocation) {
        return this.admit(agent, signal, (s) => prepareAcpAdmission(this.deps.ctx, agent, request, s, invocation), request.requestId, request.mode);
    }
    admitMessage(agent, message, signal) {
        return this.admit(agent, signal, (s) => prepareAcpMessage(this.deps.ctx, agent, message, s), undefined, 'queue');
    }
    async admit(agent, caller, prepare, requestId, mode) {
        caller.throwIfAborted();
        if (requestId && (hasAcceptedRequest(agent.session, requestId) || this.promptQueue.hasRequestId(agent, requestId))) {
            return { accepted: true };
        }
        const { sessionStore: store } = this.deps;
        this.watchAgent(agent);
        if (this.disposed || store.isChanging(agent.id) || !this.isAgySession(agent)) {
            throw this.busy('Session is not available for a standalone ACP turn.');
        }
        const releaseInFlight = this.promptQueue.trackInFlightRequest(agent.id, requestId);
        try {
            if (this.isBusyForImmediateTurn(agent) || this.promptQueue.hasPending(agent)) {
                const env_1 = { stack: [], error: void 0, hasError: false };
                try {
                    // Non-interrupting queue/steer & strict FIFO when inbox already has pending items (e.g. after Stop).
                    this.canSteer(agent);
                    await this.deps.assertCanRun?.(agent);
                    const prepared = __addDisposableResource(env_1, await prepare(caller), false);
                    caller.throwIfAborted();
                    if (this.disposed || store.isChanging(agent.id) || !this.isAgySession(agent))
                        throw this.busy('Session is not available for a standalone ACP turn.');
                    if (requestId && hasAcceptedRequest(agent.session, requestId))
                        return { accepted: true };
                    if (this.isBusyForImmediateTurn(agent) || this.promptQueue.hasPending(agent)) {
                        prepared.commit();
                        this.promptQueue.enqueue(agent, prepared.message, mode);
                        if (!this.isBusyForImmediateTurn(agent))
                            this.drainNextQueued(agent);
                        return { accepted: true };
                    }
                    return await this.launchTurn(agent, caller, async () => prepared);
                }
                catch (e_1) {
                    env_1.error = e_1;
                    env_1.hasError = true;
                }
                finally {
                    __disposeResources(env_1);
                }
            }
            this.promptQueue.allowDrain(agent.id);
            await this.conversations.clearRetired(agent.id);
            caller.throwIfAborted();
            if (this.disposed || store.isChanging(agent.id) || !this.isAgySession(agent))
                throw this.busy('Session is not available for a standalone ACP turn.');
            if (this.isBusyForImmediateTurn(agent) || this.promptQueue.hasPending(agent)) {
                releaseInFlight();
                return this.admit(agent, caller, prepare, requestId, mode);
            }
            return await this.launchTurn(agent, caller, prepare);
        }
        finally {
            releaseInFlight();
        }
    }
    launchTurn(agent, caller, prepare, hooks) {
        const { sessionStore: store, ctx } = this.deps;
        const active = { controller: new AbortController() };
        let committed = false;
        let accept;
        let reject;
        const receipt = new Promise((resolve, fail) => { accept = resolve; reject = fail; });
        this.activeTurns.set(agent.id, active);
        let task;
        try {
            task = this.activity.run(agent, async (nativeSignal) => {
                const env_2 = { stack: [], error: void 0, hasError: false };
                try {
                    const turnSignal = AbortSignal.any([nativeSignal, active.controller.signal]);
                    const admissionSignal = AbortSignal.any([caller, turnSignal]);
                    await this.deps.assertCanRun?.(agent);
                    const prepared = __addDisposableResource(env_2, await prepare(admissionSignal), false);
                    admissionSignal.throwIfAborted();
                    const state = stateWithTurn(ctx, store, agent);
                    if (state.family !== AGY_PROVIDER_ID)
                        throw this.busy('The session is not routed to ACP.');
                    const locked = { ...state, turnStarted: true };
                    if (!state.turnStarted) {
                        await store.saveEngine(agent.session, locked);
                        announceEngineState(ctx, agent, locked);
                    }
                    await this.executeTurn(agent, prepared, active, turnSignal, () => {
                        prepared.commit();
                        committed = true;
                        hooks?.onCommitted?.();
                        accept({ accepted: true });
                    });
                }
                catch (e_2) {
                    env_2.error = e_2;
                    env_2.hasError = true;
                }
                finally {
                    __disposeResources(env_2);
                }
            });
        }
        catch (error) {
            this.activeTurns.delete(agent.id);
            throw error;
        }
        active.done = task.catch((error) => {
            if (!committed && hooks?.onPreCommitFailure) {
                hooks.onPreCommitFailure(error);
                active.checkCompaction = true;
            }
            reject(error);
            ctx.logger.warn('dsh-agy-acp: standalone turn failed');
        }).finally(() => this.afterActivity(agent, active));
        return receipt;
    }
    /** Execute one admitted turn over ACP, never through the DSH model loop. */
    async executeTurn(agent, prepared, active, signal, onAccepted) {
        const sessionId = String(agent.id);
        const runtime = stateWithTurn(this.deps.ctx, this.deps.sessionStore, agent);
        const session = agent.session;
        const cwd = resolveLiveCwd(this.deps.ctx, agent);
        const turnNumber = this.deps.ctx.agents.turnBoundaryOf(agent.session).lastTurn + 1;
        const targetSelection = resolveTargetModelAndEffort(runtime, this.deps.defaultsTracker);
        let acpSessionId;
        let stepUsage;
        let cancelUnconfirmed = false;
        /** Set when an ACP update could not be persisted: the turn must not keep producing unwritable history. */
        let updateFailure;
        const onUpdateFailure = (error) => {
            updateFailure ??= error;
            if (!this.parkedPrompts.failResumedUpdate(agent.id, error))
                this.activeTurns.get(agent.id)?.controller.abort(error);
        };
        const forwardWorkspaceInstructions = this.deps.config.forwardWorkspaceInstructions?.get?.() ?? true;
        const promptAssembly = await assembleAcpSystemPrompt(this.deps.ctx, agent, signal);
        const turnPreamble = buildAcpTurnPreamble({
            session: agent.session, turn: turnNumber, cwd, userMessage: prepared.message, promptAssembly, forwardWorkspaceInstructions,
            ...(targetSelection.modelId ? { modelId: targetSelection.modelId } : {}),
            ...(targetSelection.reasoningEffort ? { reasoningEffort: targetSelection.reasoningEffort } : {}),
        });
        const recorder = createAcpTurnRecorder({
            ctx: this.deps.ctx, agent, session, dshSessionId: sessionId, turn: turnNumber, modelId: targetSelection.modelId,
            nextRevision: () => this.nextStreamRevision(sessionId), nextAttempt: () => this.nextStreamAttempt(sessionId),
            brainReader: resolveBrainReader(this.deps.brainReader), getAcpSessionId: () => acpSessionId,
            getStepUsage: () => stepUsage, onFailure: onUpdateFailure,
        });
        recorder.startTurn(prepared.message, turnPreamble);
        onAccepted();
        const startedAt = Date.now();
        try {
            const conversation = await this.conversations.open(agent, cwd, targetSelection, promptAssembly.append, signal);
            const { link, acpSessionId: activeAcpId } = conversation;
            acpSessionId = activeAcpId;
            const { blocks: acpPrompt, nextSyncedCount } = buildDriverPromptBlocks(agent, {
                userMessageContent: [...prepared.message.content], latestAcpBlocks: prepared.latestAcpBlocks, contextMessages: turnPreamble.contextMessages,
            }, conversation.isFresh, conversation.syncedCount, forwardWorkspaceInstructions);
            // CE-6 fail-closed: an empty prompt is never sent to the agent, and no text is fabricated for it.
            if (acpPrompt.length === 0) {
                throw new Error('dsh-agy-acp: refusing to send an empty ACP prompt (no user input in this turn)');
            }
            recordForwardedPrompt(this.deps.ctx, agent.session, { sectionNames: [...promptAssembly.sectionNames], forwardedContexts: [...promptAssembly.forwardedContexts] });
            let compactAfterRelease = false;
            let occupancy;
            const commitFinalWatermark = async (response, aborted, phase) => {
                if (phase === 'parked') {
                    // Reconcile ledger and telemetry after the parked turn closes without appending orphan chat rows.
                    const usage = parsePromptResponseUsage(response);
                    const reconciled = stepUsage?.reconcile(usage);
                    if (reconciled?.remainder && (reconciled.remainder.totalTokens ?? 0) > 0) {
                        this.deps.ctx.logger.warn(`dsh-agy-acp: parked prompt settled with ${reconciled.remainder.totalTokens} unattributed remainder tokens after Turn ${turnNumber} closed`);
                    }
                    if (usage)
                        recordAcpTurnTelemetry({
                            ctx: this.deps.ctx, agent, dshSessionId: sessionId, turn: turnNumber,
                            modelId: targetSelection.modelId, steps: recorder.step, usage,
                            elapsedMs: Date.now() - startedAt, context: occupancy ?? null,
                        });
                }
                await conversation.settle(response, aborted || updateFailure !== undefined, nextSyncedCount);
                if (aborted || updateFailure !== undefined || (response.stopReason !== 'end_turn' && response.stopReason !== 'max_tokens'))
                    return;
                const owner = this.activeTurns.get(agent.id);
                if (owner)
                    owner.checkCompaction = true;
                else if (this.parkedPrompts.has(agent.id))
                    compactAfterRelease = true;
                else
                    this.checkCompaction(agent);
            };
            stepUsage = createStepUsageCursor(activeAcpId, {
                dataRoot: link.conversationDataRoot, fresh: conversation.isFresh,
                onWarning: (warning) => this.deps.ctx.logger.warn(warning),
            });
            this.deps.compaction?.noteTurnStarted(agent, conversation);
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
                    if (update.sessionUpdate !== 'usage_update')
                        return;
                    const observed = parseUsageUpdate(update);
                    if (!observed)
                        return;
                    occupancy = observed;
                    this.deps.compaction?.observeOccupancy(sessionId, observed);
                },
                onParkedFailure: (error) => {
                    this.conversations.invalidate(sessionId);
                    emitAgentSafe(this.deps.ctx, agent, 'agent/error', { turn: turnNumber, step: 0, error });
                },
                onInvalidated: () => this.conversations.retire(sessionId, activeAcpId),
                onReleased: () => {
                    this.finishIdleAndDrain(agent, compactAfterRelease);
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
                    await active.done;
                    if (this.disposed || this.isActive(resumedAgent))
                        throw this.busy('Session is not idle for ACP continuation.');
                    const resumedActive = { controller: new AbortController() };
                    this.activeTurns.set(resumedAgent.id, resumedActive);
                    try {
                        resumedActive.done = this.activity.run(resumedAgent, async (nativeSig) => {
                            const combined = AbortSignal.any([nativeSig, resumedActive.controller.signal]);
                            await run(combined, () => resumedActive.cancelCause);
                        });
                        await resumedActive.done;
                    }
                    finally {
                        this.afterActivity(resumedAgent, resumedActive);
                    }
                },
            });
            if (promptOutcome.outcome === 'parked')
                return;
            if (promptOutcome.outcome === 'cancel-unconfirmed') {
                cancelUnconfirmed = true;
                await this.conversations.retire(sessionId, activeAcpId).catch(() => {
                    this.deps.ctx.logger.warn('dsh-agy-acp: failed to delete an unconfirmed ACP binding; reuse remains blocked');
                });
                throw promptOutcome.error;
            }
            const { response, sawOutput } = promptOutcome;
            updateFailure ??= promptOutcome.updateFailure;
            if (updateFailure !== undefined)
                throw updateFailure;
            const aborted = signal.aborted || response.stopReason === 'cancelled';
            if (!aborted && response.stopReason === 'end_turn' && !sawOutput) {
                throw new AcpEmptyResponseError(link.getDiagnosticSummary?.());
            }
            const cancelCause = signal.aborted
                ? (active.cancelCause ?? { kind: 'user' })
                : response.stopReason === 'cancelled'
                    ? { kind: 'hook', reason: 'acp:peer-cancelled' }
                    : undefined;
            recorder.completeTurn(response, { aborted, startedAt, ...(cancelCause ? { cancelCause } : {}) });
            await commitFinalWatermark(response, aborted);
        }
        catch (err) {
            if (!signal.aborted || updateFailure !== undefined)
                this.conversations.invalidate(sessionId);
            // Cancel triggered by a persistence failure is an error outcome; preserve `updateFailure` as root cause.
            const failure = updateFailure ?? err;
            let recorderFailure;
            try {
                recorder.failTurn(failure, {
                    aborted: signal.aborted && updateFailure === undefined && !cancelUnconfirmed,
                    ...(active.cancelCause ? { cancelCause: active.cancelCause } : {}),
                });
            }
            catch (tailError) {
                // The recorder reports its own tail outcome; the turn's cause stays `failure`.
                recorderFailure = tailError;
            }
            throw updateFailure ?? recorderFailure ?? err;
        }
    }
    async dispose() {
        this.disposed = true;
        this.unsubscribeWakeups();
        this.wakeupQueue.dispose();
        this.promptQueue.dispose();
        const active = [...this.activeTurns.values()];
        for (const turn of active) {
            turn.cancelCause ??= { kind: 'disposed' };
            turn.controller.abort();
        }
        await Promise.allSettled(active.map(turn => turn.done));
        await this.parkedPrompts.disposeAll();
        await this.activity.dispose();
        this.conversations.dispose();
        this.streamRevisions.clear();
        this.streamAttempts.clear();
    }
}
//# sourceMappingURL=acp-agent-driver.js.map