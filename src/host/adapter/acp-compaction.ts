/**
 * DSH `/compact` for AGY sessions, served by the AGY conversation's OWN compaction.
 *
 * DSH's `BasicCompactionEngine` asks `ctx.llm.stream({ provider, model, purpose: 'compaction' })`
 * for a summary (`compaction-basic/src/summarizer.ts`). `dsh-agy-acp` registers no
 * `LlmAdapter`, so this interceptor answers that one request: it sends the exact
 * `/compact` prompt to the CURRENT ACP session (never a temporary session, never a
 * transcript injection, never a tool-capable summarizer session), waits for AGY to
 * settle, then reads the summary AGY wrote into its own local conversation database
 * (`steps.step_type = 23`, `<summary>` - wire facts W-18/W-20/W-21).
 *
 * Fail closed: an unreadable baseline, a missing/empty summary, no new compaction step,
 * a busy agent, or a foreign summary route all raise instead of inventing a checkpoint,
 * so DSH records `compaction/end {error}` and keeps its history unchanged. No other
 * model is ever used for an AGY session.
 *
 * Cancellation is fenced like the parked-prompt path: the ACP request is never aborted
 * locally, so a new prompt can never race a `/compact` AGY is still running. The peer's
 * own response confirms settlement; without it the binding is retired first.
 *
 * @module host/adapter/acp-compaction
 */

import type { ContentBlock as AcpContentBlock, PromptResponse } from '@agentclientprotocol/sdk'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { GenerateOptions, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import { AGY_PROVIDER_ID } from '../../shared/constants.js'
import type { SessionCallbacks } from '../acp/agent-link-helpers.js'
import type { AgyCompactionBaseline } from '../acp/conversation-db.js'
import { parsePromptResponseUsage, type AcpParsedTurnUsage } from '../acp/turn-helpers.js'
import { AcpCancelUnconfirmedError, DEFAULT_CANCEL_ACK_MS } from '../acp/cancel-error.js'

/** The exact prompt AGY's own compaction entry point expects; nothing else is sent. */
export const AGY_COMPACT_PROMPT = '/compact'

/** Bound for one `/compact` turn; W-18 measured ~10s on a moderate context. */
export const AGY_COMPACT_TIMEOUT_MS = 180_000

/**
 * One acquired AGY conversation. `release` only drops what this compaction acquired
 * (a `session/load`); it never closes the conversation or spawns a new session.
 */
export interface AcpCompactionConversation {
  readonly acpSessionId: string
  /** One `/compact` request. The caller owns cancellation (see {@link retire}). */
  prompt(prompt: readonly AcpContentBlock[]): Promise<PromptResponse>
  /** ACP `session/cancel` notification; the peer still owes a prompt response. */
  cancel(): Promise<void>
  registerSession(callbacks: SessionCallbacks): () => void
  /** Strict latest-compaction baseline (empty history is distinct from unreadable). */
  readCompactionBaseline(): AgyCompactionBaseline
  /** Whether any model step (`step_type = 15`) exists strictly after `index`; `undefined` if unreadable. */
  hasModelStepAfter?(index: number): boolean | undefined
  /** Fence and drop this session's binding after an UNCONFIRMED cancellation. */
  retire(): Promise<void>
  /** Drop anything acquired for this compaction; never closes the conversation. */
  release(): void
}

export interface AcpCompactionLogger {
  warn(message: string): void
  debug?(message: string): void
}

/** One-shot authorization for adopting an autonomous mid-turn AGY compaction step. */
export interface MidTurnCompactionCandidate {
  readonly acpSessionId: string
  readonly baselineStepIndex: number
  readonly stepIndex: number
}

export interface AcpCompactionDeps {
  readonly ctx: Context
  /** True only for sessions whose durable engine is AGY; a DSH session never matches. */
  readonly isAgySession: (dshSessionId: string) => boolean
  readonly getAgent: (dshSessionId: string) => Agent | undefined
  /**
   * Acquire the AGY conversation that owns this session. Must prefer the live
   * binding (including a bridged isolated-HOME link) and may `session/load` the
   * saved ACP session on a native link; it must never create a new session and
   * raises a descriptive error when no legal conversation exists.
   */
  readonly resolveConversation: (agent: Agent, signal: AbortSignal) => Promise<AcpCompactionConversation>
  readonly promptTimeoutMs?: number
  /** Bound on the peer's settlement after an ACP `session/cancel` (default 5000ms). */
  readonly cancelAckTimeoutMs?: number
  /** Consume one-shot mid-turn adoption candidate; absent for manual `/compact` and pressure triggers. */
  readonly consumeMidTurnCandidate?: (dshSessionId: string) => MidTurnCompactionCandidate | undefined
  readonly logger?: AcpCompactionLogger
}

/** One expected, classified compaction failure; DSH records it as a failed summary. */
export class AgyCompactionError extends Error {
  override readonly name = 'AgyCompactionError'
}

/** Map AGY's authoritative prompt-response counters onto DSH `TokenUsage`. */
function tokenUsageFromAcp(parsed: AcpParsedTurnUsage): TokenUsage {
  return {
    inputTokens: parsed.inputTokens,
    outputTokens: parsed.outputTokens,
    totalTokens: parsed.totalTokens,
    ...(parsed.cachedReadTokens === undefined ? {} : { cacheReadTokens: parsed.cachedReadTokens }),
    ...(parsed.cachedWriteTokens === undefined ? {} : { cacheWriteTokens: parsed.cachedWriteTokens }),
    ...(parsed.thoughtTokens === undefined ? {} : { reasoningTokens: parsed.thoughtTokens }),
  }
}

/** Read the strict baseline, treating any reader failure as "unknown". */
function readBaseline(conversation: AcpCompactionConversation): AgyCompactionBaseline {
  try {
    return conversation.readCompactionBaseline()
  } catch {
    return { kind: 'unknown' }
  }
}

/** Resolve true when `promise` settles within `timeoutMs` (settlement, not success). */
function settlesWithin(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => { resolve(false) }, timeoutMs)
    timer.unref?.()
    const finish = (): void => { clearTimeout(timer); resolve(true) }
    void promise.then(finish, finish)
  })
}

