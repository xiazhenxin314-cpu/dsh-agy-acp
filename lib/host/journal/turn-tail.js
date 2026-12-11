/**
 * How one ACP turn ends: completed, cancelled, failed, or after a lost append.
 *
 * The native token derivation discloses a turn only when every step has a
 * valid settlement. ACP reports token
 * usage once, on the prompt response, so the turn's authoritative usage is attached
 * here — to the step whose message is still open, or to one final empty-content
 * message when the last step was already committed live. A turn whose peer reported
 * no usable counters carries no usage at all, which keeps the native derivation
 * truthful instead of reporting the live zero placeholders as a real zero total.
 *
 * Kept apart from `driver-recorder.ts` so that module stays the ACP round / step
 * lifecycle only and both stay inside the repository file budget.
 *
 * @module host/driver/driver-turn-tail
 */
import { parsePromptResponseUsage } from '../acp/turn-helpers.js';
import { recordAcpTurnTelemetry, turnUsageFromParsed } from './output.js';
const ACP_TOOL_FAILED = 'ACP_TOOL_FAILED';
const ACP_TOOL_ABORTED = 'ACP_TOOL_ABORTED';
const ACP_TOOL_UNREPORTED = 'ACP_TOOL_UNREPORTED';
const ACP_DRIVER_ERROR = 'ACP_DRIVER_ERROR';
const ACP_EMPTY_RESPONSE = 'ACP_EMPTY_RESPONSE';
export class AcpEmptyResponseError extends Error {
    constructor(diagnostic) {
        super(`AGY ACP ended the turn with no response content${diagnostic ? ` (${diagnostic})` : ''}.`);
    }
}
/** Build the finish paths around one recorder's live state. */
export function createAcpTurnTail(ops) {
    const unreported = {
        code: ACP_TOOL_UNREPORTED,
        reason: 'The AGY agent ended the turn without reporting this tool call result.',
    };
    /**
     * Close the turn's tail and attach its one accounting.
     *
     * The open step's message is the natural final message and carries the usage. When
     * the last step's message already committed live (a tool-only final round), a
     * completed turn opens one final step whose empty-content message carries the
     * totals: DSH derives such a message to no transcript node, and the alternative —
     * a second message inside the existing step — is what the pinned V4 shape forbids.
     * @param turnUsage - the turn's authoritative usage, or undefined when unknown.
     * @param failure - settlement used for calls that never reported a result.
     * @param interrupted - whether this is an interrupted prefix.
     */
    const closeTail = (turnUsage, failure, interrupted) => {
        ops.beginFinish();
        let accounted = false;
        // A cancelled round never advertises calls it had not dispatched yet.
        if (interrupted)
            ops.dropPendingCalls();
        // The step whose message is still open owns the turn's one accounting.
        if (ops.isStepOpen() && ops.hasOpenAttempt()) {
            if (interrupted) {
                if (ops.interruptedPrefixLength() > 0 || turnUsage !== undefined) {
                    ops.commitAttemptMessage(turnUsage, true);
                    accounted = true;
                }
                else {
                    // Native log-only settlement already leaves the turn unmetered.
                    ops.settleLogOnlyAttempt();
                    accounted = true;
                }
            }
            else if (ops.pendingCount() > 0) {
                ops.commitBatch(turnUsage);
                accounted = true;
            }
            else {
                // A completed round without visible content still owns this step's one message.
                ops.commitAttemptMessage(turnUsage, false);
                accounted = true;
            }
        }
        ops.settleUnsettled(failure);
        if (ops.isStepOpen())
            ops.closeStep();
        // Content that arrived after its step's message committed is the final visible round.
        if (ops.bufferedCount() > 0 || (!interrupted && ops.pendingCount() > 0)) {
            ops.openNextStep();
            ops.pushBuffered();
            if (interrupted)
                ops.commitAttemptMessage(turnUsage, true);
            else if (ops.pendingCount() > 0)
                ops.commitBatch(turnUsage);
            else
                ops.commitAttemptMessage(turnUsage, false);
            accounted = true;
            ops.settleUnsettled(failure);
            ops.closeStep();
        }
        if (!accounted && turnUsage !== undefined && (turnUsage.totalTokens ?? 0) > 0) {
            ops.openNextStep();
            ops.commitAttemptMessage(turnUsage, interrupted);
            ops.closeStep();
        }
    };
    const finishTurn = (reason, turnUsage, failure) => {
        if (ops.appendFailed())
            ops.abandonFailedTail();
        try {
            closeTail(turnUsage, failure ?? unreported, false);
            ops.appendEvent('turn/end', { turn: ops.turn, reason });
        }
        catch {
            ops.abandonFailedTail();
        }
        ops.markEnded();
    };
    const finishAborted = (turnUsage, cancelCause) => {
        if (ops.appendFailed())
            ops.abandonFailedTail();
        try {
            closeTail(turnUsage, {
                code: ACP_TOOL_ABORTED,
                reason: 'The AGY turn was cancelled before this tool call reported a result.',
            }, true);
            ops.appendEvent('turn/end', { turn: ops.turn, reason: { kind: 'aborted', reason: cancelCause ?? { kind: 'user' } } });
        }
        catch {
            ops.abandonFailedTail();
        }
        ops.markEnded();
    };
    const completeTurn = (response, completion) => {
        if (!ops.canFinish())
            return;
        // The latch closes only once the terminal events landed: an append failure in a
        // finish path must still reach that path's explicit-error tail.
        const stopReason = response.stopReason;
        const parsedUsage = parsePromptResponseUsage(response);
        const turnUsage = ops.resolveTurnUsage ? ops.resolveTurnUsage(parsedUsage) : (parsedUsage === undefined ? undefined : turnUsageFromParsed(parsedUsage));
        if (parsedUsage !== undefined) {
            recordAcpTurnTelemetry({
                ctx: ops.ctx,
                agent: ops.agent,
                dshSessionId: ops.dshSessionId,
                turn: ops.turn,
                modelId: ops.modelId,
                steps: Math.max(1, ops.modelSteps() + ops.openRound()),
                usage: parsedUsage,
                elapsedMs: Math.max(0, Date.now() - (completion?.startedAt ?? ops.turnStartedAt())),
                context: ops.latestContext(),
            });
        }
        if (completion?.aborted === true || stopReason === 'cancelled') {
            const cause = completion?.cancelCause
                ?? (completion?.aborted === true ? { kind: 'user' } : { kind: 'hook', reason: 'acp:peer-cancelled' });
            finishAborted(turnUsage, cause);
            return;
        }
        if (stopReason === 'max_tokens') {
            finishTurn({ kind: 'max-tokens' }, turnUsage);
            return;
        }
        if (stopReason === 'end_turn') {
            if (ops.modelSteps() === 0 && ops.openRound() === 0) {
                const failure = {
                    message: new AcpEmptyResponseError().message,
                    code: ACP_EMPTY_RESPONSE,
                };
                ops.emitAgentError(failure);
                if (ops.appendFailed())
                    ops.abandonFailedTail();
                ops.beginFinish();
                try {
                    ops.settleLogOnlyAttempt();
                    ops.closeStep();
                    ops.appendEvent('turn/end', { turn: ops.turn, reason: { kind: 'error', error: failure } });
                }
                catch {
                    ops.abandonFailedTail();
                }
                ops.markEnded();
                return;
            }
            finishTurn({ kind: 'completed' }, turnUsage);
            return;
        }
        const reason = typeof stopReason === 'string' && stopReason.length > 0 ? stopReason : 'unknown';
        const failure = {
            message: `AGY ACP stopped with "${reason}".`,
            code: `ACP_${reason.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`,
        };
        ops.emitAgentError(failure);
        finishTurn({ kind: 'error', error: failure }, turnUsage, { code: failure.code, reason: failure.message });
    };
    const failTurn = (error, completion) => {
        if (!ops.canFinish())
            return;
        if (completion?.aborted === true) {
            finishAborted(undefined, completion.cancelCause);
            return;
        }
        ops.emitAgentError(error);
        if (ops.appendFailed())
            ops.abandonFailedTail();
        ops.beginFinish();
        try {
            // Native error semantics: the partial round stays a log-only attempt, never a
            // visible message, and no accounting message is synthesized for a failed turn.
            ops.settleLogOnlyAttempt();
            ops.settleUnsettled({
                code: ACP_TOOL_FAILED,
                reason: 'The AGY turn failed before this tool call reported a result.',
            });
            ops.closeStep();
            ops.appendEvent('turn/end', {
                turn: ops.turn,
                reason: {
                    kind: 'error',
                    error: {
                        message: error instanceof Error ? error.message : String(error),
                        code: error instanceof AcpEmptyResponseError ? ACP_EMPTY_RESPONSE : ACP_DRIVER_ERROR,
                    },
                },
            });
        }
        catch {
            ops.abandonFailedTail();
        }
        ops.markEnded();
    };
    return { completeTurn, failTurn };
}
//# sourceMappingURL=turn-tail.js.map