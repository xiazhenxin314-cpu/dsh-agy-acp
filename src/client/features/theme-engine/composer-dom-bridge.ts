/**
 * Composer overlay DOM bridge & optional Cordis conversation.blocks subscription.
 *
 * Separates DOM reads (getComputedStyle, offsetWidth, offsetHeight) strictly before
 * DOM writes (attributes, CSS custom properties) to prevent layout thrashing.
 *
 * @module client/features/theme-engine/composer-dom-bridge
 */
import type { Context } from '@deepseek-ai/cordis'
import {
  buildComposerStateAttributes,
  type ComposerInputPhase,
  type ComposerPhase,
  type ComposerStateSnapshot,
} from './composer-state.js'

export type CardWidthTier = 'wide' | 'compact' | 'narrow'

export interface BlockStoreLike {
  getSnapshot(): unknown
  subscribe(listener: () => void): () => void
}

export interface BlocksRegistryLike {
  storeFor?(id: string): BlockStoreLike | undefined
}

export interface BlockServiceHandle {
  readonly getSnapshot: () => BlocksRegistryLike | undefined
  readonly subscribe: (listener: () => void) => () => void
}

export interface SniffedInputFacts {
  readonly hasDraft: boolean
  readonly attachmentCount: number
  readonly inputPhase?: ComposerInputPhase
  readonly hasClaim: boolean
  readonly sessionRunning?: boolean
  readonly sessionRemoved: boolean
  readonly hasPromptError: boolean
  readonly openState?: string
  readonly hasOpenError: boolean
}

export interface ComposerAnchors {
  readonly cardEl: HTMLElement | null
  readonly contentEl: HTMLElement | null
  readonly textboxEl: HTMLElement | null
}

export const NOOP_BLOCK_SERVICE: BlockServiceHandle = {
  getSnapshot: () => undefined,
  subscribe: () => () => {},
}

export const NOOP_BLOCK_STORE: BlockStoreLike = {
  getSnapshot: () => undefined,
  subscribe: () => () => {},
}

export const FALLBACK_SNIFFED_FACTS: SniffedInputFacts = {
  hasDraft: false,
  attachmentCount: 0,
  inputPhase: undefined,
  hasClaim: false,
  sessionRunning: undefined,
  sessionRemoved: false,
  hasPromptError: false,
  openState: undefined,
  hasOpenError: false,
}

export function subscribeDocumentThemeAttr(listener: () => void): () => void {
  if (typeof document === 'undefined' || typeof MutationObserver !== 'function') return () => {}
  const root = document.documentElement
  if (!root) return () => {}
  const observer = new MutationObserver(listener)
  observer.observe(root, { attributes: true, attributeFilter: ['data-agy-theme'] })
  return () => observer.disconnect()
}

export function readDocumentThemeActive(): boolean {
  if (typeof document === 'undefined') return false
  const theme = document.documentElement?.getAttribute('data-agy-theme')
  return Boolean(theme && theme !== 'dsh-native')
}

export function readComposerPhase(contentEl: HTMLElement | null): ComposerPhase {
  const raw = contentEl?.getAttribute('data-content-phase')
  if (raw === 'hero' || raw === 'active' || raw === 'settling') return raw
  return 'active'
}

/**
 * Resolve the live card, content and textbox around the overlay marker.
 * The host may replace the composer card (or its textbox) without remounting
 * the overlay slot, so callers must re-run this instead of caching the first
 * closest() result.
 */
export function resolveComposerAnchors(markerEl: HTMLElement | null): ComposerAnchors {
  const cardEl = (markerEl?.closest('[data-composer-card]') as HTMLElement | null | undefined) ?? null
  const contentEl = (markerEl?.closest('[data-conversation-content][data-content-phase]') as HTMLElement | null | undefined) ?? null
  const textboxEl = (cardEl?.querySelector('[data-composer-input][role="textbox"]') as HTMLElement | null | undefined) ?? null
  return { cardEl, contentEl, textboxEl }
}

export function areComposerAnchorsConnected(anchors: ComposerAnchors | null): boolean {
  return Boolean(
    anchors?.cardEl?.isConnected
    && anchors.contentEl?.isConnected
    && anchors.textboxEl?.isConnected,
  )
}

export function resolveStructureObserveRoot(
  markerEl: HTMLElement | null,
  anchors: ComposerAnchors | null,
): Element | null {
  if (anchors?.cardEl?.parentElement?.isConnected) return anchors.cardEl.parentElement
  if (anchors?.contentEl?.isConnected) return anchors.contentEl
  if (markerEl?.parentElement?.isConnected) return markerEl.parentElement
  return typeof document !== 'undefined' ? document.documentElement : null
}