function abortedFinish(message: string): StreamChunk {
  return { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message } } }
}

/** Surface one expected failure through the stream protocol so DSH classifies it. */
function failingSummary(error: Error): AsyncIterable<StreamChunk> {
  return (async function* (): AsyncGenerator<StreamChunk> {
    throw error
  })()
}

/** Outcome of one `/compact` request: its response, or a cancellation the peer confirmed. */
type CompactPromptOutcome =
  | { readonly kind: 'response'; readonly response: PromptResponse }
  | { readonly kind: 'cancelled' }

/**
 * Run exactly one `/compact` turn and wait for AGY to settle.
 *
 * The ACP request is never aborted locally: aborting the request while AGY keeps
 * compacting is exactly the race the next prompt must never inherit. Instead a
 * `session/cancel` goes out and only the peer's own response confirms settlement.
 * Without that confirmation the binding is retired (fenced and dropped) first.
 */
async function runCompactPrompt(
  conversation: AcpCompactionConversation,
  dshSessionId: string,
  outerSignal: AbortSignal | undefined,
  timeoutMs: number,
  cancelAckMs: number,
): Promise<CompactPromptOutcome> {
  const controller = new AbortController()
  const seconds = Math.round(timeoutMs / 1000)
  const timeoutError = new AgyCompactionError(
    `AGY /compact did not settle within ${seconds}s; no checkpoint was written.`,
  )
  const timer = setTimeout(() => controller.abort(timeoutError), timeoutMs)
  timer.unref?.()
  const forwardAbort = (): void => controller.abort(outerSignal?.reason)
  outerSignal?.addEventListener('abort', forwardAbort, { once: true })
  let cancelSent = false
  const sendCancel = (): void => {
    if (cancelSent) return
    cancelSent = true
    void conversation.cancel().catch(() => {})
  }
  const unregister = conversation.registerSession({
    // `/compact` is silent on the wire; any text frame is not the summary and is dropped.
    onUpdate: () => {},
    onPermission: async (request) => {
      const reject = request.options.find((option) => option.kind === 'reject_once')
        ?? request.options.find((option) => option.kind === 'reject_always')
      return reject
        ? { outcome: { outcome: 'selected', optionId: reject.optionId } }
        : { outcome: { outcome: 'cancelled' } }
    },
  })
  try {
    const promptTask = conversation.prompt([{ type: 'text', text: AGY_COMPACT_PROMPT }])
    const first = await new Promise<'settled' | 'aborted'>((resolve) => {
      let decided = false
      const decide = (value: 'settled' | 'aborted'): void => {
        if (decided) return
        decided = true
        resolve(value)
      }
      void promptTask.then(() => decide('settled'), () => decide('settled'))
      if (controller.signal.aborted) decide('aborted')
      else controller.signal.addEventListener('abort', () => decide('aborted'), { once: true })
    })
    if (first === 'settled') return { kind: 'response', response: await promptTask }

    sendCancel()
    if (!await settlesWithin(promptTask, cancelAckMs)) {
      // Unconfirmed: fence and drop the binding BEFORE failing locally, so no later
      // prompt can be issued into a conversation AGY is still compacting.
      await conversation.retire()
      if (controller.signal.reason === timeoutError) {
        throw new AgyCompactionError(
          `AGY /compact did not settle within ${seconds}s and did not confirm cancellation; `
          + 'the AGY conversation was fenced and no checkpoint was written.',
        )
      }
      throw new AcpCancelUnconfirmedError(
        dshSessionId,
        conversation.acpSessionId,
        'timeout',
        { cause: controller.signal.reason },
      )
    }
    await promptTask.catch(() => undefined)
    return { kind: 'cancelled' }
  } finally {
    clearTimeout(timer)
    outerSignal?.removeEventListener('abort', forwardAbort)
    unregister()
  }
}

