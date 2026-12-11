/**
 * Per-request pieces of the parked ACP prompt: shared types, cancellation error,
 * and the single-prompt runner that decides when to soft-yield.
 *
 * The manager (`parked-prompt.ts`) owns the parked lifecycle across prompts; this
 * module owns one request's measured quiet windows and ACP-first cancel protocol.
 *
 * @module host/driver/parked-request
 */
import { AcpCancelUnconfirmedError, DEFAULT_CANCEL_ACK_MS } from '../acp/cancel-error.js';
import { extractContentText } from '../acp/turn-helpers.js';
import { YieldPolicy, YIELD_QUIET_WITH_TEXT_MS } from '../journal/yield-policy.js';
/** Legacy single-window default (the with-text window); kept for importers. */
export const DEFAULT_SOFT_YIELD_MS = YIELD_QUIET_WITH_TEXT_MS;
/** How often a policy may re-check progress that changed without a new frame. */
export const DEFAULT_PROGRESS_POLL_MS = 250;
/** Frames that prove AGY resumed real work (text, thought, or a tool call). */
export function isSubstantiveResumeUpdate(update) {
    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update')
        return true;
    if (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk') {
        return extractContentText(update.content).length > 0;
    }
    return false;
}
function readYieldObservation(recorder) {
    const reader = recorder;
    if (typeof reader.yieldObservation === 'function') {
        try {
            return reader.yieldObservation();
        }
        catch { /* fall through to the conservative view */ }
    }
    // Compatibility with the older recorder surface: a text-bearing, call-free turn
    // only. The no-text 8s trigger requires the journal's observation.
    const canYield = recorder.canSoftYield?.() === true;
    return {
        turnOpen: canYield,
        settledInvokeSubagent: canYield,
        visibleText: canYield,
        openCalls: 0,
        pendingCalls: 0,
    };
}
/**
 * Run one ACP prompt, soft-yield it once the measured quiet window elapses, and
 * report a cancellation the peer never confirmed as `cancel-unconfirmed`.
 */