export function observeComposerAttributes(
  observer: MutationObserver,
  anchors: ComposerAnchors,
  staticMode: boolean,
): void {
  observer.disconnect()
  if (typeof document !== 'undefined' && document.documentElement) {
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-agy-static'] })
  }
  if (staticMode) return
  if (anchors.contentEl) {
    observer.observe(anchors.contentEl, { attributes: true, attributeFilter: ['data-content-phase', 'style', 'hidden'] })
  }
  if (anchors.cardEl) {
    observer.observe(anchors.cardEl, { attributes: true, attributeFilter: ['aria-disabled', 'style', 'hidden'] })
  }
  if (anchors.textboxEl) {
    observer.observe(anchors.textboxEl, { attributes: true, attributeFilter: ['data-composer-composing', 'data-phase', 'aria-disabled', 'aria-haspopup'] })
  }
}

export function createFrameCoalescer(run: () => void): { readonly schedule: () => void; readonly cancel: () => void } {
  let rafId: number | null = null
  let microtaskPending = false
  let cancelled = false
  return {
    schedule: () => {
      if (cancelled || rafId !== null || microtaskPending) return
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(() => {
          rafId = null
          if (!cancelled) run()
        })
        return
      }
      microtaskPending = true
      queueMicrotask(() => {
        microtaskPending = false
        if (!cancelled) run()
      })
    },
    cancel: () => {
      cancelled = true
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
      rafId = null
      microtaskPending = false
    },
  }
}

export function isElementVisiblyMounted(el: HTMLElement | null): boolean {
  if (!el) return false
  if (el.closest?.('[hidden]') !== null) return false
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return false
  }
  return true
}

export function readTextboxFocused(textboxEl: HTMLElement | null): boolean {
  if (!textboxEl || typeof document === 'undefined') return false
  const active = document.activeElement
  return active === textboxEl || (active instanceof Node && textboxEl.contains(active))
}

export function readDomInputPhase(textboxEl: HTMLElement | null): ComposerInputPhase | undefined {
  const raw = textboxEl?.getAttribute('data-phase')
  if (
    raw === 'plain'
    || raw === 'adjudicating'
    || raw === 'claimed'
    || raw === 'submitting'
    || raw === 'sending'
    || raw === 'inert'
  ) {
    return raw
  }
  return undefined
}

export function resolveCardWidthTier(cardEl: HTMLElement | null): CardWidthTier {
  const width = cardEl?.offsetWidth ?? 0
  if (width > 0 && width <= 460) return 'narrow'
  if (width > 0 && width <= 560) return 'compact'
  return 'wide'
}

function setAttrIfChanged(el: HTMLElement, name: string, value: string): void {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value)
}

export function setStylePropertyIfChanged(el: HTMLElement, name: string, value: string): void {
  if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value)
}

export function removeStylePropertyIfPresent(el: HTMLElement, name: string): void {
  if (el.style.getPropertyValue(name) !== '') el.style.removeProperty(name)
}

export function syncMarkerAttributes(
  markerEl: HTMLElement,
  snapshot: ComposerStateSnapshot,
  motionStatic: boolean,
  widthTier: CardWidthTier,
  workspaceTrigger: boolean,
): void {
  const attrs = buildComposerStateAttributes(snapshot, motionStatic)
  setAttrIfChanged(markerEl, 'data-agy-composer-state', attrs['data-agy-composer-state'])
  setAttrIfChanged(markerEl, 'data-agy-run-state', attrs['data-agy-run-state'])
  setAttrIfChanged(markerEl, 'data-agy-composer-phase', attrs['data-agy-composer-phase'])
  setAttrIfChanged(markerEl, 'data-agy-motion', attrs['data-agy-motion'])
  setAttrIfChanged(markerEl, 'data-agy-editor-focused', snapshot.editorFocused ? 'true' : 'false')
  setAttrIfChanged(markerEl, 'data-agy-card-width', widthTier)
  setAttrIfChanged(markerEl, 'data-agy-workspace-trigger', workspaceTrigger ? 'true' : 'false')
  if (attrs['data-agy-lock-kind']) {
    setAttrIfChanged(markerEl, 'data-agy-lock-kind', attrs['data-agy-lock-kind'])
  } else if (markerEl.hasAttribute('data-agy-lock-kind')) {
    markerEl.removeAttribute('data-agy-lock-kind')
  }
}

export function createOptionalBlockService(ctx: Context): BlockServiceHandle {
  if (typeof ctx.inject !== 'function') return NOOP_BLOCK_SERVICE
  let current: BlocksRegistryLike | undefined
  const listeners = new Set<() => void>()
  const notify = () => {
    for (const listener of listeners) listener()
  }
  ctx.inject(['conversation'], scoped => {
    const attach = () => {
      current = scoped.conversation?.blocks
      notify()
      return () => {
        current = undefined
        notify()
      }
    }
    if (typeof scoped.effect === 'function') {
      scoped.effect(attach, 'agy-acp: optional conversation blocks observer')
    } else {
      attach()
    }
  })
  return {
    getSnapshot: () => current,
    subscribe: listener => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
