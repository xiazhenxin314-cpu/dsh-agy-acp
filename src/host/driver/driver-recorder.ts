/** Native DSH V4 turn recorder: ACP updates -> canonical assistant/tool/step/turn events. */

import type { PromptResponse, SessionUpdate, ToolCallUpdate } from '@agentclientprotocol/sdk'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  createAssistantMessage,
  type ToolCallId,
  type TokenUsage,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import { SessionSeq, type TurnEndReason } from '@deepseek-ai/dsh-session'
import { AGY_PROVIDER_ID } from '../../shared/constants.js'
import { buildNativeToolArgs, resolveNativeToolName } from '../acp/native-tool-bridge.js'
import { applyToolUpdate, createToolState, type MergedAcpToolState } from '../acp/tool-mapper.js'
import {
  createFallbackToolState,
  extractContentText,
  isSubagentOrSwarmTool,
  parsePromptResponseUsage,
  parseUsageUpdate,
} from '../acp/turn-helpers.js'
import { recordAgyContextUsage } from '../telemetry/projection.js'
import {
  buildAcpToolResultPayload,
  emitAgentSafe,
  markTurnLeftOpen,
  recordAcpTurnTelemetry,
  turnUsageFromParsed,
} from './driver-native-events.js'
import {
  abandonWithoutAppendFailure, hasUnresolvedCall,
  planFailedTail,
  turnAppendFailureReason,
  type AppendFailure,
  type FailedTailPlan,
} from './driver-failed-tail.js'
import {
  isTerminalStatus,
  type AcpCall,
  type AcpTurnCompletion,
  type AcpTurnRecorder,
  type AcpTurnRecorderOptions,
  type SessionAppendLike,
} from './driver-recorder-types.js'
import { AcpStreamAttempt } from './stream-attempt.js'

export type {
  AcpTurnCompletion,
  AcpTurnRecorder,
  AcpTurnRecorderOptions,
  SessionAppendLike,
} from './driver-recorder-types.js'

const ACP_TOOL_FAILED = 'ACP_TOOL_FAILED'
const ACP_TOOL_ABORTED = 'ACP_TOOL_ABORTED'
const ACP_TOOL_UNREPORTED = 'ACP_TOOL_UNREPORTED'
const ACP_DRIVER_ERROR = 'ACP_DRIVER_ERROR'

/** Fallback attempt numbering when the caller passes no allocator: unique per process. */
let fallbackAttempts = 0