export async function runPromptWithSoftYield(params) {
    params.turnSignal.throwIfAborted();
    const manager = params.manager;
    const promptController = new AbortController();
    const quietWithText = params.quietMs?.withText ?? params.softYieldMs;
    const quietWithoutText = params.quietMs?.withoutText;
    const ackTimeoutMs = params.cancelAckTimeoutMs ?? DEFAULT_CANCEL_ACK_MS;
    let sawOutput = false;
    let updateFailure;
    let parked = false;
    let cancelDispatched = false;
    let ackTimer;
    let pollTimer;
    let promptPromise;
    let unregister;
    let resolveParked;
    let resolveUnconfirmed;
    const parkedSignal = new Promise((resolve) => {
        resolveParked = () => { resolve({ kind: 'parked' }); };
    });
    const unconfirmedSignal = new Promise((resolve) => {
        resolveUnconfirmed = (error) => { resolve({ kind: 'cancel-unconfirmed', error }); };
    });
    const stopTimers = () => {
        if (ackTimer !== undefined) {
            clearTimeout(ackTimer);
            ackTimer = undefined;
        }
        if (pollTimer !== undefined) {
            clearInterval(pollTimer);
            pollTimer = undefined;
        }
    };
    /** ACP-first cancellation: one wire notification, then wait for the peer. */
    const dispatchCancel = () => {
        if (cancelDispatched)
            return;
        cancelDispatched = true;
        void params.link.cancel(params.acpSessionId).catch(() => { });
        ackTimer = setTimeout(() => {
            ackTimer = undefined;
            // Settle the scheduler first: only the invalidation path may abort the SDK request.
            resolveUnconfirmed(new AcpCancelUnconfirmedError(params.sessionId, params.acpSessionId, 'timeout'));
        }, ackTimeoutMs);
        ackTimer.unref?.();
    };
    const park = (observation) => {
        if (parked || updateFailure !== undefined || params.turnSignal.aborted)
            return false;
        if (!params.recorder.softYieldTurn?.())
            return false;
        parked = true;
        policy.stop();
        params.turnSignal.removeEventListener('abort', onTurnAbort);
        const entry = {
            sessionId: params.sessionId,
            agent: params.agent,
            acpSessionId: params.acpSessionId,
            link: params.link,
            promptController,
            promptPromise,
            unregister,
            onFinalSettlement: params.onFinalSettlement,
            onParkedFailure: params.onParkedFailure,
            createResumeRecorder: params.createResumeRecorder,
            runResumedTurn: params.runResumedTurn,
            ...(params.onInvalidated === undefined ? {} : { onInvalidated: params.onInvalidated }),
            ...(params.onReleased === undefined ? {} : { onReleased: params.onReleased }),
            ...(observation.subagentRole === undefined ? {} : { role: observation.subagentRole }),
            parkedAt: Date.now(),
            bufferedUpdates: [],
            phase: 'parked',
            cancelDispatched: false,
        };
        entry.waitJob = manager.createWaitJob(params.sessionId, observation.subagentRole);
        manager.park(entry);
        resolveParked();
        return true;
    };
    const policy = new YieldPolicy({
        observe: () => readYieldObservation(params.recorder),
        onYield: park,
        onError: (error) => {
            updateFailure ??= error;
            policy.stop();
            try {
                params.onUpdateFailure(error);
            }
            catch { /* caller callback must not break us */ }
            dispatchCancel();
        },
        ...(quietWithText === undefined ? {} : { quietWithTextMs: quietWithText }),
        ...(quietWithoutText === undefined ? {} : { quietWithoutTextMs: quietWithoutText }),
    });
    const onTurnAbort = () => { dispatchCancel(); };
    if (params.turnSignal.aborted)
        onTurnAbort();
    else
        params.turnSignal.addEventListener('abort', onTurnAbort, { once: true });
    unregister = params.link.registerSession(params.acpSessionId, {
        onUpdate: (update) => {
            if (params.onUpdate !== undefined) {
                try {
                    params.onUpdate(update);
                }
                catch { /* observation only */ }
            }
            if (parked) {
                manager.dispatchResumedUpdate(params.sessionId, update);
                return;
            }
            if (isSubstantiveResumeUpdate(update))
                sawOutput = true;
            try {
                params.recorder.handleUpdate(update);
            }
            catch (error) {
                updateFailure ??= error;
                policy.stop();
                try {
                    params.onUpdateFailure(error);
                }
                catch { /* already failing */ }
                dispatchCancel();
                return;
            }
            if (updateFailure !== undefined)
                return;
            policy.noteFrame();
        },
        onPermission: (request, signal) => {
            if (parked) {
                manager.ensureResumed(params.sessionId);
                return params.onPermission(request, AbortSignal.any([signal, promptController.signal]));
            }
            return params.onPermission(request, AbortSignal.any([signal, params.turnSignal]));
        },
    });
    promptPromise = params.link.prompt(params.acpSessionId, params.acpPrompt, promptController.signal);
    const pollMs = params.progressPollMs ?? DEFAULT_PROGRESS_POLL_MS;
    if (pollMs > 0) {
        pollTimer = setInterval(() => { if (!parked)
            policy.refresh(); }, pollMs);
        pollTimer.unref?.();
    }
    const raced = await Promise.race([
        promptPromise.then((response) => ({ kind: 'settled', response }), (error) => ({ kind: 'rejected', error })),
        parkedSignal,
        unconfirmedSignal,
    ]);
    stopTimers();
    policy.stop();
    if (raced.kind === 'parked')
        return { outcome: 'parked' };
    params.turnSignal.removeEventListener('abort', onTurnAbort);
    unregister();
    if (raced.kind === 'settled') {
        return { outcome: 'settled', response: raced.response, sawOutput, updateFailure };
    }
    if (raced.kind === 'rejected') {
        // A dropped connection after we asked to cancel is not peer confirmation.
        if (cancelDispatched && params.link.closed) {
            try {
                promptController.abort();
            }
            catch { /* already aborted */ }
            return {
                outcome: 'cancel-unconfirmed',
                error: new AcpCancelUnconfirmedError(params.sessionId, params.acpSessionId, 'link-closed', { cause: raced.error }),
            };
        }
        throw updateFailure ?? raced.error;
    }
    try {
        await params.onInvalidated?.(raced.error);
    }
    catch { /* admission retries the durable fence */ }
    promptController.abort();
    return { outcome: 'cancel-unconfirmed', error: raced.error };
}
//# sourceMappingURL=parked-request.js.map