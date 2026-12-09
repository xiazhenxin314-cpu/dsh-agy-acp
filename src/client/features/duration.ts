/**
 * Localized wait/call durations shared by the panel rows, the subagent card and
 * the continuation notice. Rounded to whole seconds: a measured subagent call
 * lives 3-37 ms on the wire (W-9) and must never read as background waiting.
 *
 * @module client/features/duration
 */
import type { AgyTranslate } from '../messages.js'

/** Format a non-negative millisecond span as localized seconds or minutes. */
export function formatDurationMs(ms: number, t: AgyTranslate): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return t('duration.seconds', { seconds })
  return t('duration.minutes', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 })
}
