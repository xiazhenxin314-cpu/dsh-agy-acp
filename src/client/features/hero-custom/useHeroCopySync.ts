import { useEffect, useRef, type RefObject } from 'react'
import type { RuntimeFamily } from '../../../shared/family.js'

const FADE_OUT_MS = 170
const FADING_CLASS = 'agy-acp-hero-copy-fading'

interface HeroCopyTarget {
  readonly titleSpan: HTMLElement
  readonly badgeSpan: HTMLElement | null
}

interface HeroCopyAnchor {
  readonly target: HeroCopyTarget
}

const MAX_TITLE_TEXT = 160
const MAX_BADGE_TEXT = 64
const HERO_MARK_SLOT = '[data-slot="conversation.hero.brand.mark"]'

function isTextBearingElement(el: HTMLElement | null): el is HTMLElement {
  if (!el || el.firstElementChild) return false
  if (typeof el.textContent !== 'string') return false
  const text = el.textContent.trim()
  return (el.dataset?.agyNativeText !== undefined || text.length > 0) && text.length <= MAX_TITLE_TEXT
}

function copySpanOf(group: Element, edge: 'first' | 'last'): HTMLElement | null {
  const direct = (edge === 'first' ? group.firstElementChild : group.lastElementChild) as HTMLElement | null
  if (isTextBearingElement(direct)) return direct
  const self = group as HTMLElement
  return isTextBearingElement(self) ? self : null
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
      return { target: { titleSpan, badgeSpan } }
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

function syncRoleAttribute(target: HeroCopyTarget, isAgy: boolean) {
  if (isAgy) {
    target.titleSpan.dataset.agyHeroRole = 'title'
    if (target.badgeSpan) target.badgeSpan.dataset.agyHeroRole = 'badge'
  } else {
    delete target.titleSpan.dataset.agyHeroRole
    if (target.badgeSpan) delete target.badgeSpan.dataset.agyHeroRole
  }
}

function syncTextElement(
  el: HTMLElement | null,
  customValue: string,
  isAgy: boolean,
  instant: boolean,
  timers: Set<ReturnType<typeof setTimeout>>,
) {
  if (!el) return
  const nextCustom = isAgy ? customValue.trim() : ''
  const currentText = el.textContent ?? ''
  const appliedText = el.dataset.agyAppliedText
  const wasApplied = el.dataset.agyCustomApplied === 'true'
  // Only host-owned text may become the restore baseline. While our custom copy
  // is in place the element still shows that copy, so recapturing would make the
  // restore target our own (stale) custom text.
  if (!wasApplied || currentText !== appliedText) el.dataset.agyNativeText = currentText
  const nativeText = el.dataset.agyNativeText ?? currentText
  const wantsCustom = nextCustom.length > 0 && nextCustom !== nativeText

  if (!wantsCustom && !wasApplied) return

  const targetText = wantsCustom ? nextCustom : nativeText
  if (el.textContent === targetText) {
    el.classList.remove(FADING_CLASS)
    if (wantsCustom) {
      el.dataset.agyCustomApplied = 'true'
      el.dataset.agyAppliedText = nextCustom
    } else {
      delete el.dataset.agyCustomApplied
      delete el.dataset.agyAppliedText
    }
    return
  }

  const commit = () => {
    el.textContent = targetText
    el.classList.remove(FADING_CLASS)
    if (wantsCustom) {
      el.dataset.agyCustomApplied = 'true'
      el.dataset.agyAppliedText = nextCustom
    } else {
      delete el.dataset.agyCustomApplied
      delete el.dataset.agyAppliedText
    }
  }

  if (instant) {
    commit()
    return
  }

  el.classList.add(FADING_CLASS)
  const timer = setTimeout(() => {
    timers.delete(timer)
    commit()
  }, FADE_OUT_MS)
  timers.add(timer)
}

function restoreElement(el: HTMLElement | null) {
  if (!el) return
  el.classList.remove(FADING_CLASS)
  delete el.dataset.agyHeroRole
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
) {
  const lastTargetRef = useRef<HeroCopyTarget | null>(null)

  useEffect(() => {
    let disposed = false
    const timers = new Set<ReturnType<typeof setTimeout>>()
    const instant = staticVisualMode || prefersReducedMotion()
    const isAgy = family === 'agy-acp'
    const customTitle = isAgy ? heroTitle.trim() : ''
    const customBadge = isAgy ? heroBadge.trim() : ''

    const apply = () => {
      if (disposed) return
      const anchor = findHeroCopyAnchor(markRef.current)
      if (anchor) lastTargetRef.current = anchor.target
      const fallback = lastTargetRef.current
      const target = anchor?.target
        ?? (fallback && fallback.titleSpan.isConnected !== false ? fallback : null)
      if (!target) return
      syncRoleAttribute(target, isAgy)
      syncTextElement(target.titleSpan, heroTitle, isAgy, instant, timers)
      syncTextElement(target.badgeSpan, heroBadge, isAgy, instant, timers)
    }

    apply()

    // The host can replace the headline spans without re-rendering this hook.
    // Re-apply after structural/character changes, but ignore our own writes
    // (they already match the desired custom copy) so they cannot loop.
    if ((customTitle.length === 0 && customBadge.length === 0) || typeof MutationObserver !== 'function') {
      return () => {
        disposed = true
        for (const timer of timers) clearTimeout(timer)
        timers.clear()
      }
    }
    let scheduled = false
    const observer = new MutationObserver(() => {
      if (scheduled || disposed) return
      scheduled = true
      queueMicrotask(() => {
        scheduled = false
        const active = lastTargetRef.current
        const activeConnected = Boolean(active
          && active.titleSpan.isConnected !== false
          && active.badgeSpan?.isConnected !== false)
        const titleApplied = customTitle.length === 0 || active?.titleSpan.textContent === customTitle
        const badgeApplied = customBadge.length === 0
          || !active?.badgeSpan
          || active.badgeSpan.textContent === customBadge
        if (activeConnected && titleApplied && badgeApplied) return
        apply()
      })
    })
    const root = typeof document !== 'undefined' ? document.documentElement : null
    if (root) observer.observe(root, { childList: true, subtree: true, characterData: true })

    return () => {
      disposed = true
      observer.disconnect()
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
    }
  }, [markRef, family, heroTitle, heroBadge, staticVisualMode])

  useEffect(() => () => {
    const target = findHeroCopyAnchor(markRef.current)?.target ?? lastTargetRef.current
    if (!target) return
    restoreElement(target.titleSpan)
    restoreElement(target.badgeSpan)
  }, [markRef])
}
