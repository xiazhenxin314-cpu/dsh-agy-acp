import { useEffect, useRef, type RefObject } from 'react'
import type { RuntimeFamily } from '../../../shared/family.js'

const FADE_OUT_MS = 170
const FADING_CLASS = 'agy-acp-hero-copy-fading'

interface HeroCopyTarget {
  readonly titleSpan: HTMLElement
  readonly badgeSpan: HTMLElement | null
}

function isTextBearingElement(el: HTMLElement | null): el is HTMLElement {
  if (!el || el.firstElementChild) return false
  if (typeof el.textContent !== 'string') return false
  return el.dataset?.agyNativeText !== undefined || el.textContent.trim().length > 0
}

function findHeroCopyTarget(markEl: HTMLElement | null): HeroCopyTarget | null {
  if (!markEl) return null
  const slotEl = markEl.closest?.('[data-slot="conversation.hero.brand.mark"]') ?? markEl.parentElement
  const hitboxEl = slotEl?.parentElement
  const titleGroup = hitboxEl?.nextElementSibling as HTMLElement | null | undefined
  if (!titleGroup) return null
  const titleSpan = titleGroup.firstElementChild as HTMLElement | null
  if (!isTextBearingElement(titleSpan)) return null
  const lastChild = titleGroup.lastElementChild as HTMLElement | null
  const badgeSpan = lastChild && lastChild !== titleSpan && isTextBearingElement(lastChild) ? lastChild : null
  return { titleSpan, badgeSpan }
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
  const wasApplied = el.dataset.agyCustomApplied === 'true'
  if (el.dataset.agyNativeText === undefined) {
    el.dataset.agyNativeText = el.textContent ?? ''
  }
  const nativeText = el.dataset.agyNativeText
  const nextCustom = isAgy ? customValue.trim() : ''
  const wantsCustom = nextCustom.length > 0 && nextCustom !== nativeText

  if (!wantsCustom && !wasApplied) return

  const targetText = wantsCustom ? nextCustom : nativeText
  if (el.textContent === targetText) {
    el.classList.remove(FADING_CLASS)
    if (wantsCustom) el.dataset.agyCustomApplied = 'true'
    else delete el.dataset.agyCustomApplied
    return
  }

  const commit = () => {
    el.textContent = targetText
    el.classList.remove(FADING_CLASS)
    if (wantsCustom) el.dataset.agyCustomApplied = 'true'
    else delete el.dataset.agyCustomApplied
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
    const timers = new Set<ReturnType<typeof setTimeout>>()
    const target = findHeroCopyTarget(markRef.current)
    lastTargetRef.current = target
    if (!target) return
    const instant = staticVisualMode || prefersReducedMotion()
    const isAgy = family === 'agy-acp'

    syncRoleAttribute(target, isAgy)
    syncTextElement(target.titleSpan, heroTitle, isAgy, instant, timers)
    syncTextElement(target.badgeSpan, heroBadge, isAgy, instant, timers)

    return () => {
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
    }
  }, [markRef, family, heroTitle, heroBadge, staticVisualMode])

  useEffect(() => () => {
    const target = findHeroCopyTarget(markRef.current) ?? lastTargetRef.current
    if (!target) return
    restoreElement(target.titleSpan)
    restoreElement(target.badgeSpan)
  }, [markRef])
}
