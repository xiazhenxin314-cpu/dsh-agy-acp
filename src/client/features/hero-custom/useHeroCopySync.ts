import { useEffect, useRef, type RefObject } from 'react'
import type { RuntimeFamily } from '../../../shared/family.js'

const FADE_OUT_MS = 170
const COLLAPSE_MS = 130
const CARET_LINGER_MS = 140
const FADING_CLASS = 'agy-acp-hero-copy-fading'
const CARET_CLASS = 'agy-acp-hero-caret'

interface HeroCopyTarget {
  readonly groupEl: HTMLElement | null
  readonly titleSpan: HTMLElement
  readonly badgeSpan: HTMLElement | null
}

interface HeroCopyAnchor {
  readonly target: HeroCopyTarget
}

const MAX_TITLE_TEXT = 160
const MAX_BADGE_TEXT = 64
const HERO_MARK_SLOT = '[data-slot="conversation.hero.brand.mark"]'

function isFloatingCaret(el: Element | null): boolean {
  if (!el) return false
  return typeof el.classList?.contains === 'function'
    ? el.classList.contains(CARET_CLASS)
    : typeof el.className === 'string' && el.className.split(/\s+/).includes(CARET_CLASS)
}

function isTextBearingElement(el: HTMLElement | null): el is HTMLElement {
  if (!el || el.firstElementChild || isFloatingCaret(el)) return false
  if (typeof el.textContent !== 'string') return false
  const text = el.textContent.trim()
  return (el.dataset?.agyNativeText !== undefined || text.length > 0) && text.length <= MAX_TITLE_TEXT
}

function copySpanOf(group: Element, edge: 'first' | 'last'): HTMLElement | null {
  let child = (edge === 'first' ? group.firstElementChild : group.lastElementChild) as HTMLElement | null
  while (child) {
    if (!isFloatingCaret(child)) {
      if (isTextBearingElement(child)) return child
      break
    }
    child = (edge === 'first' ? child.nextElementSibling : child.previousElementSibling) as HTMLElement | null
  }
  const self = group as HTMLElement
  return isTextBearingElement(self) ? self : null
}

function resolveHeroObserveScope(markEl: HTMLElement | null, groupEl: HTMLElement | null): Element | null {
  const slotEl = markEl?.closest?.(HERO_MARK_SLOT) as HTMLElement | null | undefined
  if (groupEl) {
    if (slotEl && groupEl.contains?.(slotEl)) return groupEl
    const parent = groupEl.parentElement
    if (parent && !parent.hasAttribute?.('data-conversation-content') && parent.tagName !== 'HTML' && parent.tagName !== 'BODY') {
      return parent
    }
    return groupEl
  }
  const slotParent = slotEl?.parentElement
  if (slotParent && slotParent.tagName !== 'HTML' && slotParent.tagName !== 'BODY') return slotParent
  return markEl?.closest?.('[data-conversation-content]') ?? null
}

function recordsTouchHeroGroup(records: readonly MutationRecord[], group: HTMLElement): boolean {
  const groupParent = group.parentElement
  for (const rec of records) {
    const target = rec.target as Node | null
    if (target && (target === group || group.contains?.(target) || (rec.type === 'childList' && target === groupParent))) return true
  }
  return false
}

/**
 * Resolve the headline spans by walking outward from the brand-mark slot instead of
 * assuming one fixed sibling wrapper. The host may insert display:contents slot
 * wrappers or re-render the title group, and both must still resolve.
 */