/**
 * Serve one DSH compaction summary from AGY's own compaction.
 *
 * The baseline is read before the prompt and again afterwards, and only a
 * compaction step created by THIS `/compact` may be used. Reusing an older step
 * (for example one AGY produced mid-turn, before later messages) would hand DSH a
 * summary that does not cover the span it is about to shadow, so it is refused.
 */
async function* streamSelfCompaction(
  deps: AcpCompactionDeps,
  options: GenerateOptions,
  dshSessionId: string,
): AsyncIterable<StreamChunk> {
  const signal = options.signal
  if (signal?.aborted) {
    yield abortedFinish('Compaction aborted.')
    return
  }
  const agent = deps.getAgent(dshSessionId)
  if (agent === undefined) {
    throw new AgyCompactionError('The AGY session for this compaction request is no longer loaded.')
  }
  if (agent.status !== 'idle') {
    throw new AgyCompactionError(
      'AGY compaction needs an idle agent; the current turn must settle before history can be compacted.',
    )
  }

  const conversation = await deps.resolveConversation(agent, signal ?? new AbortController().signal)
  try {
    const baseline = readBaseline(conversation)
    if (baseline.kind !== 'known') {
      throw new AgyCompactionError(
        `AGY compaction for ${conversation.acpSessionId} has no readable compaction baseline (`
          + `${baseline.kind === 'absent' ? 'no conversation database' : 'database unreadable'}); `
          + '/compact was not sent and no checkpoint was written (fail closed).',
      )
    }

    const candidate = deps.consumeMidTurnCandidate?.(dshSessionId)
    const adoptedSummary = candidate !== undefined
      && candidate.acpSessionId === conversation.acpSessionId
      && baseline.index === candidate.stepIndex
      && baseline.index > candidate.baselineStepIndex
      && conversation.hasModelStepAfter?.(baseline.index) === false
      ? (baseline.summary?.trim() ?? '')
      : ''
    if (adoptedSummary.length > 0) {
      deps.logger?.debug?.(
        `dsh-agy-acp: adopted verified mid-turn compaction step ${baseline.index} for ${conversation.acpSessionId}`,
      )
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: adoptedSummary }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: adoptedSummary } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }

    const outcome = await runCompactPrompt(
      conversation,
      dshSessionId,
      signal,
      deps.promptTimeoutMs ?? AGY_COMPACT_TIMEOUT_MS,
      deps.cancelAckTimeoutMs ?? DEFAULT_CANCEL_ACK_MS,
    )
    if (outcome.kind === 'cancelled' || signal?.aborted === true) {
      yield abortedFinish('Compaction aborted.')
      return
    }
    const { response } = outcome
    if (response.stopReason !== 'end_turn') {
      throw new AgyCompactionError(
        `AGY /compact ended with "${response.stopReason}" instead of end_turn; no checkpoint was written.`,
      )
    }

    const after = readBaseline(conversation)
    if (after.kind !== 'known') {
      throw new AgyCompactionError(
        `AGY compaction for ${conversation.acpSessionId} produced no readable compaction step (`
          + `${after.kind === 'absent' ? 'conversation database missing' : 'database unreadable'}); `
          + 'no checkpoint was written (fail closed).',
      )
    }
    if (after.index <= baseline.index) {
      throw new AgyCompactionError(
        `AGY compaction for ${conversation.acpSessionId} produced no NEW compaction step `
          + `(latest index ${after.index}, baseline ${baseline.index}); an older summary would not cover `
          + 'the span being compacted, so no checkpoint was written (fail closed).',
      )
    }
    const summary = after.summary?.trim() ?? ''
    if (summary.length === 0) {
      throw new AgyCompactionError(
        `AGY compaction step ${after.index} for ${conversation.acpSessionId} carries no <summary> text; `
          + 'no checkpoint was written (fail closed).',
      )
    }

    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: summary }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: summary } }
    const parsed = parsePromptResponseUsage(response)
    if (parsed !== undefined) yield { type: 'usage', usage: tokenUsageFromAcp(parsed) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  } finally {
    conversation.release()
  }
}

