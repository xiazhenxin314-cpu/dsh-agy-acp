/**
 * Native event helpers for the ACP turn recorder: agent-scoped notification
 * publication, durable `tool/result` payloads, and the turn's telemetry projection.
 *
 * @module host/journal/output
 */
import { emitAgentEvent } from '@deepseek-ai/dsh-agent';
import { createToolResultMessage } from '@deepseek-ai/dsh-llm';
import { AGY_WIRE_TOOL } from '../../shared/agy-tools.js';
import { buildAgyToolMeta } from './tool-identity.js';
import { buildPresentationMeta } from '../acp/tool-mapper.js';
import { recordAgyTurnTelemetry } from '../telemetry/projection.js';
const EXIT_STATUS_SUFFIX_RE = /\n\[(?:exit code: (?:-?\d+|null)|killed by signal: [^\]\n]+)\]$/;
function formatBashExitBody(body, exitCode) {
    if (EXIT_STATUS_SUFFIX_RE.test(body))
        return body;
    return `${body}\n[exit code: ${exitCode}]`;
}
/** Publish one agent-scoped notification without ever failing the ACP turn. */
export function emitAgentSafe(ctx, agent, eventName, payload) {
    try {
        const dispatch = ctx.events?.dispatch;
        const agentCtx = agent.ctx;
        const rootCtx = ctx;
        if (typeof dispatch === 'function')
            emitAgentEvent(ctx, agent, eventName, payload);
        else if (typeof agentCtx?.emit === 'function')
            agentCtx.emit(eventName, { ...payload, agent });
        else if (typeof rootCtx.emit === 'function')
            rootCtx.emit(eventName, { ...payload, agent });
    }
    catch {
        // Best-effort event notifications must never fail the turn.
    }
}
/**
 * Convert one parsed ACP prompt usage into the durable DSH token accounting.
 * Only buckets the peer actually reported are carried: an absent cache or reasoning
 * counter stays unknown rather than becoming a claimed zero.
 * @param parsed - usage parsed from the prompt response.
 * @returns the usage recorded on the turn's accounting assistant message.
 */
export function turnUsageFromParsed(parsed) {
    return {
        inputTokens: parsed.inputTokens,
        outputTokens: parsed.outputTokens,
        totalTokens: parsed.totalTokens,
        ...(parsed.cachedReadTokens === undefined ? {} : { cacheReadTokens: parsed.cachedReadTokens }),
        ...(parsed.cachedWriteTokens === undefined ? {} : { cacheWriteTokens: parsed.cachedWriteTokens }),
        ...(parsed.thoughtTokens === undefined ? {} : { reasoningTokens: parsed.thoughtTokens }),
    };
}
/** Persist one turn's ACP token accounting without ever failing the turn. */
export function recordAcpTurnTelemetry(report) {
    try {
        recordAgyTurnTelemetry({
            session: report.agent.session,
            dshSessionId: report.dshSessionId,
            turnId: `${report.dshSessionId}:${report.turn}`,
            turnIndex: report.turn,
            modelId: report.modelId ?? null,
            steps: report.steps,
            usage: report.usage,
            llmMs: report.elapsedMs,
            ttftMs: null,
            decodeMs: report.elapsedMs,
            contextUsed: report.context?.used ?? null,
            contextSize: report.context?.size ?? null,
        });
    }
    catch (error) {
        report.ctx.logger?.warn?.('dsh-agy-acp: failed to record turn telemetry', error);
    }
}
/**
 * Build the durable `tool/result` payload for one settled ACP tool call.
 *
 * Only recorded ACP facts enrich the body; an explicit failure carries its code and
 * reason. For `run_command` calls that reported a wire `exit_code`, appends the
 * DSH `parseExitStatus` trailer (`\n[exit code: N]`) so the native `TerminalBlock`
 * renders its `ExitCodeBadge` faithfully.
 * @param state - merged ACP tool state at settlement.
 * @param callId - id advertised by the assistant message and its `tool/call`.
 * @param failure - forced failure for a call that ended without reporting a result.
 * @param fallbackCode - code used when the state itself reported `failed`.
 * @returns the event fields plus the presentation meta the caller may reuse.
 */
export function buildAcpToolResultPayload(state, callId, failure, fallbackCode) {
    const presentation = buildPresentationMeta(state);
    const nativeMeta = buildAgyToolMeta(state, presentation);
    const rawBody = failure?.reason ?? (presentation.outputText?.trim() || presentation.title || '');
    const exitCode = typeof nativeMeta.exitCode === 'number' && Number.isInteger(nativeMeta.exitCode)
        ? nativeMeta.exitCode
        : undefined;
    const bashWithExitCode = failure === undefined
        && state.name === AGY_WIRE_TOOL.command
        && exitCode !== undefined;
    // DSH's native TerminalBlock suppresses itself when isError === true; when
    // run_command carries a wire exit_code, surface it via the trailer so ExitCodeBadge renders.
    const isError = failure !== undefined || (state.status === 'failed' && !bashWithExitCode);
    const body = bashWithExitCode ? formatBashExitBody(rawBody, exitCode) : rawBody;
    return {
        payload: {
            message: createToolResultMessage({ callId, content: [{ type: 'text', text: body }], isError }),
            meta: nativeMeta,
            ...(isError ? { error: { name: 'AcpToolError', code: failure?.code ?? fallbackCode, reason: failure?.reason ?? (rawBody || state.title) } } : {}),
        },
        presentation,
    };
}
//# sourceMappingURL=output.js.map