/** Build the one recorder that turns ACP updates into native DSH V4 session events. */
export function createAcpTurnRecorder(options: AcpTurnRecorderOptions): AcpTurnRecorder {
  const { ctx, agent, session, dshSessionId, turn } = options
  const firstStep = options.firstStep ?? 1
  const source = { provider: AGY_PROVIDER_ID, model: options.modelId ?? AGY_PROVIDER_ID }
  const calls = new Map<string, AcpCall>()
  const declaredInStep = new Set<string>()
  let pending: AcpCall[] = []
  let step = firstStep
  let stepOpen = false
  let stepsEntered = 0
  let attempt: AcpStreamAttempt | null = null
  let started = false
  let ended = false
  /** Set by the first append failure; no later event may be appended on top of it. */
  let appendFailure: AppendFailure | undefined
  /** Whether `turn/start` itself committed (a turn/end is legal only when it did). */
  let turnCommitted = false
  let turnStartedAt = Date.now()
  let latestContext: { used: number; size: number } | null = null
  let usage: TokenUsage | undefined

  /** Commit one Session event and return its real seq; an append failure always throws. */
  const appendEvent = (type: string, data: unknown, surfaceOp?: 'append'): { seq: number } => {
    try {
      const event = surfaceOp === 'append' ? session.append(type, data, { surfaceOp }) : session.append(type, data)
      const seq = (event as { seq?: unknown } | undefined)?.seq
      if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) {
        throw new Error(`dsh-agy-acp: "${type}" append returned no committed Session seq`)
      }
      return { seq }
    } catch (error: unknown) {
      // Remember the first failure only: everything appended afterwards could build on
      // a history that may already be torn, so the recorder stops emitting at once.
      appendFailure ??= { error, type }
      throw error
    }
  }

  const commitSurface = (type: string, data: unknown): SessionSeq => SessionSeq(appendEvent(type, data, 'append').seq)
  /** `assistant/attempt` is log-only and must not carry surface metadata. */
  const commitAttempt = (data: unknown): SessionSeq => SessionSeq(appendEvent('assistant/attempt', data).seq)
  const emitAgentError = (error: unknown): void => {
    emitAgentSafe(ctx, agent, 'agent/error', { turn, step, error })
  }

  const startAttempt = (): AcpStreamAttempt => {
    const attemptNumber = options.nextAttempt ? options.nextAttempt() : ++fallbackAttempts
    const next = new AcpStreamAttempt(dshSessionId, attemptNumber, options.nextRevision, turn, step, (frame) => {
      emitAgentSafe(ctx, agent, 'agent/assistant-stream', { frame })
    })
    attempt = next
    next.start()
    return next
  }

  const openStep = (): void => {
    appendEvent('step/start', { turn, step })
    stepOpen = true
    stepsEntered += 1
  }

  /** Start the next step only when this step advertised nothing that is still open. */
  const ensureAttemptForChunk = (): AcpStreamAttempt => {
    if (attempt !== null) return attempt
    if (declaredInStep.size === 0) {
      if (stepOpen) {
        appendEvent('step/end', { turn, step })
        stepOpen = false
      }
      step += 1
      openStep()
    }
    return startAttempt()
  }

  /**
   * Commit the lazy batch: exactly one assistant message advertising every declared
   * call (reasoning, text, then tool-call blocks in declaration order), then one
   * `tool/call` per advertised id. Duplicate or late calls never re-advertise.
   */
  const closeBatch = (): void => {
    if (!stepOpen) return
    if (attempt === null && pending.length === 0) return
    const target = attempt ?? startAttempt()
    const batch = pending
    const advertised = batch.map((call) => {
      const name = resolveNativeToolName(call.state)
      return {
        call,
        block: target.pushToolCall({
          callId: brandString<ToolCallId>(call.state.acpToolCallId),
          name,
          arguments: JSON.stringify(buildNativeToolArgs(name, call.state)),
        }),
      }
    })
    const blocks = target.blocks()
    if (blocks.length === 0) return
    const stream = target.stream()
    const payload = {
      turn,
      step,
      message: createAssistantMessage({ content: blocks, source }),
      stream,
      ...(usage === undefined ? {} : { usage }),
    }
    try {
      target.settle('assistant/message', () => commitSurface('assistant/message', payload))
    } finally {
      attempt = null
    }
    // The batch is durable only now: an append failure above leaves every call
    // unadvertised and still pending, so no durable `tool/call` can outlive a result.
    pending = []
    // Usage belongs to the one message that received it, never to later messages.
    usage = undefined
    for (const { call, block } of advertised) {
      call.advertised = block
      call.advertisedStep = step
    }
    for (const { call, block } of advertised) {
      appendEvent('tool/call', {
        turn,
        step,
        callId: block.callId,
        name: block.name,
        arguments: block.arguments,
      })
      call.emitted = true
      declaredInStep.add(call.state.acpToolCallId)
    }
  }

  /** Record one tool result exactly once; `failure` forces an explicit failed settlement. */
  const settleCall = (call: AcpCall, failure?: { readonly code: string; readonly reason: string }): void => {
    if (call.settled) return
    if (call.advertised === undefined) closeBatch()
    const advertised = call.advertised
    if (advertised === undefined || call.emitted !== true || call.advertisedStep !== step) return
    const state = call.state
    if (failure !== undefined) state.status = 'failed'
    const result = buildAcpToolResultPayload(state, advertised.callId, failure, ACP_TOOL_FAILED)
    // Durable first: the call counts as settled only after its result committed, so a
    // failed append leaves it open for the step/turn end path to settle explicitly.
    appendEvent('tool/result', {
      turn,
      step,
      message: result.payload.message,
      ...(result.payload.error === undefined ? {} : { error: result.payload.error }),
      meta: result.payload.meta,
    }, 'append')
    call.settled = true
    declaredInStep.delete(state.acpToolCallId)
    const acpSessionId = options.getAcpSessionId?.()
    if (options.brainReader !== undefined && acpSessionId !== undefined && isSubagentOrSwarmTool(state)) {
      options.brainReader.recordToolUpdate({ dshSessionId, acpSessionId, state, meta: result.presentation })
    }
  }

  /** Settle every call this step advertised but never reported, as an explicit failure. */
  const settleUnsettled = (code: string, reason: string): void => {
    for (const id of [...declaredInStep]) {
      const call = calls.get(id)
      if (call !== undefined) settleCall(call, { code, reason })
    }
  }

  /** Close the open step: commit its last message, settle open calls, then `step/end`. */
  const endStep = (failure: { readonly code: string; readonly reason: string }): void => {
    if (!stepOpen) return
    closeBatch()
    settleUnsettled(failure.code, failure.reason)
    if (attempt !== null) {
      attempt.abandon()
      attempt = null
    }
    appendEvent('step/end', { turn, step })
    stepOpen = false
  }

  /** Try to close a failed turn, writing only boundaries the pinned reader accepts. */
  const closeFailedTurn = (): FailedTailPlan => {
    const plan = planFailedTail({
      failure: appendFailure,
      turnCommitted,
      stepOpen,
      unresolvedCall: hasUnresolvedCall(calls.values()),
    })
    try {
      if (plan === 'close-step-then-turn') {
        appendEvent('step/end', { turn, step })
        stepOpen = false
      }
      if (plan === 'close-step-then-turn' || plan === 'close-turn') {
        appendEvent('turn/end', { turn, reason: turnAppendFailureReason() })
      }
      return plan
    } catch {
      return 'left-open'
    }
  }

  /**
   * Remember a tail that could not be closed validly, then rethrow the first failure.
   * The session may keep an open turn until it is reloaded, so admission must refuse it.
   */
  const abandonFailedTail = (): never => {
    ended = true
    const failure = appendFailure
    if (failure === undefined) throw abandonWithoutAppendFailure(turnCommitted, session)
    if (closeFailedTurn() === 'left-open') markTurnLeftOpen(session)
    throw failure.error
  }

  /** Cancelled visible prefix: `interrupted: true`; undispatched calls stay absent. */
  const finishAborted = (): void => {
    if (appendFailure !== undefined) abandonFailedTail()
    try {
      if (attempt !== null) {
        const prefix = attempt.interruptedBlocks()
        if (prefix.length > 0) {
          const stream = attempt.stream()
          const payload = {
            turn,
            step,
            interrupted: true,
            message: createAssistantMessage({ content: prefix, source }),
            stream,
            ...(usage === undefined ? {} : { usage }),
          }
          attempt.settle('assistant/message', () => commitSurface('assistant/message', payload))
        } else if (attempt.chunkCount > 0) {
          const stream = attempt.stream()
          attempt.settle('assistant/attempt', () => commitAttempt({ turn, step, stream }))
        } else {
          attempt.abandon()
        }
        attempt = null
      }
      pending = []
      endStep({
        code: ACP_TOOL_ABORTED,
        reason: 'The AGY turn was cancelled before this tool call reported a result.',
      })
      appendEvent('turn/end', { turn, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    } catch {
      abandonFailedTail()
    }
    ended = true
  }

  /** Close a completed/error turn with its mapped reason. */
  const finishTurn = (reason: TurnEndReason, failure?: { readonly code: string; readonly reason: string }): void => {
    if (appendFailure !== undefined) abandonFailedTail()
    try {
      endStep(failure ?? {
        code: ACP_TOOL_UNREPORTED,
        reason: 'The AGY agent ended the turn without reporting this tool call result.',
      })
      appendEvent('turn/end', { turn, reason })
    } catch {
      abandonFailedTail()
    }
    ended = true
  }

  /** Stream one visible or reasoning delta; a waiting batch closes before new text. */
  const pushDelta = (kind: 'reasoning' | 'text', text: string): void => {
    if (!text) return
    if (pending.length > 0) closeBatch()
    const target = ensureAttemptForChunk()
    if (kind === 'reasoning') target.pushThought(text)
    else target.pushText(text)
  }

  const declareCall = (state: MergedAcpToolState): AcpCall => {
    const existing = calls.get(state.acpToolCallId)
    if (existing !== undefined) return existing
    const call: AcpCall = { state, settled: false }
    calls.set(state.acpToolCallId, call)
    pending.push(call)
    return call
  }

  /** Fold one tool update; the first update for a declared call closes its batch. */
  const applyCallUpdate = (update: ToolCallUpdate): void => {
    const existing = calls.get(update.toolCallId)
    if (existing?.settled === true) return
    if (existing === undefined) {
      const fresh = declareCall(createFallbackToolState(update))
      closeBatch()
      if (isTerminalStatus(fresh.state.status)) settleCall(fresh)
      return
    }
    if (existing.advertised === undefined) closeBatch()
    applyToolUpdate(existing.state, update)
    if (isTerminalStatus(existing.state.status)) settleCall(existing)
  }

  const handleUpdate = (update: SessionUpdate): void => {
    // After the first append failure no further event may touch this tail at all.
    if (!started || ended || appendFailure !== undefined) return
    switch (update.sessionUpdate) {
      case 'agent_thought_chunk':
        pushDelta('reasoning', extractContentText(update.content))
        return
      case 'agent_message_chunk':
        pushDelta('text', extractContentText(update.content))
        return
      case 'tool_call': {
        if (calls.has(update.toolCallId)) {
          applyCallUpdate(update)
          return
        }
        const call = declareCall(createToolState(update))
        if (isTerminalStatus(call.state.status)) {
          closeBatch()
          settleCall(call)
        }
        return
      }
      case 'tool_call_update':
        applyCallUpdate(update)
        return
      case 'usage_update': {
        const parsed = parseUsageUpdate(update)
        if (parsed !== undefined) {
          latestContext = parsed
          // ACP reports context occupancy, not a per-call output count.
          usage = { inputTokens: parsed.used, outputTokens: 0, totalTokens: parsed.used }
          recordAgyContextUsage(dshSessionId, {
            used: parsed.used,
            size: parsed.size,
            ...(options.modelId === undefined ? {} : { modelId: options.modelId }),
          })
        }
        return
      }
      default:
        return
    }
  }

  const completeTurn = (response: PromptResponse, completion?: AcpTurnCompletion): void => {
    if (!started || ended) return
    // The latch closes only once the terminal events landed: an append failure in a
    // finish path must still reach that path's explicit-error tail.
    const stopReason = response.stopReason
    const parsedUsage = parsePromptResponseUsage(response)
    if (parsedUsage !== undefined) {
      usage = turnUsageFromParsed(parsedUsage)
      recordAcpTurnTelemetry({
        ctx, agent, dshSessionId, turn,
        modelId: options.modelId,
        steps: Math.max(1, stepsEntered),
        usage: parsedUsage,
        elapsedMs: Math.max(0, Date.now() - (completion?.startedAt ?? turnStartedAt)),
        context: latestContext,
      })
    }
    if (completion?.aborted === true || stopReason === 'cancelled') {
      finishAborted()
      return
    }
    if (stopReason === 'max_tokens') {
      finishTurn({ kind: 'max-tokens' })
      return
    }
    if (stopReason === 'end_turn') {
      finishTurn({ kind: 'completed' })
      return
    }
    const reason = typeof stopReason === 'string' && stopReason.length > 0 ? stopReason : 'unknown'
    const failure = {
      message: `AGY ACP stopped with "${reason}".`,
      code: `ACP_${reason.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`,
    }
    emitAgentError(failure)
    finishTurn({ kind: 'error', error: failure }, { code: failure.code, reason: failure.message })
  }

  const failTurn = (error: unknown, completion?: { readonly aborted?: boolean }): void => {
    if (!started || ended) return
    if (completion?.aborted === true) {
      finishAborted()
      return
    }
    emitAgentError(error)
    if (appendFailure !== undefined) abandonFailedTail()
    try {
      if (attempt !== null) {
        if (attempt.chunkCount > 0) {
          const stream = attempt.stream()
          attempt.settle('assistant/attempt', () => commitAttempt({ turn, step, stream }))
        } else {
          attempt.abandon()
        }
        attempt = null
      }
      pending = []
    } catch {
      abandonFailedTail()
    }
    finishTurn(
      { kind: 'error', error: { message: error instanceof Error ? error.message : String(error), code: ACP_DRIVER_ERROR } },
      { code: ACP_TOOL_FAILED, reason: 'The AGY turn failed before this tool call reported a result.' },
    )
  }

  const startTurn = (message: UserMessage): void => {
    if (started || ended) return
    started = true
    turnStartedAt = Date.now()
    try {
      appendEvent('turn/start', { turn })
      turnCommitted = true
      openStep()
      appendEvent('user/message', message, 'append')
      startAttempt()
    } catch (error: unknown) {
      // A turn that never committed durably is nothing to close or remember; one that
      // did follows the same valid-close-or-leave-open rule as every other failure path.
      ended = true
      const failure = appendFailure
      if (failure === undefined) throw error
      if (turnCommitted && closeFailedTurn() === 'left-open') markTurnLeftOpen(session)
      throw failure.error
    }
  }

  return {
    get step(): number { return step },
    startTurn,
    handleUpdate,
    completeTurn,
    failTurn,
  }
}
