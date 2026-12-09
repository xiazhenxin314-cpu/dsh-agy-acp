/**
 * Shared contract between the host and the client for the AGY resume notice and
 * the native background wait job.
 *
 * The notice row answers only "why did this turn start": AGY emitted updates
 * again while a parked prompt waited for background work. It deliberately does
 * NOT claim that a subagent finished — the measured wire facts (W-9) show the
 * main agent resumes from a quiet wait without any subagent-settled frame.
 *
 * The host writes it as the first `user/message` of the resumed turn with
 * `source.kind === AGY_NOTICE_SOURCE`; history seeding for AGY must filter that
 * kind out so the notice is never forwarded to AGY.
 *
 * @module shared/agy-notices
 */

/** Producer kind of the plugin's resume notice (`user/message.source.kind`). */
export const AGY_NOTICE_SOURCE = 'agy-acp/notice'

/** Same bound as DSH's `CONTEXT_SUMMARY_MAX_CHARS`: the durable one-line account. */
export const AGY_NOTICE_MAX_CHARS = 120

/** Native `ctx.jobs` producer kind of the "still waiting" background job. */
export const AGY_WAIT_JOB_KIND = 'agy-wait'

/** Fallback label of the wait job when AGY reported no subagent role. */
export const AGY_WAIT_JOB_LABEL = '等待后台子代理'

/** Source shape written on the resumed turn's first user message. */
export interface AgyNoticeSource {
  readonly kind: typeof AGY_NOTICE_SOURCE
  readonly form: 'notice'
  /** One-line account (<= {@link AGY_NOTICE_MAX_CHARS}). */
  readonly summary: string
  /** Subagent role AGY reported for the settled `invoke_subagent`, when any. */
  readonly role?: string
  /** How long the parked prompt waited, for the notice's second half. */
  readonly waitDurationMs?: number
}

/** Optional facts a caller may put in the notice; both are untrusted AGY text / a host measurement. */
export interface AgyNoticeInput {
  readonly role?: string | undefined
  readonly waitDurationMs?: number | undefined
}

const ROLE_MAX_CHARS = 40

/** Collapse control characters/newlines and bound an AGY-supplied role. */
export function normalizeAgyRole(role: string | undefined): string | undefined {
  if (typeof role !== 'string') return undefined
  const flat = role.replace(/\s+/gu, ' ').trim()
  if (flat.length === 0) return undefined
  const chars = Array.from(flat)
  if (chars.length <= ROLE_MAX_CHARS) return flat
  return `${chars.slice(0, ROLE_MAX_CHARS - 1).join('')}…`
}

/** Clamp a summary to the durable bound without splitting a surrogate pair. */
export function clampAgySummary(summary: string): string {
  const chars = Array.from(summary)
  if (chars.length <= AGY_NOTICE_MAX_CHARS) return summary
  return `${chars.slice(0, AGY_NOTICE_MAX_CHARS - 1).join('')}…`
}

/** `1 分 20 秒` / `8 秒` / `2 小时 5 分`; negative or NaN input reads as `0 秒`. */
export function formatAgyWaitDuration(waitDurationMs: number): string {
  const finite = Number.isFinite(waitDurationMs) ? waitDurationMs : 0
  const totalSeconds = Math.max(0, Math.round(finite / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours} 小时 ${minutes} 分`
  if (minutes > 0) return seconds > 0 ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分`
  return `${seconds} 秒`
}

/**
 * The notice's one-line account: why the resumed turn exists.
 * "AGY 已恢复响应" states the measured fact (updates resumed); "有更新" avoids
 * claiming that the subagent itself completed.
 */
export function agyNoticeSummary(input: AgyNoticeInput = {}): string {
  const role = normalizeAgyRole(input.role)
  const base = role === undefined
    ? 'AGY 已恢复响应 · 后台等待有更新'
    : `AGY 已恢复响应 · 子代理「${role}」有更新`
  const wait = input.waitDurationMs !== undefined && Number.isFinite(input.waitDurationMs)
    ? ` · 等待 ${formatAgyWaitDuration(input.waitDurationMs)}`
    : ''
  return clampAgySummary(`${base}${wait}`)
}

/** Build the resume notice source (the caller still supplies the message content). */
export function agyNoticeSource(input: AgyNoticeInput = {}): AgyNoticeSource {
  const role = normalizeAgyRole(input.role)
  return {
    kind: AGY_NOTICE_SOURCE,
    form: 'notice',
    summary: agyNoticeSummary(input),
    ...(role === undefined ? {} : { role }),
    ...(input.waitDurationMs === undefined ? {} : { waitDurationMs: Math.max(0, input.waitDurationMs) }),
  }
}

/** Native job label shown while the parked prompt waits. */
export function agyWaitJobLabel(role?: string): string {
  const normalized = normalizeAgyRole(role)
  return clampAgySummary(normalized === undefined ? AGY_WAIT_JOB_LABEL : `等待子代理「${normalized}」`)
}

/** Type guard for consumers that only have `unknown` source data. */
export function isAgyNoticeSource(value: unknown): value is AgyNoticeSource {
  if (value === null || typeof value !== 'object') return false
  const source = value as { kind?: unknown; form?: unknown; summary?: unknown }
  return source.kind === AGY_NOTICE_SOURCE && source.form === 'notice' && typeof source.summary === 'string'
}
