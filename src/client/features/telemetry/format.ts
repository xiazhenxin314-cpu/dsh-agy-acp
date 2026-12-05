import { AGY_TELEMETRY_PROJECTION_NAME } from '../../../shared/constants.js'
import type { AgyTelemetryProjectionView, AgyTurnTelemetry } from '../../../shared/contracts.js'
import type { AgyTranslate } from '../../messages.js'

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    [AGY_TELEMETRY_PROJECTION_NAME]: AgyTelemetryProjectionView
  }
}

export interface ContextOccupancyView {
  readonly percent: number
  readonly usedTokens: number
  readonly contextWindow: number
}

/** Compact token formatting: 517 / 10.6K / 1.05M / 1.00M. */
export function formatCompactTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0'
  if (value < 1_000) return String(Math.round(value))
  if (value < 1_000_000) {
    const scaled = value / 1_000
    return `${scaled >= 100 ? Math.round(scaled) : Math.round(scaled * 10) / 10}K`
  }
  const scaled = value / 1_000_000
  if (scaled < 10) return `${scaled.toFixed(2)}M`
  return `${scaled >= 100 ? Math.round(scaled) : Math.round(scaled * 10) / 10}M`
}

/** Exact integer token count with 3-digit comma grouping. */
export function formatExactTokens(value: number): string {
  if (!Number.isFinite(value)) return '0'
  const rounded = Math.max(0, Math.round(value))
  return String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** Round a cache-read ratio to exact percentage units, with positive ties rounded up. */
function roundedPercentUnits(cacheReadTokens: number, denominator: number, decimalPlaces: 0 | 1): number {
  const unitsPerPercent = decimalPlaces === 0 ? 1 : 10
  const scale = unitsPerPercent * 100
  const doubledScale = scale * 2
  const denominatorQuotient = Math.floor(denominator / doubledScale)
  const denominatorRemainder = denominator % doubledScale
  let lower = 0
  let upper = scale
  while (lower < upper) {
    const candidate = Math.floor((lower + upper + 1) / 2)
    const factor = candidate * 2 - 1
    const threshold = factor * denominatorQuotient
      + Math.ceil((factor * denominatorRemainder) / doubledScale)
    if (cacheReadTokens >= threshold) lower = candidate
    else upper = candidate - 1
  }
  return lower
}

function displayPercentUnits(units: number, decimalPlaces: 0 | 1): string {
  if (decimalPlaces === 0) return String(units)
  const whole = Math.floor(units / 10)
  const tenths = units % 10
  return tenths === 0 ? String(whole) : `${whole}.${tenths}`
}

/**
 * Honest cache-hit percentage without rounding any partial hit up to 100%.
 * Mirrors DSH ui-chat's `formatCacheHitPercent` so 99.9% never fakes 100%.
 */
export function formatCacheHitPercent(
  cacheReadTokens: number,
  promptTokens: number,
  decimalPlaces: 0 | 1 = 0,
): string | null {
  if (!Number.isFinite(promptTokens) || promptTokens <= 0) return null
  const clampedRead = Math.max(0, Math.min(promptTokens, Math.round(cacheReadTokens)))
  const missedInputTokens = promptTokens - clampedRead
  if (missedInputTokens === 0) return '100'

  const roundedUnits = roundedPercentUnits(clampedRead, promptTokens, decimalPlaces)
  const fullHitUnits = decimalPlaces === 0 ? 100 : 1_000
  if (roundedUnits < fullHitUnits) return displayPercentUnits(roundedUnits, decimalPlaces)

  let distinguishingPlaces = 1
  let scaledDoubleGap = missedInputTokens * 200
  const denominatorTens = Math.floor(promptTokens / 10)
  while (scaledDoubleGap <= denominatorTens) {
    scaledDoubleGap *= 10
    distinguishingPlaces += 1
  }
  const denominatorOnes = promptTokens % 10
  let roundedLoss = 5
  for (let loss = 1; loss < 5; loss += 1) {
    const factor = loss * 2 + 1
    const threshold = factor * denominatorTens + Math.floor((factor * denominatorOnes) / 10)
    if (scaledDoubleGap <= threshold) {
      roundedLoss = loss
      break
    }
  }
  return `99.${'9'.repeat(distinguishingPlaces - 1)}${10 - roundedLoss}`
}

/** Whole-turn output decode rate in tokens/sec, or null when unmeasured. */
export function formatTokensPerSecond(decodeOutputTokens: number, decodeMs: number): string | null {
  if (!Number.isFinite(decodeMs) || decodeMs <= 0) return null
  if (!Number.isFinite(decodeOutputTokens) || decodeOutputTokens <= 0) return null
  const tps = decodeOutputTokens / (decodeMs / 1_000)
  if (!Number.isFinite(tps) || tps <= 0) return null
  return tps < 10 ? tps.toFixed(1) : String(Math.round(tps))
}

/** Compact duration: 12.4s under a minute, 2m42s from there on. */
export function formatDuration(ms: number, t: AgyTranslate): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0
  const seconds = safeMs / 1_000
  if (seconds < 60) {
    return t('telemetry.durationSeconds', { seconds: Math.round(seconds * 10) / 10 })
  }
  const whole = Math.round(seconds)
  return t('telemetry.durationMinutes', {
    minutes: Math.floor(whole / 60),
    seconds: whole % 60,
  })
}

