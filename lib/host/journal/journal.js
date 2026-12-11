/** Native DSH V4 turn recorder: ACP updates -> canonical assistant/tool/step/turn events. */
import { brandString } from '@deepseek-ai/dsh-brand';
import { createAssistantMessage, } from '@deepseek-ai/dsh-llm';
import { SessionSeq } from '@deepseek-ai/dsh-session';
import { AGY_PROVIDER_ID } from '../../shared/constants.js';
import { resolveAgyToolIdentity } from './tool-identity.js';
import { agySubagentRole, AGY_WIRE_TOOL } from '../../shared/agy-tools.js';
import { normalizeAcpUpdate, todoFromTool } from '../adapter/acp-updates.js';
import { applyToolUpdate, createToolState } from '../acp/tool-mapper.js';
import { createFallbackToolState, isSubagentOrSwarmTool } from '../acp/turn-helpers.js';
import { recordAgyContextUsage } from '../telemetry/projection.js';
import { buildAcpToolResultPayload, emitAgentSafe, turnUsageFromParsed } from './output.js';
import { abandonFailedTail as abandonFailedTailPolicy, closeFailedTail, createAppender, hasUnresolvedCall, markTurnLeftOpen, } from './append.js';
import { isTerminalStatus } from './recorder-types.js';
import { AcpStreamAttempt } from './stream-attempt.js';
import { createAcpTurnTail } from './turn-tail.js';
const ACP_TOOL_FAILED = 'ACP_TOOL_FAILED';
/** Fallback attempt numbering when the caller passes no allocator: unique per process. */
let fallbackAttempts = 0;
/** Build the one recorder that turns ACP updates into native DSH V4 session events. */
export function createAcpTurnRecorder(options) {
    const { ctx, agent, session, dshSessionId, turn } = options;
    const firstStep = options.firstStep ?? 1;
    const source = { provider: AGY_PROVIDER_ID, model: options.modelId ?? AGY_PROVIDER_ID };
    const calls = new Map();
    /** Calls advertised by the current step whose result has not committed yet. */
    const openCalls = new Set();
    /** Calls declared but not advertised yet: they belong to the current or next step's one message. */
    let pending = [];
    /** Text or reasoning deltas for the next step; the current step's one message already committed. */
    let buffered = [];
    let step = firstStep;
    let stepOpen = false;
    let attempt = null;
    /** Assistant messages that settled a model round (empty accounting-only ones do not count). */
    let modelSteps = 0;
    let started = false;
    let ended = false;
    /** The finish tail owns step closure from here on; nothing may open a step behind it. */
    let finishing = false;
    const appender = createAppender(session);
    /** Whether `turn/start` itself committed (a turn/end is legal only when it did). */
    let turnCommitted = false;
    let turnStartedAt = Date.now();
    let latestContext = null;
    const takeStepUsage = () => options.getStepUsage?.()?.takeStep();
    let settledInvokeSubagent = false;
    let subagentRole;
    let visibleText = false;
    const toolFlushMs = options.toolCallFlushMs ?? 25;
    let toolFlushTimer;
    const clearToolFlushTimer = () => {
        if (toolFlushTimer !== undefined) {
            clearTimeout(toolFlushTimer);
            toolFlushTimer = undefined;
        }
    };
    const appendEvent = appender.append;
    const commitSurface = (type, data) => SessionSeq(appendEvent(type, data, 'append').seq);
    /** `assistant/attempt` is log-only and must not carry surface metadata. */
    const commitAttempt = (data) => SessionSeq(appendEvent('assistant/attempt', data).seq);
    const emitAgentError = (error) => {
        emitAgentSafe(ctx, agent, 'agent/error', { turn, step, error });
    };
    const startAttempt = () => {
        const attemptNumber = options.nextAttempt ? options.nextAttempt() : ++fallbackAttempts;
        const next = new AcpStreamAttempt(dshSessionId, attemptNumber, options.nextRevision, turn, step, (frame) => {
            emitAgentSafe(ctx, agent, 'agent/assistant-stream', { frame });
        });
        attempt = next;
        next.start();
    };
    const openStep = () => {
        appendEvent('step/start', { turn, step });
        stepOpen = true;
    };
    const openNextStep = () => {
        step += 1;
        openStep();
        startAttempt();
    };
    /** ACP content always belongs to some step; open the next one when none is open. */
    const ensureStep = () => {
        if (!stepOpen)
            openNextStep();
    };
    /**
     * Commit the current step's one assistant message, advertising every pending call.
     * `messageUsage` is the live zero placeholder, or the turn's accounting usage when
     * this final batch is the message that carries it.
     */
    const commitBatch = (messageUsage) => {
        clearToolFlushTimer();
        const target = attempt;
        if (target === null || pending.length === 0)
            return;
        const batch = pending;
        const advertised = batch.map((call) => {
            const { name, args } = resolveAgyToolIdentity(call.state);
            return {
                call,
                block: target.pushToolCall({
                    callId: brandString(call.state.acpToolCallId),
                    name,
                    arguments: JSON.stringify(args),
                }),
            };
        });
        const blocks = target.blocks();
        const payload = {
            turn,
            step,
            message: createAssistantMessage({ content: blocks, source }),
            stream: target.stream(),
            ...(messageUsage === undefined ? {} : { usage: messageUsage }),
        };
        try {
            target.settle('assistant/message', () => commitSurface('assistant/message', payload));
        }
        finally {
            attempt = null;
        }
        if (blocks.length > 0)
            modelSteps += 1;
        // The batch is durable only now: an append failure above leaves every call
        // unadvertised and still pending, so no durable tool/call can outlive a result.
        pending = [];
        for (const { call, block } of advertised) {
            call.advertised = block;
            call.advertisedStep = step;
        }
        for (const { call, block } of advertised) {
            appendEvent('tool/call', {
                turn,
                step,
                callId: block.callId,
                name: block.name,
                arguments: block.arguments,
            });
            call.emitted = true;
            openCalls.add(call.state.acpToolCallId);
            const liveAcpSessionId = options.getAcpSessionId?.();
            if (options.brainReader !== undefined && liveAcpSessionId !== undefined && isSubagentOrSwarmTool(call.state)) {
                options.brainReader.recordToolUpdate({ dshSessionId, acpSessionId: liveAcpSessionId, state: call.state, meta: { toolName: call.state.name } });
            }
        }
    };
    /**
     * Commit the current attempt as the step's one assistant message. An empty content
     * array is intentional: DSH records a round that produced no visible block (for
     * example a max-tokens settlement, or the turn's accounting-only final message).
     */
    const commitAttemptMessage = (messageUsage, interrupted) => {
        const target = attempt;
        if (target === null)
            return;
        const content = interrupted ? target.interruptedBlocks() : target.blocks();
        const payload = {
            turn,
            step,
            message: createAssistantMessage({ content, source }),
            ...(interrupted ? { interrupted: true } : {}),
            stream: target.stream(),
            ...(messageUsage === undefined ? {} : { usage: messageUsage }),
        };
        try {
            target.settle('assistant/message', () => commitSurface('assistant/message', payload));
        }
        finally {
            attempt = null;
        }
        if (content.length > 0)
            modelSteps += 1;
    };
    /** Settle the open attempt that has no visible block with native log-only semantics. */
    const settleLogOnlyAttempt = () => {
        const target = attempt;
        if (target === null)
            return;
        if (target.chunkCount === 0) {
            target.abandon();
            attempt = null;
            return;
        }
        const stream = target.stream();
        try {
            target.settle('assistant/attempt', () => commitAttempt({ turn, step, stream }));
        }
        finally {
            attempt = null;
        }
    };
    /** Record one tool result exactly once; `failure` forces an explicit failed settlement. */
    const settleCall = (call, failure) => {
        if (call.settled)
            return;
        const advertised = call.advertised;
        if (advertised === undefined || call.emitted !== true || call.advertisedStep !== step)
            return;
        const state = call.state;
        if (failure !== undefined)
            state.status = 'failed';
        const result = buildAcpToolResultPayload(state, advertised.callId, failure, ACP_TOOL_FAILED);
        // Durable first: the call counts as settled only after its result committed, so a
        // failed append leaves it open for the step/turn end path to settle explicitly.
        appendEvent('tool/result', {
            turn,
            step,
            message: result.payload.message,
            ...(result.payload.error === undefined ? {} : { error: result.payload.error }),
            meta: result.payload.meta,
        }, 'append');
        call.settled = true;
        openCalls.delete(state.acpToolCallId);
        const acpSessionId = options.getAcpSessionId?.();
        if (advertised.name === AGY_WIRE_TOOL.subagent && state.status === 'completed' && failure === undefined) {
            settledInvokeSubagent = true;
            subagentRole = agySubagentRole(state.rawInput);
        }
        if (options.brainReader !== undefined && acpSessionId !== undefined && isSubagentOrSwarmTool(state)) {
            options.brainReader.recordToolUpdate({ dshSessionId, acpSessionId, state, meta: result.presentation });
        }
        const todoEv = todoFromTool(advertised.name, state.rawInput);
        if (todoEv)
            appendEvent('todo/write', todoEv);
        maybeCloseStep();
    };
    /** Settle every call this step advertised but never reported, as an explicit failure. */
    const settleUnsettled = (failure) => {
        for (const id of [...openCalls]) {
            const call = calls.get(id);
            if (call !== undefined)
                settleCall(call, isTerminalStatus(call.state.status) ? undefined : failure);
        }
    };
    /** Close the open step; every call it advertised is already resolved by construction. */
    const closeStep = () => {
        if (!stepOpen)
            return;
        if (attempt !== null) {
            attempt.abandon();
            attempt = null;
        }
        appendEvent('step/end', { turn, step });
        stepOpen = false;
    };
    /** Replay queued deltas into the freshly opened step's attempt. */
    const pushBuffered = () => {
        const queued = buffered;
        buffered = [];
        for (const delta of queued) {
            if (attempt === null) {
                buffered.push(delta);
                continue;
            }
            if (delta.kind === 'reasoning')
                attempt.pushThought(delta.text);
            else
                attempt.pushText(delta.text);
        }
    };
    /** Settle every advertised call whose terminal state arrived while it waited for a step. */
    const settleTerminalCalls = () => {
        for (const id of [...openCalls]) {
            const call = calls.get(id);
            if (call !== undefined && isTerminalStatus(call.state.status))
                settleCall(call);
        }
    };
    /** Close the finished step. Only material already received can open the next one. */
    const maybeCloseStep = () => {
        if (finishing || !stepOpen || attempt !== null || openCalls.size > 0)
            return;
        closeStep();
        if (buffered.length === 0 && pending.length === 0)
            return;
        openNextStep();
        if (buffered.length > 0)
            pushBuffered();
        if (pending.length > 0)
            commitBatch(takeStepUsage());
        settleTerminalCalls();
    };
    const failedTailInput = () => ({
        failure: appender.failure,
        turnCommitted,
        stepOpen,
        unresolvedCall: hasUnresolvedCall(calls.values()),
    });
    const failedTailOps = {
        turn,
        get step() { return step; },
        session,
        appendEvent,
        markStepClosed: () => { stepOpen = false; },
        markTurnLeftOpen: () => markTurnLeftOpen(session),
        markEnded: () => { ended = true; },
    };
    const closeFailedTurn = () => closeFailedTail(failedTailInput(), failedTailOps);
    const abandonFailedTail = () => abandonFailedTailPolicy(failedTailInput(), failedTailOps);
    /** Stream one visible or reasoning delta; content after a committed message waits for the next step. */
    const pushDelta = (kind, text) => {
        if (!text)
            return;
        if (kind === 'text' && text.trim())
            visibleText = true;
        ensureStep();
        if (pending.length > 0 && attempt !== null)
            commitBatch(takeStepUsage());
        if (attempt === null) {
            buffered.push({ kind, text });
            return;
        }
        if (kind === 'reasoning')
            attempt.pushThought(text);
        else
            attempt.pushText(text);
    };
    const scheduleToolBatchFlush = () => {
        if (toolFlushMs <= 0 || toolFlushTimer !== undefined || finishing || ended || attempt === null)
            return;
        toolFlushTimer = setTimeout(() => {
            toolFlushTimer = undefined;
            if (!started || finishing || ended || appender.failed || attempt === null || pending.length === 0)
                return;
            try {
                commitBatch(takeStepUsage());
                settleTerminalCalls();
            }
            catch (error) {
                try {
                    options.onFailure?.(error);
                }
                catch { /* the append latch remains authoritative */ }
            }
        }, toolFlushMs);
        toolFlushTimer.unref?.();
    };
    const declareCall = (state) => {
        const existing = calls.get(state.acpToolCallId);
        if (existing !== undefined)
            return existing;
        const call = { state, settled: false };
        calls.set(state.acpToolCallId, call);
        pending.push(call);
        ensureStep();
        if (!isTerminalStatus(state.status))
            scheduleToolBatchFlush();
        return call;
    };
    /** Fold one tool update; the first update for a declared call closes its batch. */
    const applyCallUpdate = (update) => {
        const existing = calls.get(update.toolCallId);
        if (existing?.settled === true)
            return;
        if (existing === undefined) {
            const fresh = declareCall(createFallbackToolState(update));
            if (attempt !== null)
                commitBatch(takeStepUsage());
            if (isTerminalStatus(fresh.state.status))
                settleCall(fresh);
            return;
        }
        applyToolUpdate(existing.state, update);
        // The call waits for the next step when this step's one message already committed.
        if (existing.advertised === undefined && attempt !== null)
            commitBatch(takeStepUsage());
        if (isTerminalStatus(existing.state.status))
            settleCall(existing);
    };
    const note = (update) => {
        // After the first append failure no further event may touch this tail at all.
        if (!update || !started || finishing || ended || appender.failed)
            return;
        switch (update.kind) {
            case 'text':
            case 'reasoning': return pushDelta(update.kind, update.text);
            case 'declared': {
                if (calls.has(update.call.toolCallId))
                    return applyCallUpdate(update.call);
                const call = declareCall(createToolState(update.call));
                if (attempt !== null && isTerminalStatus(call.state.status)) {
                    commitBatch(takeStepUsage());
                    settleCall(call);
                }
                return;
            }
            case 'changed': return applyCallUpdate(update.call);
            case 'occupancy':
                latestContext = { used: update.used, size: update.size };
                recordAgyContextUsage(dshSessionId, { ...latestContext, modelId: options.modelId });
                return;
            case 'plan':
                appendEvent('todo/write', { todos: update.todos });
                return;
        }
    };
    const handleUpdate = (update) => note(normalizeAcpUpdate(update));
    /** The finish paths own turn closure; build them once every live operation exists. */
    const { completeTurn, failTurn } = createAcpTurnTail({
        ctx,
        agent,
        dshSessionId,
        turn,
        modelId: options.modelId,
        appendEvent,
        emitAgentError,
        beginFinish: () => { finishing = true; clearToolFlushTimer(); },
        resolveTurnUsage: (parsed) => {
            const cursor = options.getStepUsage?.();
            return cursor === undefined
                ? (parsed === undefined ? undefined : turnUsageFromParsed(parsed))
                : cursor.reconcile(parsed).remainder;
        },
        appendFailed: () => appender.failed,
        dropPendingCalls: () => { pending = []; },
        markEnded: () => { ended = true; },
        abandonFailedTail,
        canFinish: () => started && !ended,
        isStepOpen: () => stepOpen,
        hasOpenAttempt: () => attempt !== null,
        pendingCount: () => pending.length,
        bufferedCount: () => buffered.length,
        interruptedPrefixLength: () => attempt?.interruptedBlocks().length ?? 0,
        modelSteps: () => modelSteps,
        openRound: () => (buffered.length > 0 || pending.length > 0 || (stepOpen && attempt !== null && attempt.blocks().length > 0) ? 1 : 0),
        latestContext: () => latestContext,
        turnStartedAt: () => turnStartedAt,
        commitBatch,
        commitAttemptMessage,
        settleLogOnlyAttempt,
        openNextStep,
        pushBuffered,
        settleUnsettled,
        closeStep,
    });
    const startTurn = (message, preamble) => {
        if (started || ended)
            return;
        started = true;
        turnStartedAt = Date.now();
        try {
            appendEvent('turn/start', { turn });
            turnCommitted = true;
            openStep();
            if (preamble?.systemMessage)
                appendEvent('system/message', { turn, step, message: preamble.systemMessage }, 'append');
            for (const ctxMsg of preamble?.contextMessages ?? [])
                appendEvent('user/message', ctxMsg, 'append');
            appendEvent('user/message', message, 'append');
            if (preamble?.requestHeader)
                appendEvent('request/header', preamble.requestHeader);
            startAttempt();
        }
        catch (error) {
            ended = true;
            const failure = appender.failure;
            if (failure === undefined)
                throw error;
            if (turnCommitted && closeFailedTurn() === 'left-open')
                markTurnLeftOpen(session);
            throw failure.error;
        }
    };
    const yieldObservation = () => ({
        turnOpen: started && !finishing && !ended && !appender.failed,
        settledInvokeSubagent, visibleText, subagentRole,
        openCalls: openCalls.size, pendingCalls: pending.length,
    });
    const canSoftYield = () => {
        const observed = yieldObservation();
        return observed.turnOpen && observed.settledInvokeSubagent && observed.openCalls === 0 && observed.pendingCalls === 0;
    };
    const softYieldTurn = () => {
        if (!canSoftYield())
            return false;
        finishing = true;
        clearToolFlushTimer();
        if (attempt?.blocks().length)
            commitAttemptMessage(takeStepUsage(), false);
        else
            settleLogOnlyAttempt();
        closeStep();
        appendEvent('turn/end', { turn, reason: { kind: 'completed' } });
        ended = true;
        return true;
    };
    return { get step() { return step; }, startTurn, handleUpdate, completeTurn, failTurn, yieldObservation, canSoftYield, softYieldTurn };
}
//# sourceMappingURL=journal.js.map