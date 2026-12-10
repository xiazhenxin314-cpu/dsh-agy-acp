/**
 * Native event helpers for the ACP turn recorder: agent-scoped notification
 * publication, durable `tool/result` payloads, and the turn's telemetry projection.
 *
 * @module host/journal/output
 */

import type { Context } from '@deepseek-ai/cordis'
import { emitAgentEvent, type Agent, type AgentSubjectEvent } from '@deepseek-ai/dsh-agent'
import { createToolResultMessage, type ToolCallId, type TokenUsage } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { AGY_WIRE_TOOL } from '../../shared/agy-tools.js'
import { buildAgyToolMeta } from './tool-identity.js'
import { buildPresentationMeta, type ExtendedAcpToolMeta, type MergedAcpToolState } from '../acp/tool-mapper.js'
import type { AcpParsedTurnUsage } from '../acp/turn-helpers.js'
import { recordAgyTurnTelemetry } from '../telemetry/projection.js'

const EXIT_STATUS_SUFFIX_RE = /\n\[(?:exit code: (?:-?\d+|null)|killed by signal: [^\]\n]+)\]$/

function formatBashExitBody(body: string, exitCode: number): string {
  if (EXIT_STATUS_SUFFIX_RE.test(body)) return body
  return `${body}\n[exit code: ${exitCode}]`
}

/** Publish one agent-scoped notification without ever failing the ACP turn. */
export function emitAgentSafe<K extends AgentSubjectEvent>(
  ctx: Context, agent: Agent, eventName: K, payload: Record<string, unknown>,
): void {
  try {
    const dispatch = (ctx as unknown as { events?: { dispatch?: unknown } }).events?.dispatch
    const agentCtx = (agent as unknown as { ctx?: { emit?: (name: string, data: unknown) => void } }).ctx
    const rootCtx = ctx as unknown as { emit?: (name: string, data: unknown) => void }
    if (typeof dispatch === 'function') emitAgentEvent(ctx, agent, eventName, payload as never)
    else if (typeof agentCtx?.emit === 'function') agentCtx.emit(eventName, { ...payload, agent })
    else if (typeof rootCtx.emit === 'function') rootCtx.emit(eventName, { ...payload, agent })
  } catch {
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
export function turnUsageFromParsed(parsed: AcpParsedTurnUsage): TokenUsage {
  return {
    inputTokens: parsed.inputTokens,
    outputTokens: parsed.outputTokens,
    totalTokens: parsed.totalTokens,
    ...(parsed.cachedReadTokens === undefined ? {} : { cacheReadTokens: parsed.cachedReadTokens }),
    ...(parsed.cachedWriteTokens === undefined ? {} : { cacheWriteTokens: parsed.cachedWriteTokens }),
    ...(parsed.thoughtTokens === undefined ? {} : { reasoningTokens: parsed.thoughtTokens }),
  }
}

/** The per-turn ACP accounting the recorder projects into DSH telemetry. */
export interface AcpTurnTelemetryReport {
  readonly ctx: Context
  readonly agent: Agent
  readonly dshSessionId: string
  readonly turn: number
  readonly modelId: string | undefined
  readonly steps: number
  readonly usage: AcpParsedTurnUsage
  /** Wall-clock time this turn's prompt took. */
  readonly elapsedMs: number
  /** Latest ACP context occupancy, when the agent reported one. */
  readonly context: { readonly used: number; readonly size: number } | null
}

/** Persist one turn's ACP token accounting without ever failing the turn. */
export function recordAcpTurnTelemetry(report: AcpTurnTelemetryReport): void {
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
    })
  } catch (error: unknown) {
    report.ctx.logger?.warn?.('dsh-agy-acp: failed to record turn telemetry', error)
  }
}

/** The `tool/result` fields the recorder appends for one settled ACP tool call. */
export interface AcpToolResultPayload {
  readonly message: ReturnType<typeof createToolResultMessage>
  readonly meta: JsonValue
  readonly error?: { readonly name: 'AcpToolError'; readonly code: string; readonly reason: string }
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
export function buildAcpToolResultPayload(
  state: MergedAcpToolState,
  callId: ToolCallId,
  failure: { readonly code: string; readonly reason: string } | undefined,
  fallbackCode: string,
): { readonly payload: AcpToolResultPayload; readonly presentation: ExtendedAcpToolMeta } {
  const presentation = buildPresentationMeta(state)
  const nativeMeta = buildAgyToolMeta(state, presentation)
  const rawBody = failure?.reason ?? (presentation.outputText?.trim() || presentation.title || '')
  const exitCode = typeof nativeMeta.exitCode === 'number' && Number.isInteger(nativeMeta.exitCode)
    ? nativeMeta.exitCode
    : undefined
  const bashWithExitCode = failure === undefined
    && state.name === AGY_WIRE_TOOL.command
    && exitCode !== undefined
  // DSH's native TerminalBlock suppresses itself when isError === true; when
  // run_command carries a wire exit_code, surface it via the trailer so ExitCodeBadge renders.
  const isError = failure !== undefined || (state.status === 'failed' && !bashWithExitCode)
  const body = bashWithExitCode ? formatBashExitBody(rawBody, exitCode) : rawBody
  return {
    payload: {
      message: createToolResultMessage({ callId, content: [{ type: 'text', text: body }], isError }),
      meta: nativeMeta as unknown as JsonValue,
      ...(isError ? { error: { name: 'AcpToolError' as const, code: failure?.code ?? fallbackCode, reason: failure?.reason ?? (rawBody || state.title) } } : {}),
    },
    presentation,
  }
}
