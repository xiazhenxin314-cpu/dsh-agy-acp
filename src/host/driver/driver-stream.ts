/** Live agent/assistant-stream emitter, DSH SessionEvent recorder, and ACP update router for AcpAgentDriver. */
import { randomUUID } from 'node:crypto'
import type { PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk'
import type { Context } from '@deepseek-ai/cordis'
import { emitAgentEvent, type Agent, type AgentSubjectEvent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  AssistantStreamAccumulator,
  createAssistantMessage,
  createToolResultMessage,
  createUserMessage,
  type AssistantStreamRecord,
  type ContentBlock as DshContentBlock,
  type LlmAttemptId,
  type StreamChunk,
  type ToolCallId,
} from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { AGY_PROVIDER_ID } from '../../shared/constants.js'
import { buildNativePresentationMeta, buildNativeToolArgs, resolveNativeToolName } from '../acp/native-tool-bridge.js'
import { applyToolUpdate, buildPresentationMeta, createToolState, type MergedAcpToolState } from '../acp/tool-mapper.js'
import { createFallbackToolState, extractContentText, isSubagentOrSwarmTool, parsePromptResponseUsage, parseUsageUpdate } from '../acp/turn-helpers.js'
import { recordAgyContextUsage, recordAgyTurnTelemetry } from '../telemetry/projection.js'
import type { AgyBrainReader } from '../workbench/brain-reader.js'

export interface SessionAppendLike {
  append(type: string, data: unknown, options?: { ignorable?: boolean; surfaceOp?: 'append' }): unknown
}

export function emitAgentSafe<K extends AgentSubjectEvent>(
  ctx: Context,
  agent: Agent,
  eventName: K,
  payload: Record<string, unknown>,
): void {
  try {
    if (typeof (ctx as unknown as { events?: { dispatch?: unknown } })?.events?.dispatch === 'function') {
      emitAgentEvent(ctx, agent, eventName, payload as never)
      return
    }
    const agentCtx = (agent as unknown as { ctx?: { emit?: (name: string, data: unknown) => void } }).ctx
    if (typeof agentCtx?.emit === 'function') {
      agentCtx.emit(eventName, { ...payload, agent })
      return
    }
    const rootCtx = ctx as unknown as { emit?: (name: string, data: unknown) => void }
    if (typeof rootCtx?.emit === 'function') rootCtx.emit(eventName, { ...payload, agent })
  } catch {
    // Best-effort event notifications must never fail the turn.
  }
}

export function createLiveStreamEmitter(
  ctx: Context,
  agent: Agent,
  turn: number,
  step: number,
  nextRevision: () => number,
) {
  const attemptId = brandString<LlmAttemptId>(randomUUID())
  const accumulator = new AssistantStreamAccumulator()
  let chunkIndex = 0
  let blockIndex = 0
  let openBlockType: 'reasoning' | 'text' | null = null
  let openBlockText = ''
  let started = false
  let ended = false

  const emitChunk = (chunk: StreamChunk): void => {
    const timed = accumulator.push({ time: Date.now(), chunk })
    emitAgentSafe(ctx, agent, 'agent/assistant-stream', {
      frame: { type: 'chunk', attemptId, revision: nextRevision(), index: chunkIndex++, time: timed.time, chunk: timed.chunk },
    })
  }
  const start = (): void => {
    if (started || ended) return
    started = true
    emitAgentSafe(ctx, agent, 'agent/assistant-stream', {
      frame: { type: 'start', attemptId, revision: nextRevision(), turn, step },
    })
  }
  const closeOpenBlock = (): void => {
    if (openBlockType === null) return
    emitChunk({ type: 'block-end', index: blockIndex - 1, block: { type: openBlockType, text: openBlockText } as DshContentBlock })
    openBlockType = null
    openBlockText = ''
  }
  const pushDelta = (blockType: 'reasoning' | 'text', text: string): void => {
    if (!text) return
    start()
    if (openBlockType !== blockType) {
      closeOpenBlock()
      openBlockType = blockType
      openBlockText = ''
      emitChunk({ type: 'block-start', index: blockIndex++, blockType })
    }
    openBlockText += text
    emitChunk(blockType === 'reasoning'
      ? { type: 'reasoning-delta', index: blockIndex - 1, text }
      : { type: 'text-delta', index: blockIndex - 1, text })
  }

  return {
    start,
    pushThought: (text: string) => pushDelta('reasoning', text),
    pushText: (text: string) => pushDelta('text', text),
    closeOpenBlock,
    snapshotStream: (): AssistantStreamRecord[] => [...accumulator.snapshot()],
    endCommitted: (seq: number): void => {
      if (ended) return
      start()
      closeOpenBlock()
      ended = true
      emitAgentSafe(ctx, agent, 'agent/assistant-stream', {
        frame: {
          type: 'end',
          attemptId,
          revision: nextRevision(),
          index: chunkIndex,
          outcome: { kind: 'committed', eventType: 'assistant/message', seq: SessionSeq(seq) },
        },
      })
    },
    endAbandoned: (): void => {
      if (!started || ended) return
      closeOpenBlock()
      ended = true
      emitAgentSafe(ctx, agent, 'agent/assistant-stream', {
        frame: { type: 'end', attemptId, revision: nextRevision(), index: chunkIndex, outcome: { kind: 'abandoned' } },
      })
    },
  }
}

export type LiveStreamEmitter = ReturnType<typeof createLiveStreamEmitter>

function buildAssistantBlocks(reasoningText: string, answerText: string): DshContentBlock[] {
  const blocks: DshContentBlock[] = []
  if (reasoningText.trim()) blocks.push({ type: 'reasoning', text: reasoningText })
  if (answerText.trim()) blocks.push({ type: 'text', text: answerText })
  return blocks
}

export function createTurnSessionRecorder(opts: {
  ctx: Context
  agent: Agent
  session: SessionAppendLike
  dshSessionId: string
  turnNumber: number
  stepNumber: number
  brainReader: AgyBrainReader
  liveStream: LiveStreamEmitter
  getAcpSessionId: () => string | undefined
}) {
  const toolStates = new Map<string, MergedAcpToolState>()
  const emittedCalls = new Set<string>()
  const settledResults = new Set<string>()

  const appendSafe = (type: string, data: unknown, options?: { ignorable?: boolean; surfaceOp?: 'append' }): unknown => {
    try {
      return options ? opts.session.append(type, data, options) : opts.session.append(type, data)
    } catch (err) {
      opts.ctx.logger?.warn?.(`dsh-agy-acp: failed to append "${type}" event:`, err)
      return undefined
    }
  }

  const recordToolCall = (state: MergedAcpToolState): void => {
    if (emittedCalls.has(state.acpToolCallId)) return
    emittedCalls.add(state.acpToolCallId)
    opts.liveStream.closeOpenBlock()
    const toolName = resolveNativeToolName(state)
    appendSafe('tool/call', {
      turn: opts.turnNumber,
      step: opts.stepNumber,
      callId: brandString<ToolCallId>(state.acpToolCallId),
      name: toolName,
      arguments: JSON.stringify(buildNativeToolArgs(toolName, state)),
    })
  }

  const recordToolResult = (state: MergedAcpToolState): void => {
    if (settledResults.has(state.acpToolCallId)) return
    settledResults.add(state.acpToolCallId)
    const baseMeta = buildPresentationMeta(state)
    const toolName = resolveNativeToolName(state)
    const nativeMeta = buildNativePresentationMeta(toolName, state, baseMeta)
    const isError = state.status === 'failed'
    const body = baseMeta.outputText?.trim() || baseMeta.title || ''
    const text = toolName === 'read' && typeof nativeMeta.path === 'string' && body && !body.startsWith('<path>')
      ? `<path>${nativeMeta.path}</path>\n<type>file</type>\n<content>\n${body}\n</content>`
      : body

    appendSafe('tool/result', {
      turn: opts.turnNumber,
      step: opts.stepNumber,
      message: createToolResultMessage({ callId: brandString<ToolCallId>(state.acpToolCallId), content: [{ type: 'text', text }], isError }),
      ...(isError ? { error: { name: 'AcpToolError', code: 'ACP_TOOL_FAILED', reason: body || state.title } } : {}),
      meta: nativeMeta as unknown as JsonValue,
    }, { surfaceOp: 'append' })

    const acpSessionId = opts.getAcpSessionId()
    if (isSubagentOrSwarmTool(state) && acpSessionId) {
      opts.brainReader.recordToolUpdate({ dshSessionId: opts.dshSessionId, acpSessionId, state, meta: baseMeta })
    }
  }

  const recordAssistantMessage = (blocks: DshContentBlock[], modelId: string | undefined, interrupted: boolean): number => {
    const committed = appendSafe('assistant/message', {
      turn: opts.turnNumber,
      step: opts.stepNumber,
      message: createAssistantMessage({
        content: blocks,
        source: { provider: AGY_PROVIDER_ID, model: modelId ?? AGY_PROVIDER_ID },
      }),
      stream: opts.liveStream.snapshotStream(),
      ...(interrupted ? { interrupted: true } : {}),
    }, { surfaceOp: 'append' })
    return committed && typeof committed === 'object' && typeof (committed as { seq?: unknown }).seq === 'number'
      ? (committed as { seq: number }).seq
      : 0
  }

  return {
    toolStates,
    recordToolCall,
    recordToolResult,
    recordUserTurnStart: (content: DshContentBlock[]) => {
      appendSafe('turn/start', { turn: opts.turnNumber })
      appendSafe('user/message', createUserMessage({ content, source: { kind: 'user' } }), { surfaceOp: 'append' })
      appendSafe('step/start', { turn: opts.turnNumber, step: opts.stepNumber })
    },
    completeTurn: (info: {
      response: PromptResponse
      aborted: boolean
      reasoningText: string
      answerText: string
      modelId: string | undefined
      startedAt: number
      contextUsed: number | null
      contextSize: number | null
    }) => {
      for (const st of toolStates.values()) {
        if (!settledResults.has(st.acpToolCallId)) {
          st.status = info.response.stopReason === 'cancelled' ? 'failed' : 'completed'
          recordToolResult(st)
        }
      }
      const parsedUsage = parsePromptResponseUsage(info.response)
      if (parsedUsage) {
        const elapsed = Math.max(0, Date.now() - info.startedAt)
        recordAgyTurnTelemetry({
          session: opts.agent.session,
          dshSessionId: opts.dshSessionId,
          turnId: `${opts.dshSessionId}:${opts.turnNumber}`,
          turnIndex: opts.turnNumber,
          modelId: info.modelId ?? null,
          steps: 1,
          usage: parsedUsage,
          llmMs: elapsed,
          ttftMs: null,
          decodeMs: elapsed,
          contextUsed: info.contextUsed,
          contextSize: info.contextSize,
        })
      }
      const blocks = buildAssistantBlocks(info.reasoningText, info.answerText)
      if (blocks.length > 0) {
        opts.liveStream.closeOpenBlock()
        opts.liveStream.endCommitted(recordAssistantMessage(blocks, info.modelId, info.aborted))
      } else {
        opts.liveStream.endAbandoned()
      }
      appendSafe('step/end', { turn: opts.turnNumber, step: opts.stepNumber })
      appendSafe('turn/end', {
        turn: opts.turnNumber,
        reason: info.aborted ? { kind: 'aborted', reason: { kind: 'user' } } : { kind: 'completed' },
      })
    },
    failTurn: (info: {
      err: unknown
      aborted: boolean
      reasoningText: string
      answerText: string
      modelId: string | undefined
    }) => {
      opts.liveStream.endAbandoned()
      const blocks = buildAssistantBlocks(info.reasoningText, info.answerText)
      if (blocks.length > 0) recordAssistantMessage(blocks, info.modelId, true)
      appendSafe('step/end', { turn: opts.turnNumber, step: opts.stepNumber })
      appendSafe('turn/end', {
        turn: opts.turnNumber,
        reason: info.aborted
          ? { kind: 'aborted', reason: { kind: 'user' } }
          : { kind: 'error', error: { code: 'ACP_DRIVER_ERROR', message: info.err instanceof Error ? info.err.message : String(info.err) } },
      })
    },
  }
}

export function createAcpUpdateHandler(opts: {
  dshSessionId: string
  modelId: string | undefined
  liveStream: LiveStreamEmitter
  recorder: ReturnType<typeof createTurnSessionRecorder>
  onThought: (chunk: string) => void
  onText: (chunk: string) => void
  onContextUsage: (used: number, size: number) => void
}): (update: SessionUpdate) => void {
  return (update: SessionUpdate): void => {
    switch (update.sessionUpdate) {
      case 'agent_thought_chunk': {
        const chunk = extractContentText(update.content)
        if (chunk) { opts.onThought(chunk); opts.liveStream.pushThought(chunk) }
        return
      }
      case 'agent_message_chunk': {
        const chunk = extractContentText(update.content)
        if (chunk) { opts.onText(chunk); opts.liveStream.pushText(chunk) }
        return
      }
      case 'tool_call': {
        const st = createToolState(update)
        opts.recorder.toolStates.set(st.acpToolCallId, st)
        opts.recorder.recordToolCall(st)
        if (st.status === 'completed' || st.status === 'failed') opts.recorder.recordToolResult(st)
        return
      }
      case 'tool_call_update': {
        let st = opts.recorder.toolStates.get(update.toolCallId)
        if (!st) {
          st = createFallbackToolState(update)
          opts.recorder.toolStates.set(st.acpToolCallId, st)
          opts.recorder.recordToolCall(st)
        } else {
          applyToolUpdate(st, update)
        }
        if (st.status === 'completed' || st.status === 'failed') opts.recorder.recordToolResult(st)
        return
      }
      case 'usage_update': {
        const parsed = parseUsageUpdate(update)
        if (parsed) {
          opts.onContextUsage(parsed.used, parsed.size)
          recordAgyContextUsage(opts.dshSessionId, { used: parsed.used, size: parsed.size, ...(opts.modelId ? { modelId: opts.modelId } : {}) })
        }
        return
      }
    }
  }
}
