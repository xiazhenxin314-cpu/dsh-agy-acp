/**
 * Per-ACP-request ledger for AGY's mid-turn per-step token usage.
 *
 * The ACP wire reports consumption once, on the `PromptResponse`; AGY also writes
 * every model call's exact buckets to its local database while the turn is still
 * running (W-14/W-15). This module turns those rows into `TokenUsage` for the step
 * that just completed, then reconciles the sum against the authoritative response:
 *
 * - no row at an observed round boundary -> stop attributing individual steps for this request;
 *   a late write cannot be safely matched to the next round. Totals still reconcile;
 * - malformed row -> the source is disabled and warned, no counts are claimed;
 * - at the end, `reconcile(parsed)` returns only the non-negative remainder for
 *   the turn's accounting message (rule 5 of the approved design).
 *
 * One cursor belongs to one ACP prompt request, not to one DSH turn: after a soft
 * yield the same request resumes in a new turn, and resuming with the same cursor
 * keeps one ledger so steps are never counted twice. Create it before sending the
 * prompt (the baseline skips older model calls), pass it to every turn of that
 * request, and call `reconcile(undefined)` on intermediate turn ends.
 *
 * @module host/journal/step-usage
 */
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type { AcpParsedTurnUsage } from '../acp/turn-helpers.js'
import {
  readAgyModelStepAfter,
  readAgyModelStepBaseline,
  type AgyConversationDbOptions,
  type AgyModelStepRead,
} from '../acp/conversation-db.js'

/** Why the local per-step source was turned off for a request or shared scope. */
export type StepUsageDisableReason = 'invalid-step' | 'negative-remainder' | 'inconsistent-total'

/**
 * Mutable circuit-breaker switch for the local data source. Each request
 * defaults to its own isolated instance so one anomalous turn never poisons
 * other sessions; callers may still pass a shared instance explicitly.
 */
export interface StepUsageSource {
  disabled: boolean
  reason?: StepUsageDisableReason
}

export function createStepUsageSource(): StepUsageSource {
  return { disabled: false }
}

export interface StepUsageOptions {
  /** AGY data root, for fixtures; defaults to `~/.gemini/antigravity-cli`. */
  readonly dataRoot?: string
  /** Optional source switch to share; defaults to a fresh per-request switch. */
  readonly source?: StepUsageSource
  /** Receives one line when the source is disabled. */
  readonly onWarning?: (message: string) => void
  /**
   * Set only when the caller knows this ACP request is the session's first:
   * an unreadable pre-prompt baseline then cannot hide older rows, so zero is
   * safe. Without it an unreadable baseline falls back to prompt totals.
   */
  readonly fresh?: boolean
}

/** Why `reconcile` produced no/partial remainder. */
export type StepUsageReconcileReason =
  | 'source-disabled'
  | 'no-authoritative'
  | 'no-steps'
  | 'unknown-baseline'
  | 'negative-remainder'
  | 'inconsistent-total'

export interface StepUsageReconcile {
  /**
   * Usage for the turn's final accounting message, or `undefined` to omit it.
   * When nothing was attributed to a step this is the full prompt response,
   * so a turn never loses its usage because the local source is unavailable.
   */
  readonly remainder: TokenUsage | undefined
  /** True only when at least one step was attributed and no bucket contradicts the response. */
  readonly matched: boolean
  readonly disabled: boolean
  readonly reason?: StepUsageReconcileReason
}

export interface StepUsageCursor {
  readonly acpSessionId: string
  /** Model calls attributed so far for this request. */
  readonly steps: number
  readonly disabled: boolean
  /** Usage for the next completed model call, or `undefined` when none is available yet. */
  takeStep(): TokenUsage | undefined
  /** Fold the request's authoritative response buckets into the ledger. */
  reconcile(authoritative: AcpParsedTurnUsage | undefined): StepUsageReconcile
}

interface Ledger {
  inputTokens: number
  cachedReadTokens: number
  outputTokens: number
  reasoningTokens: number
  totalTokens: number
  steps: number
}

/** Project the authoritative response buckets without inventing any. */
function usageFromParsed(parsed: AcpParsedTurnUsage): TokenUsage {
  return {
    inputTokens: parsed.inputTokens,
    outputTokens: parsed.outputTokens,
    totalTokens: parsed.totalTokens,
    ...(parsed.cachedReadTokens === undefined ? {} : { cacheReadTokens: parsed.cachedReadTokens }),
    ...(parsed.cachedWriteTokens === undefined ? {} : { cacheWriteTokens: parsed.cachedWriteTokens }),
    ...(parsed.thoughtTokens === undefined ? {} : { reasoningTokens: parsed.thoughtTokens }),
  }
}

function warn(options: StepUsageOptions, message: string): void {
  try {
    options.onWarning?.(message)
  } catch {
    // A logging hook must never break accounting.
  }
}

function disable(source: StepUsageSource, reason: StepUsageDisableReason, options: StepUsageOptions): void {
  if (source.disabled) return
  source.disabled = true
  source.reason = reason
  warn(options, `agy-acp: per-step usage disabled (${reason}); prompt totals stay authoritative`)
}

/**
 * Open the ledger for one ACP prompt request.
 *
 * Reads the current model-call high-water mark before the prompt is sent, so
 * steps from earlier requests on the same ACP session are never attributed
 * again. Never throws; an unreadable database simply yields no per-step data.
 */
