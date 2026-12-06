/**
 * Native DSH V4 turn recorder: ACP updates -> canonical assistant/tool/step/turn events.
 *
 * The native token derivation requires one `assistant/message` per metered step.
 * V4 requires advertised calls to resolve before `step/end` and steps to be
 * sequential. ACP instead
 * delivers one round as text/thought deltas plus whole tool calls whose status may
 * arrive later, in parallel, or already terminal, and reports token usage only once
 * on the prompt response. The recorder therefore:
 *
 * - commits a step's single message when that step's lazily batched calls are first
 *   updated (or when the turn ends) and closes the step only after every call it
 *   advertised settled; text or calls queued behind a committed message open the
 *   next sequential step, never a second message in the same step;
 * - accounts a live step at zero and attaches the turn's authoritative usage exactly
 *   once, on the step still open when the prompt resolves, or on a final empty-content
 *   message when the last step was already committed (DSH's own accounting-only
 *   shape; it derives to no visible message), never as a second message in a step;
 * `usage_update` remains occupancy-only.
 */

import type { SessionUpdate, ToolCallUpdate } from '@agentclientprotocol/sdk'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  createAssistantMessage,
  type ToolCallId,
  type TokenUsage,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import { AGY_PROVIDER_ID } from '../../shared/constants.js'
import { buildNativeToolArgs, resolveNativeToolName } from '../acp/native-tool-bridge.js'
import { applyToolUpdate, createToolState, type MergedAcpToolState } from '../acp/tool-mapper.js'
import {
  createFallbackToolState,
  extractContentText,
  isSubagentOrSwarmTool,
  parseUsageUpdate,
} from '../acp/turn-helpers.js'
import { recordAgyContextUsage } from '../telemetry/projection.js'
import {
  buildAcpToolResultPayload,
  emitAgentSafe,
  markTurnLeftOpen,
  ZERO_STEP_USAGE,
} from './driver-native-events.js'
import {
  abandonFailedTail as abandonFailedTailPolicy,
  closeFailedTail,
  hasUnresolvedCall,
  type AppendFailure, type FailedTailInput, type FailedTailOps, type FailedTailPlan,
} from './driver-failed-tail.js'
import {
  isTerminalStatus,
  type AcpCall,
  type AcpTurnCompletion,
  type AcpTurnRecorder,
  type AcpTurnRecorderOptions,
  type AcpTurnStartPreamble,
  type SessionAppendLike,
} from './driver-recorder-types.js'
import { AcpStreamAttempt } from './stream-attempt.js'
import { createAcpTurnTail } from './driver-turn-tail.js'

export type {
  AcpTurnCompletion,
  AcpTurnRecorder,
  AcpTurnRecorderOptions,
  SessionAppendLike,
} from './driver-recorder-types.js'

const ACP_TOOL_FAILED = 'ACP_TOOL_FAILED'
/** Fallback attempt numbering when the caller passes no allocator: unique per process. */
let fallbackAttempts = 0