/** Prompt-side billed input tokens across uncached, cache read, and cache write. */
export function billedInputTokens(
  telemetry: Pick<AgyTelemetryProjectionView, 'inputTokens' | 'cachedReadTokens' | 'cachedWriteTokens'>,
): number {
  return Math.max(0, telemetry.inputTokens) + Math.max(0, telemetry.cachedReadTokens) + Math.max(0, telemetry.cachedWriteTokens)
}

/** Compute live context occupancy percentage from ACP `usage_update` `{ used, size }`. */
export function computeContextOccupancy(
  contextUsed: number | null,
  contextSize: number | null,
): ContextOccupancyView | null {
  if (typeof contextUsed !== 'number' || typeof contextSize !== 'number') return null
  if (!Number.isFinite(contextUsed) || !Number.isFinite(contextSize) || contextSize <= 0 || contextUsed < 0) return null
  const percent = Math.min(100, Math.max(0, Math.round((contextUsed / contextSize) * 100)))
  return {
    percent,
    usedTokens: Math.round(contextUsed),
    contextWindow: Math.round(contextSize),
  }
}

/** Prefer whichever telemetry snapshot has fresher live or durable counts. */
export function pickTelemetry(
  projected: AgyTelemetryProjectionView | undefined,
  live: AgyTelemetryProjectionView | undefined,
): AgyTelemetryProjectionView | undefined {
  if (!projected) return live
  if (!live) return projected
  const projTime = projected.lastUpdatedAt ?? 0
  const liveTime = live.lastUpdatedAt ?? 0
  if (liveTime > projTime) return live
  if (live.turns > projected.turns || live.totalTokens > projected.totalTokens) return live
  if (live.contextUsed !== null && live.contextSize !== null && (projected.contextUsed === null || liveTime >= projTime)) {
    return {
      ...projected,
      contextUsed: live.contextUsed,
      contextSize: live.contextSize,
      steps: Math.max(projected.steps, live.steps),
    }
  }
  return projected
}

/** Lookup per-turn telemetry by turn number regardless of key scheme (`turnIndex` vs `turnId`). */
export function findTurnTelemetry(
  telemetry: AgyTelemetryProjectionView | undefined,
  turnNumber: number,
): AgyTurnTelemetry | undefined {
  if (!telemetry?.turnUsageByTurn) return undefined
  const byKey = telemetry.turnUsageByTurn[String(turnNumber)]
  if (byKey && byKey.turnIndex === turnNumber) return byKey
  return Object.values(telemetry.turnUsageByTurn).find(entry => entry.turnIndex === turnNumber)
}
