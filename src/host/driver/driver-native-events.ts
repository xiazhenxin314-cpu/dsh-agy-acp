/**
 * Native event helpers for the ACP turn recorder: agent-scoped notification
 * publication, the durable `tool/result` payload one settled ACP call produces, the
 * Session registry for a turn whose own append failed, and the turn's telemetry
 * projection. The tail policy itself lives in `./driver-failed-tail`.
 *
 * Extracted from `driver-recorder.ts` so that module stays the turn lifecycle only,
 * and stays inside the repository file budget.
 *
 * @module host/driver/driver-native-events
 */

import type { Context } from '@deepseek-ai/cordis'
import { emitAgentEvent, type Agent, type AgentSubjectEvent } from '@deepseek-ai/dsh-agent'
import { createToolResultMessage, type ToolCallId, type TokenUsage } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { buildNativePresentationMeta, resolveNativeToolName } from '../acp/native-tool-bridge.js'
import { buildPresentationMeta, type ExtendedAcpToolMeta, type MergedAcpToolState } from '../acp/tool-mapper.js'
import type { AcpParsedTurnUsage } from '../acp/turn-helpers.js'
import { recordAgyTurnTelemetry } from '../telemetry/projection.js'

/** Sessions whose last ACP turn ended without a durable `turn/end`. */
const leftOpenTurns = new WeakSet<object>()

/** Record one Session whose ACP turn tail could not be closed validly. */
export function markTurnLeftOpen(session: object): void {
  leftOpenTurns.add(session)
}

/**
 * Whether this Session's previous ACP turn ended without a durable `turn/end`.
 *
 * An open tail is retained and repaired by the pinned reader, but this process can
 * no longer address it: the next `turn/start` would not match the still-open turn.
 * Every later admission therefore refuses until the Session is reloaded.
 * @param session - candidate Session, or the recorder's append face.
 * @returns true once a recorder left this Session's turn tail open.
 */
export function isTurnLeftOpen(session: object | undefined): boolean {
  return session !== undefined && leftOpenTurns.has(session)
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
 * The accounting placeholder one live ACP step carries.
 *
 * ACP reports usage once, on the prompt response, so a step committed while the turn
 * is still running has no per-step counters of its own. It therefore accounts zero
 * here and the turn's single accounting message carries the authoritative totals
 * once. The zero buckets are safe: the native derivation discloses an optional
 * bucket only when every attempt reports it, so an accounting message that does not
 * report a bucket keeps it unknown instead of letting these zeros claim it.
 */
export const ZERO_STEP_USAGE: TokenUsage = Object.freeze({
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  reasoningTokens: 0,
})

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
 * A `read` result that carries only the file body is re-framed with the same
 * `<path>` / `<content>` header DSH's own read tool produces; an explicit failure
 * always carries its code and reason. Nothing is appended here: the caller appends
 * first and only then marks the call settled.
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
  const isError = failure !== undefined || state.status === 'failed'
  const presentation = buildPresentationMeta(state)
  const toolName = resolveNativeToolName(state)
  const nativeMeta = buildNativePresentationMeta(toolName, state, presentation)
  const body = failure?.reason ?? (presentation.outputText?.trim() || presentation.title || '')
  const text = toolName === 'read' && failure === undefined && typeof nativeMeta.path === 'string' && body && !body.startsWith('<path>')
    ? `<path>${nativeMeta.path}</path>\n<type>file</type>\n<content>\n${body}\n</content>`
    : body
  return {
    payload: {
      message: createToolResultMessage({ callId, content: [{ type: 'text', text }], isError }),
      meta: nativeMeta as unknown as JsonValue,
      ...(isError ? { error: { name: 'AcpToolError' as const, code: failure?.code ?? fallbackCode, reason: failure?.reason ?? (body || state.title) } } : {}),
    },
    presentation,
  }
}