/** Build the one recorder that turns ACP updates into native DSH V4 session events. */
export function createAcpTurnRecorder(options: AcpTurnRecorderOptions): AcpTurnRecorder {
  const { ctx, agent, session, dshSessionId, turn } = options
  const firstStep = options.firstStep ?? 1
  const source = { provider: AGY_PROVIDER_ID, model: options.modelId ?? AGY_PROVIDER_ID }
  const calls = new Map<string, AcpCall>()
  /** Calls advertised by the current step whose result has not committed yet. */
  const openCalls = new Set<string>()
  /** Calls declared but not advertised yet: they belong to the current or next step's one message. */
  let pending: AcpCall[] = []
  /** Text or reasoning deltas for the next step; the current step's one message already committed. */
  let buffered: Array<{ readonly kind: 'reasoning' | 'text'; readonly text: string }> = []
  let step = firstStep
  let stepOpen = false
  let attempt: AcpStreamAttempt | null = null
  /** Assistant messages that settled a model round (empty accounting-only ones do not count). */
  let modelSteps = 0
  let started = false
  let ended = false
  /** The finish tail owns step closure from here on; nothing may open a step behind it. */
  let finishing = false
  /** Set by the first append failure; no later event may be appended on top of it. */
  let appendFailure: AppendFailure | undefined
  /** Whether `turn/start` itself committed (a turn/end is legal only when it did). */
  let turnCommitted = false
  let turnStartedAt = Date.now()
  let latestContext: { used: number; size: number } | null = null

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

  const startAttempt = (): void => {
    const attemptNumber = options.nextAttempt ? options.nextAttempt() : ++fallbackAttempts
    const next = new AcpStreamAttempt(dshSessionId, attemptNumber, options.nextRevision, turn, step, (frame) => {
      emitAgentSafe(ctx, agent, 'agent/assistant-stream', { frame })
    })
    attempt = next
    next.start()
  }

  const openStep = (): void => {
    appendEvent('step/start', { turn, step })
    stepOpen = true
  }

  const openNextStep = (): void => {
    step += 1
    openStep()
    startAttempt()
  }

  /** ACP content always belongs to some step; open the next one when none is open. */
  const ensureStep = (): void => {
    if (!stepOpen) openNextStep()
  }

  /**
   * Commit the current step's one assistant message, advertising every pending call.
   * `messageUsage` is the live zero placeholder, or the turn's accounting usage when
   * this final batch is the message that carries it.
   */
  const commitBatch = (messageUsage: TokenUsage | undefined): void => {
    const target = attempt
    if (target === null || pending.length === 0) return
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
    const payload = {
      turn,
      step,
      message: createAssistantMessage({ content: blocks, source }),
      stream: target.stream(),
      ...(messageUsage === undefined ? {} : { usage: messageUsage }),
    }
    try {
      target.settle('assistant/message', () => commitSurface('assistant/message', payload))
    } finally {
      attempt = null
    }
    if (blocks.length > 0) modelSteps += 1
    // The batch is durable only now: an append failure above leaves every call
    // unadvertised and still pending, so no durable tool/call can outlive a result.
    pending = []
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
      openCalls.add(call.state.acpToolCallId)
    }
  }

  /**
   * Commit the current attempt as the step's one assistant message. An empty content
   * array is intentional: DSH records a round that produced no visible block (for
   * example a max-tokens settlement, or the turn's accounting-only final message).
   */
  const commitAttemptMessage = (messageUsage: TokenUsage | undefined, interrupted: boolean): void => {
    const target = attempt
    if (target === null) return
    const content = interrupted ? target.interruptedBlocks() : target.blocks()
    const payload = {
      turn,
      step,
      message: createAssistantMessage({ content, source }),
      ...(interrupted ? { interrupted: true } : {}),
      stream: target.stream(),
      ...(messageUsage === undefined ? {} : { usage: messageUsage }),
    }
    try {
      target.settle('assistant/message', () => commitSurface('assistant/message', payload))
    } finally {
      attempt = null
    }
    if (content.length > 0) modelSteps += 1
  }

  /** Settle the open attempt that has no visible block with native log-only semantics. */
  const settleLogOnlyAttempt = (): void => {
    const target = attempt
    if (target === null) return
    if (target.chunkCount === 0) {
      target.abandon()
      attempt = null
      return
    }
    const stream = target.stream()
    try {
      target.settle('assistant/attempt', () => commitAttempt({ turn, step, stream }))
    } finally {
      attempt = null
    }
  }

  /** Record one tool result exactly once; `failure` forces an explicit failed settlement. */
  const settleCall = (call: AcpCall, failure?: { readonly code: string; readonly reason: string }): void => {
    if (call.settled) return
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
    openCalls.delete(state.acpToolCallId)
    const acpSessionId = options.getAcpSessionId?.()
    if (options.brainReader !== undefined && acpSessionId !== undefined && isSubagentOrSwarmTool(state)) {
      options.brainReader.recordToolUpdate({ dshSessionId, acpSessionId, state, meta: result.presentation })
    }
    maybeCloseStep()
  }

  /** Settle every call this step advertised but never reported, as an explicit failure. */
  const settleUnsettled = (failure: { readonly code: string; readonly reason: string }): void => {
    for (const id of [...openCalls]) {
      const call = calls.get(id)
      if (call !== undefined) settleCall(call, isTerminalStatus(call.state.status) ? undefined : failure)
    }
  }

  /** Close the open step; every call it advertised is already resolved by construction. */
  const closeStep = (): void => {
    if (!stepOpen) return
    if (attempt !== null) {
      attempt.abandon()
      attempt = null
    }
    appendEvent('step/end', { turn, step })
    stepOpen = false
  }

  /** Replay queued deltas into the freshly opened step's attempt. */
  const pushBuffered = (): void => {
    const queued = buffered
    buffered = []
    for (const delta of queued) {
      if (attempt === null) {
        buffered.push(delta)
        continue
      }
      if (delta.kind === 'reasoning') attempt.pushThought(delta.text)
      else attempt.pushText(delta.text)
    }
  }

  /** Settle every advertised call whose terminal state arrived while it waited for a step. */
  const settleTerminalCalls = (): void => {
    for (const id of [...openCalls]) {
      const call = calls.get(id)
      if (call !== undefined && isTerminalStatus(call.state.status)) settleCall(call)
    }
  }

  /**
   * Close the next sequential step for text or calls queued behind a committed
   * message: replay the text, advertise the waiting calls, and settle any of them
   * that already reached a terminal status (an already-terminal call still gets its
   * own step, its one message, its tool/call, and its result before step/end).
   */
  const flushNextStep = (): void => {
    if (buffered.length === 0 && pending.length === 0) return
    openNextStep()
    pushBuffered()
    if (pending.length > 0) commitBatch(ZERO_STEP_USAGE)
    settleTerminalCalls()
  }

  /** Close the finished step and open the next one only when content is waiting. */
  const maybeCloseStep = (): void => {
    if (finishing || !stepOpen || attempt !== null || openCalls.size > 0) return
    closeStep()
    flushNextStep()
  }

  const failedTailInput = (): FailedTailInput => ({
    failure: appendFailure,
    turnCommitted,
    stepOpen,
    unresolvedCall: hasUnresolvedCall(calls.values()),
  })

  const failedTailOps: FailedTailOps = {
    turn,
    get step(): number { return step },
    session,
    appendEvent,
    markStepClosed: () => { stepOpen = false },
    markTurnLeftOpen: () => markTurnLeftOpen(session),
    markEnded: () => { ended = true },
  }

  const closeFailedTurn = (): FailedTailPlan => closeFailedTail(failedTailInput(), failedTailOps)
  const abandonFailedTail = (): never => abandonFailedTailPolicy(failedTailInput(), failedTailOps)
  /** Stream one visible or reasoning delta; content after a committed message waits for the next step. */
  const pushDelta = (kind: 'reasoning' | 'text', text: string): void => {
    if (!text) return
    ensureStep()
    if (pending.length > 0 && attempt !== null) commitBatch(ZERO_STEP_USAGE)
    if (attempt === null) {
      buffered.push({ kind, text })
      return
    }
    if (kind === 'reasoning') attempt.pushThought(text)
    else attempt.pushText(text)
  }

  const declareCall = (state: MergedAcpToolState): AcpCall => {
    const existing = calls.get(state.acpToolCallId)
    if (existing !== undefined) return existing
    const call: AcpCall = { state, settled: false }
    calls.set(state.acpToolCallId, call)
    pending.push(call)
    ensureStep()
    return call
  }

  /** Fold one tool update; the first update for a declared call closes its batch. */
  const applyCallUpdate = (update: ToolCallUpdate): void => {
    const existing = calls.get(update.toolCallId)
    if (existing?.settled === true) return
    if (existing === undefined) {
      const fresh = declareCall(createFallbackToolState(update))
      if (attempt !== null) commitBatch(ZERO_STEP_USAGE)
      if (isTerminalStatus(fresh.state.status)) settleCall(fresh)
      return
    }
    applyToolUpdate(existing.state, update)
    // The call waits for the next step when this step's one message already committed.
    if (existing.advertised === undefined && attempt !== null) commitBatch(ZERO_STEP_USAGE)
    if (isTerminalStatus(existing.state.status)) settleCall(existing)
  }

  const handleUpdate = (update: SessionUpdate): void => {
    // After the first append failure no further event may touch this tail at all.
    if (!started || finishing || ended || appendFailure !== undefined) return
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
        // A declaration alone never closes the lazy batch: the first update (or an
        // already-terminal declaration) advertises every call the round declared.
        const call = declareCall(createToolState(update))
        if (attempt !== null && isTerminalStatus(call.state.status)) {
          commitBatch(ZERO_STEP_USAGE)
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
          // ACP reports context occupancy here, not per-call token consumption.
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

  /** The finish paths own turn closure; build them once every live operation exists. */
  const { completeTurn, failTurn } = createAcpTurnTail({
    ctx,
    agent,
    dshSessionId,
    turn,
    modelId: options.modelId,
    appendEvent,
    emitAgentError,
    beginFinish: () => { finishing = true },
    appendFailed: () => appendFailure !== undefined,
    dropPendingCalls: () => { pending = [] },
    markEnded: () => { ended = true },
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
  })

  const startTurn = (message: UserMessage, preamble?: AcpTurnStartPreamble): void => {
    if (started || ended) return
    started = true
    turnStartedAt = Date.now()
    try {
      appendEvent('turn/start', { turn })
      turnCommitted = true
      openStep()
      if (preamble?.systemMessage) appendEvent('system/message', { turn, step, message: preamble.systemMessage }, 'append')
      appendEvent('user/message', message, 'append')
      for (const ctxMsg of preamble?.contextMessages ?? []) appendEvent('user/message', ctxMsg, 'append')
      if (preamble?.requestHeader) appendEvent('request/header', preamble.requestHeader)
      startAttempt()
    } catch (error: unknown) {
      ended = true
      const failure = appendFailure
      if (failure === undefined) throw error
      if (turnCommitted && closeFailedTurn() === 'left-open') markTurnLeftOpen(session)
      throw failure.error
    }
  }

  return { get step() { return step }, startTurn, handleUpdate, completeTurn, failTurn }
}