export function createStepUsageCursor(
  acpSessionId: string,
  options: StepUsageOptions = {},
): StepUsageCursor {
  const source = options.source ?? createStepUsageSource()
  const dbOptions: AgyConversationDbOptions | undefined =
    options.dataRoot === undefined ? undefined : { dataRoot: options.dataRoot }
  let lastIndex = 0
  let baselineUnknown = false
  let missedRound = false
  try {
    const baseline = readAgyModelStepBaseline(acpSessionId, dbOptions)
    if (baseline.kind === 'known') {
      lastIndex = baseline.index
    } else if (baseline.kind === 'absent') {
      // No file at the expected path, so it cannot hide older rows; if AGY
      // creates it later every row belongs to this request.
      lastIndex = 0
    } else if (options.fresh !== true) {
      // A present but unreadable database could hold earlier requests' rows.
      baselineUnknown = true
    }
  } catch {
    if (options.fresh !== true) baselineUnknown = true
  }
  const ledger: Ledger = {
    inputTokens: 0,
    cachedReadTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    steps: 0,
  }

  const takeStep = (): TokenUsage | undefined => {
    if (source.disabled || baselineUnknown || missedRound) return undefined
    let read: AgyModelStepRead
    try {
      read = readAgyModelStepAfter(acpSessionId, lastIndex, dbOptions)
    } catch {
      missedRound = true
      return undefined
    }
    if (read.kind === 'none') {
      missedRound = true
      return undefined
    }
    if (read.kind === 'unknown') {
      missedRound = true
      warn(
        options,
        `agy-acp: per-step usage read failed (${read.reason}); falling back to prompt totals for this request`,
      )
      return undefined
    }
    if (read.kind === 'invalid') {
      // Advance past the bad row so it is not retried every step, then stop claiming.
      lastIndex = read.index
      disable(source, 'invalid-step', options)
      return undefined
    }
    const step = read.step
    lastIndex = step.index
    ledger.inputTokens += step.inputTokens
    ledger.cachedReadTokens += step.cachedReadTokens
    ledger.outputTokens += step.outputTokens
    ledger.reasoningTokens += step.reasoningTokens
    ledger.totalTokens += step.totalTokens
    ledger.steps += 1
    return {
      inputTokens: step.inputTokens,
      outputTokens: step.outputTokens,
      totalTokens: step.totalTokens,
      cacheReadTokens: step.cachedReadTokens,
      reasoningTokens: step.reasoningTokens,
    }
  }

  const reconcile = (authoritative: AcpParsedTurnUsage | undefined): StepUsageReconcile => {
    if (authoritative === undefined) {
      // Soft yield: the ACP request is still running; keep the ledger for the next turn.
      return { remainder: undefined, matched: false, disabled: source.disabled, reason: 'no-authoritative' }
    }
    if (ledger.steps === 0) {
      // Nothing was attributed to a step, so the prompt response is the only
      // claim and handing back all of it cannot double count. This stays true
      // when the source is disabled or the baseline is unknown: the caller can
      // keep writing turn usage without losing a later turn's totals.
      const reason: StepUsageReconcileReason = source.disabled
        ? 'source-disabled'
        : baselineUnknown ? 'unknown-baseline' : 'no-steps'
      return { remainder: usageFromParsed(authoritative), matched: false, disabled: source.disabled, reason }
    }
    if (source.disabled) {
      // Steps were already claimed; a full response remainder would double count
      // and the partial ledger is not trustworthy enough to subtract.
      return { remainder: undefined, matched: false, disabled: true, reason: 'source-disabled' }
    }
    if (baselineUnknown) {
      // Unreachable: an unknown baseline never attributes a step.
      return { remainder: undefined, matched: false, disabled: false, reason: 'unknown-baseline' }
    }
    const remIn = authoritative.inputTokens - ledger.inputTokens
    const remOut = authoritative.outputTokens - ledger.outputTokens
    const remRead = authoritative.cachedReadTokens === undefined
      ? undefined
      : authoritative.cachedReadTokens - ledger.cachedReadTokens
    const remWrite = authoritative.cachedWriteTokens === undefined
      ? undefined
      : authoritative.cachedWriteTokens
    const remThought = authoritative.thoughtTokens === undefined
      ? undefined
      : authoritative.thoughtTokens - ledger.reasoningTokens
    if (
      remIn < 0 || remOut < 0
      || (remRead !== undefined && remRead < 0)
      || (remWrite !== undefined && remWrite < 0)
      || (remThought !== undefined && remThought < 0)
    ) {
      disable(source, 'negative-remainder', options)
      return { remainder: undefined, matched: false, disabled: true, reason: 'negative-remainder' }
    }
    const remTotal = authoritative.totalTokens - ledger.totalTokens
    const knownRemainder = remIn + remOut + (remRead ?? 0) + (remWrite ?? 0)
    const exactTotal = remRead !== undefined && remWrite !== undefined
    const consistent = Number.isSafeInteger(remTotal) && remTotal >= 0
      && (exactTotal ? remTotal === knownRemainder : remTotal >= knownRemainder)
    if (!consistent) {
      disable(source, 'inconsistent-total', options)
      return { remainder: undefined, matched: false, disabled: true, reason: 'inconsistent-total' }
    }
    const remainder: TokenUsage = {
      inputTokens: remIn,
      outputTokens: remOut,
      totalTokens: remTotal,
      ...(remRead === undefined ? {} : { cacheReadTokens: remRead }),
      ...(remWrite === undefined ? {} : { cacheWriteTokens: remWrite }),
      ...(remThought === undefined ? {} : { reasoningTokens: remThought }),
    }
    return { remainder, matched: true, disabled: false }
  }

  return {
    acpSessionId,
    get steps() { return ledger.steps },
    get disabled() { return source.disabled },
    takeStep,
    reconcile,
  }
}