/** Explain why an AGY session may not be summarized by a different resolved route. */
function foreignRouteError(options: GenerateOptions): AgyCompactionError {
  return new AgyCompactionError(
    `This AGY session must be compacted by Antigravity's own /compact, but DSH routed the summary `
      + `request to "${String(options.provider)}/${String(options.model)}" (a summarizationProvider `
      + 'override). No checkpoint was written and no other model was used. Review the effective '
      + 'DSH compaction configuration (summarizationProvider/summarizationModel).',
  )
}

/**
 * Intercept DSH's compaction summary request for AGY sessions only.
 *
 * The gate is DSH's own closed purpose plus the session's durable engine: a request
 * whose route names another provider is refused rather than forwarded, because the
 * checkpoint records that route as the summary's provenance and the summary must come
 * from AGY's conversation itself.
 */
export function installAcpCompactionInterceptor(deps: AcpCompactionDeps): () => void {
  const on = deps.ctx.on as unknown as (
    event: 'llm/stream',
    listener: (options: GenerateOptions, next: () => AsyncIterable<StreamChunk>) => AsyncIterable<StreamChunk>,
  ) => () => void

  return on('llm/stream', (options, next) => {
    if (options.purpose !== 'compaction') return next()
    const sessionId = typeof options.sessionId === 'string' && options.sessionId.length > 0
      ? options.sessionId
      : undefined
    if (sessionId === undefined || !deps.isAgySession(sessionId)) return next()
    if (options.provider !== AGY_PROVIDER_ID) return failingSummary(foreignRouteError(options))
    return streamSelfCompaction(deps, options, sessionId)
  })
}
