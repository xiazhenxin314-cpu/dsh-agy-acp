/**
 * Pure static/0-GPU motion policy evaluator and zero-timer media/visibility observer.
 * Evaluates reduced motion, high contrast, forced colors, page visibility, theme activity,
 * settling phase, and explicit staticVisualMode uniformly across JS and CSS.
 */

export interface MotionMediaSnapshot {
  readonly prefersReducedMotion: boolean
  readonly prefersContrastMore: boolean
  readonly forcedColors: boolean
  readonly documentHidden: boolean
}

export interface MotionPolicyInput extends Partial<MotionMediaSnapshot> {
  readonly staticVisualMode?: boolean
  readonly themeActive?: boolean
  readonly settling?: boolean
  readonly visible?: boolean
}

export interface MotionPolicyResult {
  readonly staticMode: boolean
  readonly motionAllowed: boolean
  readonly reducedMotion: boolean
  readonly highContrast: boolean
  readonly forcedColors: boolean
  readonly documentHidden: boolean
}

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'
const CONTRAST_MORE_QUERY = '(prefers-contrast: more)'
const FORCED_COLORS_QUERY = '(forced-colors: active)'

function matchMediaFlag(query: string): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return Boolean(window.matchMedia(query)?.matches)
  } catch {
    return false
  }
}

export function readMotionMediaSnapshot(): MotionMediaSnapshot {
  return {
    prefersReducedMotion: matchMediaFlag(REDUCED_MOTION_QUERY),
    prefersContrastMore: matchMediaFlag(CONTRAST_MORE_QUERY),
    forcedColors: matchMediaFlag(FORCED_COLORS_QUERY),
    documentHidden: typeof document !== 'undefined' && document.visibilityState === 'hidden',
  }
}

export function readDocumentStaticFlag(): boolean {
  if (typeof document === 'undefined') return false
  return document.documentElement?.getAttribute('data-agy-static') === 'true'
}

export function isMotionStatic(input: MotionPolicyInput): boolean {
  const staticVisualMode = Boolean(input.staticVisualMode)
  const prefersReducedMotion = Boolean(input.prefersReducedMotion)
  const prefersContrastMore = Boolean(input.prefersContrastMore)
  const forcedColors = Boolean(input.forcedColors)
  const documentHidden = Boolean(input.documentHidden)
  const themeActive = input.themeActive ?? true
  const settling = Boolean(input.settling)
  const visible = input.visible ?? true

  return (
    staticVisualMode
    || prefersReducedMotion
    || prefersContrastMore
    || forcedColors
    || documentHidden
    || !themeActive
    || settling
    || !visible
  )
}

export function evaluateMotionPolicy(input: MotionPolicyInput): MotionPolicyResult {
  const reducedMotion = Boolean(input.prefersReducedMotion)
  const highContrast = Boolean(input.prefersContrastMore)
  const forcedColors = Boolean(input.forcedColors)
  const documentHidden = Boolean(input.documentHidden)
  const staticMode = isMotionStatic(input)

  return {
    staticMode,
    motionAllowed: !staticMode,
    reducedMotion,
    highContrast,
    forcedColors,
    documentHidden,
  }
}

function attachMediaListener(query: string, listener: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {}
  let mql: MediaQueryList | undefined
  try {
    mql = window.matchMedia(query)
  } catch {
    return () => {}
  }
  if (!mql) return () => {}
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', listener)
    return () => mql?.removeEventListener('change', listener)
  }
  if (typeof mql.addListener === 'function') {
    mql.addListener(listener)
    return () => mql?.removeListener(listener)
  }
  return () => {}
}

/**
 * Subscribe to reduced-motion, high-contrast, forced-colors, and document visibility
 * changes without polling or background timers.
 */
export function observeMotionMedia(onChange: (snapshot: MotionMediaSnapshot) => void): () => void {
  let active = true
  let previous = readMotionMediaSnapshot()

  const emitIfChanged = () => {
    if (!active) return
    const next = readMotionMediaSnapshot()
    if (
      next.prefersReducedMotion === previous.prefersReducedMotion
      && next.prefersContrastMore === previous.prefersContrastMore
      && next.forcedColors === previous.forcedColors
      && next.documentHidden === previous.documentHidden
    ) {
      return
    }
    previous = next
    onChange(next)
  }

  const cleanups = [
    attachMediaListener(REDUCED_MOTION_QUERY, emitIfChanged),
    attachMediaListener(CONTRAST_MORE_QUERY, emitIfChanged),
    attachMediaListener(FORCED_COLORS_QUERY, emitIfChanged),
  ]

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', emitIfChanged)
    cleanups.push(() => document.removeEventListener('visibilitychange', emitIfChanged))
  }

  return () => {
    active = false
    for (const cleanup of cleanups) cleanup()
  }
}