function findHeroCopyAnchor(markEl: HTMLElement | null): HeroCopyAnchor | null {
  if (!markEl) return null
  const slotEl = markEl.closest?.(HERO_MARK_SLOT) as HTMLElement | null | undefined
  if (!slotEl) return null
  let branch: Element | null = slotEl
  for (let depth = 0; branch?.parentElement && depth < 6; depth += 1) {
    const parent: Element = branch.parentElement
    for (let sibling: Element | null = branch.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
      const titleSpan = copySpanOf(sibling, 'first')
      if (!titleSpan || !titleSpan.textContent?.trim()) continue
      const badgeCandidate = copySpanOf(sibling, 'last')
      const badgeText = badgeCandidate?.textContent?.trim() ?? ''
      const badgeSpan = badgeCandidate && badgeCandidate !== titleSpan && badgeText && badgeText.length <= MAX_BADGE_TEXT
        ? badgeCandidate
        : null
      const groupEl = (titleSpan.parentElement as HTMLElement | null) ?? (sibling as HTMLElement)
      return { target: { groupEl, titleSpan, badgeSpan } }
    }
    branch = parent
  }
  return null
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function easeOutQuart(t: number): number {
  return 1 - Math.pow(1 - t, 4)
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
}

function syncRoleAttribute(target: HeroCopyTarget, isAgy: boolean) {
  if (target.groupEl?.dataset) target.groupEl.dataset.agyHeroGroup = 'true'
  target.titleSpan.dataset.agyHeroTitle = 'true'
  if (target.badgeSpan) target.badgeSpan.dataset.agyHeroBadge = 'true'

  if (isAgy) {
    target.titleSpan.dataset.agyHeroRole = 'title'
    if (target.badgeSpan) target.badgeSpan.dataset.agyHeroRole = 'badge'
  } else {
    delete target.titleSpan.dataset.agyHeroRole
    if (target.badgeSpan) delete target.badgeSpan.dataset.agyHeroRole
  }
}

function resolveDesiredText(el: HTMLElement | null, customValue: string, isAgy: boolean) {
  if (!el) return null
  const nextCustom = isAgy ? customValue.trim() : ''
  const currentText = el.textContent ?? ''
  const appliedText = el.dataset.agyAppliedText
  const wasApplied = el.dataset.agyCustomApplied === 'true'
  if (!wasApplied || currentText !== appliedText) el.dataset.agyNativeText = currentText
  const nativeText = el.dataset.agyNativeText ?? currentText
  const wantsCustom = nextCustom.length > 0 && nextCustom !== nativeText
  const targetText = wantsCustom ? nextCustom : nativeText
  return { currentText, targetText, wantsCustom, wasApplied, nextCustom }
}

function commitTextState(
  el: HTMLElement | null,
  targetText: string,
  wantsCustom: boolean,
  nextCustom: string,
) {
  if (!el) return
  if (el.textContent !== targetText) el.textContent = targetText
  el.classList.remove(FADING_CLASS)
  if (wantsCustom) {
    el.dataset.agyCustomApplied = 'true'
    el.dataset.agyAppliedText = nextCustom
  } else {
    delete el.dataset.agyCustomApplied
    delete el.dataset.agyAppliedText
  }
}

function canRunCenterOutLayout(titleSpan: HTMLElement): boolean {
  return typeof requestAnimationFrame === 'function'
    && typeof titleSpan.getBoundingClientRect === 'function'
    && Boolean(titleSpan.style)
    && typeof document !== 'undefined'
    && typeof document.createElement === 'function'
}

function resetInlineMotionStyles(el: HTMLElement | null) {
  if (!el?.style) return
  el.style.width = ''
  el.style.overflow = ''
  el.style.whiteSpace = ''
  el.style.display = ''
  el.style.opacity = ''
}

function removeFloatingCaret(groupEl: HTMLElement | null) {
  const existing = groupEl?.querySelector?.(`.${CARET_CLASS}`)
  existing?.remove?.()
}

function ensureFloatingCaret(groupEl: HTMLElement | null): HTMLElement | null {
  if (!groupEl || typeof document === 'undefined' || typeof document.createElement !== 'function') return null
  const existing = groupEl.querySelector?.(`.${CARET_CLASS}`) as HTMLElement | null
  if (existing) return existing
  const caret = document.createElement('span')
  caret.className = CARET_CLASS
  caret.setAttribute('aria-hidden', 'true')
  groupEl.appendChild(caret)
  return caret
}

function syncTextFallback(
  el: HTMLElement | null,
  customValue: string,
  isAgy: boolean,
  instant: boolean,
  timers: Set<ReturnType<typeof setTimeout>>,
) {
  const resolved = resolveDesiredText(el, customValue, isAgy)
  if (!el || !resolved) return
  const { targetText, wantsCustom, wasApplied, nextCustom } = resolved
  if (!wantsCustom && !wasApplied) return

  if (el.textContent === targetText) {
    commitTextState(el, targetText, wantsCustom, nextCustom)
    return
  }
  if (instant) {
    commitTextState(el, targetText, wantsCustom, nextCustom)
    return
  }

  el.classList.add(FADING_CLASS)
  const timer = setTimeout(() => {
    timers.delete(timer)
    commitTextState(el, targetText, wantsCustom, nextCustom)
  }, FADE_OUT_MS)
  timers.add(timer)
}

function restoreElement(el: HTMLElement | null) {
  if (!el) return
  el.classList.remove(FADING_CLASS)
  resetInlineMotionStyles(el)
  delete el.dataset.agyHeroRole
  delete el.dataset.agyHeroTitle
  delete el.dataset.agyHeroBadge
  if (el.dataset.agyCustomApplied === 'true' && el.dataset.agyNativeText !== undefined) {
    el.textContent = el.dataset.agyNativeText
  }
  delete el.dataset.agyCustomApplied
  delete el.dataset.agyAppliedText
}

export function useHeroCopySync(
  markRef: RefObject<HTMLElement | null>,
  family: RuntimeFamily,
  heroTitle: string,
  heroBadge: string,
  staticVisualMode: boolean,
  themeKey?: string,
  enabled = true,
) {
  const lastTargetRef = useRef<HeroCopyTarget | null>(null)
  const prevSignatureRef = useRef<string | null>(null)

  useEffect(() => {
    if (!enabled) {
      const target = lastTargetRef.current
      if (target?.groupEl) delete target.groupEl.dataset.agyHeroGroup
      restoreElement(target?.titleSpan ?? null)
      restoreElement(target?.badgeSpan ?? null)
      lastTargetRef.current = null
      prevSignatureRef.current = null
      return
    }
    let disposed = false
    // Effect-local in-flight state for the Plan A collapse/expand. The observer path must
    // never restart it: that churn re-arms the observer and starves the microtask queue.
    let animating = false
    let pendingResync = false
    const timers = new Set<ReturnType<typeof setTimeout>>()
    const rafs = new Set<number>()
    const instant = staticVisualMode || prefersReducedMotion()
    const isAgy = family === 'agy-acp'
    const customTitle = isAgy ? heroTitle.trim() : ''
    const customBadge = isAgy ? heroBadge.trim() : ''
    const signature = `${family}:${themeKey ?? ''}`
    const themeSwitched = prevSignatureRef.current !== null && prevSignatureRef.current !== signature
    prevSignatureRef.current = signature

    const cancelPending = (cleanDom = false) => {
      animating = false
      pendingResync = false
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
      for (const id of rafs) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id)
      }
      rafs.clear()
      if (cleanDom) {
        const active = lastTargetRef.current
        if (active) {
          resetInlineMotionStyles(active.titleSpan)
          active.titleSpan.classList.remove(FADING_CLASS)
          active.badgeSpan?.classList.remove(FADING_CLASS)
          removeFloatingCaret(active.groupEl)
        }
      }
    }

    const apply = (animateSwitch: boolean) => {
      if (disposed) return
      const anchor = findHeroCopyAnchor(markRef.current)
      if (anchor) lastTargetRef.current = anchor.target
      const fallback = lastTargetRef.current
      const target = anchor?.target
        ?? (fallback && fallback.titleSpan.isConnected !== false ? fallback : null)
      if (!target) return

      syncRoleAttribute(target, isAgy)

      const titleRes = resolveDesiredText(target.titleSpan, heroTitle, isAgy)
      const badgeRes = resolveDesiredText(target.badgeSpan, heroBadge, isAgy)
      const titleChanged = Boolean(titleRes && target.titleSpan.textContent !== titleRes.targetText)
      const badgeChanged = Boolean(badgeRes && target.badgeSpan && target.badgeSpan.textContent !== badgeRes.targetText)

      if (instant) {
        resetInlineMotionStyles(target.titleSpan)
        removeFloatingCaret(target.groupEl)
        if (titleRes && (titleRes.wantsCustom || titleRes.wasApplied || titleChanged)) {
          commitTextState(target.titleSpan, titleRes.targetText, titleRes.wantsCustom, titleRes.nextCustom)
        }
        if (badgeRes && target.badgeSpan && (badgeRes.wantsCustom || badgeRes.wasApplied || badgeChanged)) {
          commitTextState(target.badgeSpan, badgeRes.targetText, badgeRes.wantsCustom, badgeRes.nextCustom)
        }
        return
      }

      if (!canRunCenterOutLayout(target.titleSpan)) {
        syncTextFallback(target.titleSpan, heroTitle, isAgy, false, timers)
        syncTextFallback(target.badgeSpan, heroBadge, isAgy, false, timers)
        return
      }

      if (!animateSwitch && !titleChanged && !badgeChanged) {
        if (titleRes && (titleRes.wantsCustom || titleRes.wasApplied)) {
          commitTextState(target.titleSpan, titleRes.targetText, titleRes.wantsCustom, titleRes.nextCustom)
        }
        if (badgeRes && target.badgeSpan && (badgeRes.wantsCustom || badgeRes.wasApplied)) {
          commitTextState(target.badgeSpan, badgeRes.targetText, badgeRes.wantsCustom, badgeRes.nextCustom)
        }
        return
      }

      // Plan A: optical-centered collapse -> swap -> continuous center-out expand
      // Caret and floating badge are out-of-flow (0px width) so zero end-of-animation jitter occurs.
      const titleEl = target.titleSpan
      const badgeEl = target.badgeSpan
      cancelPending(true)
      animating = true
      const startWidth = titleEl.getBoundingClientRect().width
      const nextTitleText = titleRes?.targetText ?? (titleEl.textContent ?? '')
      const chars = Array.from(nextTitleText)
      const expandMs = Math.min(390, Math.max(280, chars.length * 46))

      if (badgeEl) badgeEl.classList.add(FADING_CLASS)
      const caret = ensureFloatingCaret(target.groupEl)

      titleEl.style.display = 'inline-block'
      titleEl.style.overflow = 'hidden'
      titleEl.style.whiteSpace = 'nowrap'
      titleEl.style.width = `${startWidth.toFixed(2)}px`

      let phase: 'collapse' | 'expand' = 'collapse'
      let targetWidth = startWidth
      let badgeShown = false
      let lastFrame: number | null = null
      let elapsed = 0

      const tick = (now: number) => {
        if (disposed) return
        // Keep the collapse/expand phases visible even after a stalled theme repaint.
        if (lastFrame !== null) {
          elapsed += Math.min(40, Math.max(0, now - lastFrame))
          if (caret && elapsed <= 40) caret.dataset.active = 'true'
        }
        lastFrame = now

        if (elapsed < COLLAPSE_MS) {
          const p = easeInOutCubic(Math.max(0, elapsed / COLLAPSE_MS))
          titleEl.style.width = `${Math.max(0, startWidth * (1 - p)).toFixed(2)}px`
          titleEl.style.opacity = String((1 - p * 0.88).toFixed(3))
          const id = requestAnimationFrame(tick)
          rafs.add(id)
          return
        }

        if (phase === 'collapse') {
          phase = 'expand'
          if (titleRes) {
            commitTextState(titleEl, titleRes.targetText, titleRes.wantsCustom, titleRes.nextCustom)
          }
          if (badgeRes && badgeEl) {
            if (badgeEl.textContent !== badgeRes.targetText) badgeEl.textContent = badgeRes.targetText
            if (badgeRes.wantsCustom) {
              badgeEl.dataset.agyCustomApplied = 'true'
              badgeEl.dataset.agyAppliedText = badgeRes.nextCustom
            } else {
              delete badgeEl.dataset.agyCustomApplied
              delete badgeEl.dataset.agyAppliedText
            }
          }
          titleEl.style.width = 'auto'
          targetWidth = titleEl.getBoundingClientRect().width || startWidth
          titleEl.style.width = '0px'
          titleEl.style.opacity = '1'
        }

        const rawT = Math.min(1, Math.max(0, (elapsed - COLLAPSE_MS) / expandMs))
        const e = easeOutQuart(rawT)
        titleEl.style.width = `${(targetWidth * e).toFixed(2)}px`

        if (!badgeShown && rawT >= 0.78) {
          badgeShown = true
          badgeEl?.classList.remove(FADING_CLASS)
        }

        if (rawT < 1) {
          const id = requestAnimationFrame(tick)
          rafs.add(id)
        } else {
          animating = false
          resetInlineMotionStyles(titleEl)
          badgeEl?.classList.remove(FADING_CLASS)
          const t1 = setTimeout(() => {
            timers.delete(t1)
            if (disposed) return
            if (caret) delete caret.dataset.active
            const t2 = setTimeout(() => {
              timers.delete(t2)
              if (!disposed) removeFloatingCaret(target.groupEl)
            }, 160)
            timers.add(t2)
          }, CARET_LINGER_MS)
          timers.add(t1)
          if (pendingResync) {
            pendingResync = false
            apply(false)
          }
        }
      }

      const id = requestAnimationFrame(tick)
      rafs.add(id)
    }

    apply(themeSwitched)

    if ((customTitle.length === 0 && customBadge.length === 0) || typeof MutationObserver !== 'function') {
      return () => {
        disposed = true
        cancelPending(true)
      }
    }
    let scheduled = false
    const observer = new MutationObserver((records) => {
      if (scheduled || disposed) return
      const markEl = markRef.current
      if (!markEl || markEl.isConnected === false) return
      const current = lastTargetRef.current
      if (current?.groupEl?.isConnected && records.length > 0 && !recordsTouchHeroGroup(records, current.groupEl)) {
        return
      }
      scheduled = true
      queueMicrotask(() => {
        scheduled = false
        if (disposed || !markRef.current || markRef.current.isConnected === false) return
        const active = lastTargetRef.current
        const activeConnected = Boolean(active
          && active.titleSpan.isConnected !== false
          && active.badgeSpan?.isConnected !== false)
        const titleApplied = customTitle.length === 0 || active?.titleSpan.textContent === customTitle
        const badgeApplied = customBadge.length === 0
          || !active?.badgeSpan
          || active.badgeSpan.textContent === customBadge
        if (activeConnected && titleApplied && badgeApplied) return
        // Defer rather than drop host rewrites; the caret may disappear before cleanup.
        if (animating) {
          pendingResync = true
          return
        }
        apply(false)
      })
    })
    const scopeEl = resolveHeroObserveScope(markRef.current, lastTargetRef.current?.groupEl ?? null)
    if (scopeEl) observer.observe(scopeEl, { childList: true, subtree: true, characterData: true })

    return () => {
      disposed = true
      observer.disconnect()
      cancelPending(true)
    }
  }, [markRef, family, heroTitle, heroBadge, staticVisualMode, themeKey, enabled])

  useEffect(() => () => {
    const target = findHeroCopyAnchor(markRef.current)?.target ?? lastTargetRef.current
    if (!target) return
    removeFloatingCaret(target.groupEl)
    if (target.groupEl?.dataset) delete target.groupEl.dataset.agyHeroGroup
    restoreElement(target.titleSpan)
    restoreElement(target.badgeSpan)
  }, [markRef])
}
