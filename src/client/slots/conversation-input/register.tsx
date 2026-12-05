import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { AGY_PROJECTION_KEY, PLUGIN_ID } from '../../../shared/constants.js'
import { EngineIndicator } from '../../features/engine-toggle/EngineToggleBar.js'
import { projectedFamily } from '../../features/engine-toggle/session.js'
import type { ThemeController } from '../../features/theme-engine/controller.js'
import {
  bindComposerEditingIntent,
  buildComposerStateAttributes,
  createComposerStateMachine,
  hasComposerEditingIntent,
  type ComposerInputPhase,
  type ComposerPhase,
  type ComposerStateFacts,
  type ComposerStateSnapshot,
} from '../../features/theme-engine/composer-state.js'
import {
  evaluateMotionPolicy,
  observeMotionMedia,
  readDocumentStaticFlag,
  readMotionMediaSnapshot,
} from '../../features/theme-engine/motion-policy.js'
import { LOCALE_NS } from '../../messages.js'

type LeftProps = PropsRuntime<'conversation.input.left'> & PropsLocale<typeof LOCALE_NS>
type OverlayProps = Partial<PropsRuntime<'conversation.input.overlay'>>
type CardWidthTier = 'wide' | 'compact' | 'narrow'

interface BlockStoreLike {
  getSnapshot(): unknown
  subscribe(listener: () => void): () => void
}

interface BlocksRegistryLike {
  storeFor?: (id: string) => BlockStoreLike | undefined
}

interface BlockServiceHandle {
  readonly getSnapshot: () => BlocksRegistryLike | undefined
  readonly subscribe: (listener: () => void) => () => void
}

const NOOP_BLOCK_SERVICE: BlockServiceHandle = {
  getSnapshot: () => undefined,
  subscribe: () => () => {},
}

interface SniffedInputFacts {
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

const NOOP_BLOCK_STORE: BlockStoreLike = {
  getSnapshot: () => undefined,
  subscribe: () => () => {},
}

function subscribeDocumentThemeAttr(listener: () => void): () => void {
  if (typeof document === 'undefined' || typeof MutationObserver !== 'function') return () => {}
  const root = document.documentElement
  if (!root) return () => {}
  const observer = new MutationObserver(listener)
  observer.observe(root, { attributes: true, attributeFilter: ['data-agy-theme'] })
  return () => observer.disconnect()
}

function readDocumentThemeActive(): boolean {
  if (typeof document === 'undefined') return false
  const theme = document.documentElement?.getAttribute('data-agy-theme')
  return Boolean(theme && theme !== 'dsh-native')
}

function useCustomThemeActive(themes?: ThemeController): boolean {
  return useSyncExternalStore(
    themes ? themes.subscribe : subscribeDocumentThemeAttr,
    () => {
      if (themes) {
        const snap = themes.getSnapshot()
        return snap.available && snap.active !== 'dsh-native'
      }
      return readDocumentThemeActive()
    },
    () => false,
  )
}

function readComposerPhase(contentEl: HTMLElement | null): ComposerPhase {
  const raw = contentEl?.getAttribute('data-content-phase')
  if (raw === 'hero' || raw === 'active' || raw === 'settling') return raw
  return 'active'
}

function isElementVisiblyMounted(el: HTMLElement | null): boolean {
  if (!el) return false
  if (el.closest?.('[hidden]') !== null) return false
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return false
  }
  return true
}

function readTextboxFocused(textboxEl: HTMLElement | null): boolean {
  if (!textboxEl || typeof document === 'undefined') return false
  const active = document.activeElement
  return active === textboxEl || (active instanceof Node && textboxEl.contains(active))
}

const SPARK_GLYPHS = [
  { glyph: '0', left: '8%', tone: 'a', dx: '-6px', delay: '0s', dur: '3.4s' },
  { glyph: '@', left: '16%', tone: 'b', dx: '5px', delay: '-1.1s', dur: '3.9s' },
  { glyph: 'a', left: '24%', tone: 'a', dx: '-4px', delay: '-2.2s', dur: '3.2s' },
  { glyph: '◇', left: '33%', tone: 'b', dx: '4px', delay: '-0.6s', dur: '4.1s' },
  { glyph: '#', left: '42%', tone: 'c', dx: '-5px', delay: '-1.8s', dur: '3.6s' },
  { glyph: '1', left: '51%', tone: 'c', dx: '6px', delay: '-2.9s', dur: '3.5s' },
  { glyph: '·', left: '59%', tone: 'b', dx: '-3px', delay: '-0.4s', dur: '3.1s' },
  { glyph: 'c', left: '67%', tone: 'c', dx: '5px', delay: '-1.5s', dur: '4.0s' },
  { glyph: '$', left: '75%', tone: 'd', dx: '-6px', delay: '-2.6s', dur: '3.7s' },
  { glyph: '8', left: '83%', tone: 'd', dx: '4px', delay: '-0.9s', dur: '3.4s' },
  { glyph: '+', left: '91%', tone: 'd', dx: '-4px', delay: '-2.0s', dur: '3.8s' },
] as const

function readDomInputPhase(textboxEl: HTMLElement | null): ComposerInputPhase | undefined {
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

function resolveCardWidthTier(cardEl: HTMLElement | null): CardWidthTier {
  const width = cardEl?.offsetWidth ?? 0
  if (width > 0 && width <= 460) return 'narrow'
  if (width > 0 && width <= 560) return 'compact'
  return 'wide'
}

function syncMarkerAttributes(
  markerEl: HTMLElement,
  snapshot: ComposerStateSnapshot,
  motionStatic: boolean,
  widthTier: CardWidthTier,
  workspaceTrigger: boolean,
) {
  const attrs = buildComposerStateAttributes(snapshot, motionStatic)
  markerEl.setAttribute('data-agy-composer-state', attrs['data-agy-composer-state'])
  markerEl.setAttribute('data-agy-run-state', attrs['data-agy-run-state'])
  markerEl.setAttribute('data-agy-composer-phase', attrs['data-agy-composer-phase'])
  markerEl.setAttribute('data-agy-motion', attrs['data-agy-motion'])
  markerEl.setAttribute('data-agy-editor-focused', snapshot.editorFocused ? 'true' : 'false')
  markerEl.setAttribute('data-agy-card-width', widthTier)
  markerEl.setAttribute('data-agy-workspace-trigger', workspaceTrigger ? 'true' : 'false')
  if (attrs['data-agy-lock-kind']) {
    markerEl.setAttribute('data-agy-lock-kind', attrs['data-agy-lock-kind'])
  } else {
    markerEl.removeAttribute('data-agy-lock-kind')
  }
}

function ProjectedIndicator({ useProjection, t }: Pick<LeftProps, 'useProjection' | 't'>) {
  const runtime = useProjection(AGY_PROJECTION_KEY)
  const model = useProjection('modelSelection')
  if (runtime === undefined) return null
  return <EngineIndicator family={projectedFamily(runtime, model)} locked={runtime.locked} t={t} />
}

interface MarkerCoreProps {
  readonly blockService: BlockServiceHandle
  readonly sessionId?: string
  readonly sniffed: SniffedInputFacts
}

function ComposerStateMarkerCore({ blockService, sessionId, sniffed }: MarkerCoreProps) {
  const markerRef = useRef<HTMLSpanElement | null>(null)
  const blocksRegistry = useSyncExternalStore(
    blockService.subscribe,
    blockService.getSnapshot,
    () => undefined,
  )

  const blockStore = useMemo<BlockStoreLike>(() => {
    if (!sessionId || typeof blocksRegistry?.storeFor !== 'function') return NOOP_BLOCK_STORE
    const store = blocksRegistry.storeFor(sessionId)
    return store && typeof store.getSnapshot === 'function' && typeof store.subscribe === 'function'
      ? store
      : NOOP_BLOCK_STORE
  }, [blocksRegistry, sessionId])

  const composerBlock = useSyncExternalStore(
    blockStore.subscribe,
    blockStore.getSnapshot,
    () => undefined,
  )

  const latestPropsRef = useRef({
    sessionId,
    sniffed,
    composerBlock,
  })
  latestPropsRef.current = { sessionId, sniffed, composerBlock }

  const [renderState, setRenderState] = useState<{
    snapshot: ComposerStateSnapshot
    motionStatic: boolean
    widthTier: CardWidthTier
    workspaceTrigger: boolean
  }>(() => {
    const initialMedia = readMotionMediaSnapshot()
    const motion = evaluateMotionPolicy({
      ...initialMedia,
      staticVisualMode: readDocumentStaticFlag(),
      themeActive: true,
      settling: false,
      visible: true,
    })
    return {
      snapshot: {
        state: 'idle-empty',
        runState: 'idle',
        lockKind: null,
        phase: 'active',
        editorFocused: false,
        hasContent: false,
      },
      motionStatic: motion.staticMode,
      widthTier: 'wide',
      workspaceTrigger: false,
    }
  })

  const reconcileRef = useRef<(() => void) | null>(null)

  useLayoutEffect(() => {
    const markerEl = markerRef.current
    if (!markerEl) return

    const cardEl = markerEl.closest('[data-composer-card]') as HTMLElement | null
    const contentEl = markerEl.closest('[data-conversation-content][data-content-phase]') as HTMLElement | null
    const textboxEl = cardEl?.querySelector('[data-composer-input][role="textbox"]') as HTMLElement | null

    let editingIntent = hasComposerEditingIntent(textboxEl)
    let mediaSnapshot = readMotionMediaSnapshot()
    let resizeObserver: ResizeObserver | undefined

    const syncRingGeometry = (staticMode: boolean) => {
      if (!cardEl || staticMode) {
        markerEl.style.removeProperty('--agy-card-ring-h')
        return
      }
      const height = cardEl.offsetHeight
      if (height > 0) {
        markerEl.style.setProperty('--agy-card-ring-h', `${height}px`)
      }
    }

    const gatherFacts = (): {
      facts: ComposerStateFacts
      motionStatic: boolean
      widthTier: CardWidthTier
      workspaceTrigger: boolean
    } => {
      const { sessionId: curSessionId, sniffed: curSniffed, composerBlock: curBlock } = latestPropsRef.current
      const phase = readComposerPhase(contentEl)
      const visible = Boolean(cardEl)
        && phase !== 'settling'
        && !mediaSnapshot.documentHidden
        && isElementVisiblyMounted(cardEl)
        && (!contentEl || isElementVisiblyMounted(contentEl))

      const motion = evaluateMotionPolicy({
        ...mediaSnapshot,
        staticVisualMode: readDocumentStaticFlag(),
        themeActive: true,
        settling: phase === 'settling',
        visible,
      })

      const composing = textboxEl?.hasAttribute('data-composer-composing') ?? false
      const editorFocused = readTextboxFocused(textboxEl)
      const hasError = Boolean(
        curSniffed.hasPromptError
        || curSniffed.hasOpenError
        || curSniffed.openState === 'error',
      )
      const workspaceTrigger = textboxEl?.getAttribute('aria-haspopup') === 'menu'
      const domDisabled = textboxEl?.getAttribute('aria-disabled') === 'true'
        || cardEl?.getAttribute('aria-disabled') === 'true'
      const isLocked = Boolean(
        curSniffed.sessionRemoved
        || curBlock !== undefined
        || workspaceTrigger
        || domDisabled,
      )

      const facts: ComposerStateFacts = {
        sessionId: curSessionId ?? contentEl?.getAttribute('data-conversation-session') ?? null,
        customThemeActive: true,
        phase,
        visible,
        inputPhase: curSniffed.inputPhase ?? readDomInputPhase(textboxEl) ?? 'plain',
        hasDraft: curSniffed.hasDraft,
        hasAttachments: curSniffed.attachmentCount > 0,
        hasClaim: curSniffed.hasClaim,
        composing,
        editingIntent,
        editorFocused,
        sessionRunning: curSniffed.sessionRunning,
        hasError,
        isLocked,
      }

      return {
        facts,
        motionStatic: motion.staticMode,
        widthTier: resolveCardWidthTier(cardEl),
        workspaceTrigger,
      }
    }

    const commitState = (nextSnapshot: ComposerStateSnapshot) => {
      const { motionStatic, widthTier, workspaceTrigger } = gatherFacts()
      syncMarkerAttributes(markerEl, nextSnapshot, motionStatic, widthTier, workspaceTrigger)
      const ringDisabled = motionStatic || nextSnapshot.state === 'hidden' || nextSnapshot.state === 'error-or-locked'
      if (ringDisabled) {
        resizeObserver?.disconnect()
        resizeObserver = undefined
      } else if (cardEl && !resizeObserver && typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(() => {
          syncRingGeometry(false)
          const nextTier = resolveCardWidthTier(cardEl)
          if (markerEl.getAttribute('data-agy-card-width') !== nextTier) {
            markerEl.setAttribute('data-agy-card-width', nextTier)
            setRenderState(prev => prev.widthTier === nextTier ? prev : { ...prev, widthTier: nextTier })
          }
        })
        resizeObserver.observe(cardEl)
      }
      syncRingGeometry(ringDisabled)
      setRenderState(prev => (
        prev.snapshot.state === nextSnapshot.state
        && prev.snapshot.runState === nextSnapshot.runState
        && prev.snapshot.lockKind === nextSnapshot.lockKind
        && prev.snapshot.phase === nextSnapshot.phase
        && prev.snapshot.editorFocused === nextSnapshot.editorFocused
        && prev.motionStatic === motionStatic
        && prev.widthTier === widthTier
        && prev.workspaceTrigger === workspaceTrigger
          ? prev
          : { snapshot: nextSnapshot, motionStatic, widthTier, workspaceTrigger }
      ))
    }

    const initial = gatherFacts()
    const machine = createComposerStateMachine(initial.facts, (nextSnapshot) => {
      commitState(nextSnapshot)
    })

    const applyUpdate = () => {
      const { facts } = gatherFacts()
      const nextSnapshot = machine.update(facts)
      commitState(nextSnapshot)
    }

    reconcileRef.current = applyUpdate
    applyUpdate()

    const cleanups: Array<() => void> = []

    if (textboxEl) {
      cleanups.push(bindComposerEditingIntent(textboxEl, (active) => {
        editingIntent = active
        applyUpdate()
      }))
    }

    if (cardEl) {
      const onFocusChange = () => applyUpdate()
      cardEl.addEventListener('focusin', onFocusChange)
      cardEl.addEventListener('focusout', onFocusChange)
      cleanups.push(() => {
        cardEl.removeEventListener('focusin', onFocusChange)
        cardEl.removeEventListener('focusout', onFocusChange)
      })
    }

    if (typeof MutationObserver === 'function') {
      const observer = new MutationObserver(() => applyUpdate())
      if (contentEl) {
        observer.observe(contentEl, { attributes: true, attributeFilter: ['data-content-phase', 'style', 'hidden'] })
      }
      if (cardEl) {
        observer.observe(cardEl, { attributes: true, attributeFilter: ['aria-disabled', 'style', 'hidden'] })
      }
      if (textboxEl) {
        observer.observe(textboxEl, {
          attributes: true,
          attributeFilter: ['data-composer-composing', 'data-phase', 'aria-disabled', 'aria-haspopup'],
        })
      }
      if (typeof document !== 'undefined' && document.documentElement) {
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-agy-static'] })
      }
      cleanups.push(() => observer.disconnect())
    }

    cleanups.push(observeMotionMedia((nextMedia) => {
      mediaSnapshot = nextMedia
      applyUpdate()
    }))

    return () => {
      reconcileRef.current = null
      resizeObserver?.disconnect()
      for (const cleanup of cleanups) cleanup()
      machine.dispose()
    }
  }, [sessionId])

  useEffect(() => {
    reconcileRef.current?.()
  }, [
    sessionId,
    sniffed.hasDraft,
    sniffed.attachmentCount,
    sniffed.inputPhase,
    sniffed.hasClaim,
    sniffed.sessionRunning,
    sniffed.sessionRemoved,
    sniffed.hasPromptError,
    sniffed.openState,
    sniffed.hasOpenError,
    composerBlock,
  ])

  const attrs = buildComposerStateAttributes(renderState.snapshot, renderState.motionStatic)
  const showRing = !renderState.motionStatic
    && renderState.snapshot.state !== 'hidden'
    && renderState.snapshot.state !== 'error-or-locked'
  const showSparks = showRing
    && renderState.widthTier !== 'narrow'
    && (
      renderState.snapshot.phase === 'hero'
      || renderState.snapshot.state === 'typing-active'
      || renderState.snapshot.state === 'model-working'
    )

  return (
    <span
      ref={markerRef}
      aria-hidden="true"
      data-agy-composer-overlay-marker=""
      data-agy-editor-focused={renderState.snapshot.editorFocused ? 'true' : 'false'}
      data-agy-card-width={renderState.widthTier}
      data-agy-workspace-trigger={renderState.workspaceTrigger ? 'true' : 'false'}
      {...attrs}
    >
      {showSparks ? (
        <span className="agy-acp-composer-sparks" aria-hidden="true">
          {SPARK_GLYPHS.map((item, idx) => (
            <span
              key={idx}
              className="agy-acp-composer-spark"
              data-tone={item.tone}
              style={{
                left: item.left,
                '--agy-spark-dx': item.dx,
                animationDelay: item.delay,
                animationDuration: item.dur,
              } as React.CSSProperties}
            >
              {item.glyph}
            </span>
          ))}
        </span>
      ) : null}
      {showRing ? <span className="agy-acp-composer-aura" aria-hidden="true" /> : null}
      {showRing ? <span key={renderState.snapshot.state} className="agy-acp-composer-ring" aria-hidden="true" /> : null}
    </span>
  )
}

function ComposerStateMarkerWithHooks({
  blockService,
  sessionId,
  useInput,
  useSession,
}: {
  blockService: BlockServiceHandle
  sessionId?: string
  useInput: NonNullable<OverlayProps['useInput']>
  useSession: NonNullable<OverlayProps['useSession']>
}) {
  // Primitive selectors only (host bind.ts compares snapshots with Object.is).
  const hasDraft = useInput(s => Boolean(s?.draft && s.draft.length > 0))
  const attachmentCount = useInput(s => s?.attachmentIds?.length ?? 0)
  const inputPhase = useInput(s => s?.phase ?? 'plain')
  const hasClaim = useInput(s => s?.claim !== undefined)

  const sessionRunning = useSession(s => s?.running)
  const sessionRemoved = useSession(s => Boolean(s?.removed))
  const hasPromptError = useSession(s => s?.promptError != null)
  const openState = useSession(s => s?.openState)
  const hasOpenError = useSession(s => s?.openError != null)

  return (
    <ComposerStateMarkerCore
      blockService={blockService}
      sessionId={sessionId}
      sniffed={{
        hasDraft,
        attachmentCount,
        inputPhase,
        hasClaim,
        sessionRunning,
        sessionRemoved,
        hasPromptError,
        openState,
        hasOpenError,
      }}
    />
  )
}

const FALLBACK_SNIFFED_FACTS: SniffedInputFacts = {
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

function createOptionalBlockService(ctx: Context): BlockServiceHandle {
  if (typeof ctx.inject !== 'function') return NOOP_BLOCK_SERVICE
  let current: BlocksRegistryLike | undefined
  const listeners = new Set<() => void>()
  const notify = () => {
    for (const listener of listeners) listener()
  }
  const injectOptional = ctx.inject as unknown as (
    deps: readonly string[],
    callback: (scoped: {
      effect?: (fn: () => () => void, desc?: string) => void
      conversation?: { blocks?: BlocksRegistryLike }
    }) => void,
  ) => void
  injectOptional(['conversation'], scoped => {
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

export function registerInputSlot(ctx: Context, themes?: ThemeController) {
  const blockService = createOptionalBlockService(ctx)

  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left', id: `${PLUGIN_ID}/status`, order: 50, locale: LOCALE_NS,
  }, ({ useProjection, t }: LeftProps) => useProjection ? <ProjectedIndicator useProjection={useProjection} t={t} /> : null))

  ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
    name: 'conversation.input.overlay', id: `${PLUGIN_ID}/composer-state-marker`, order: 50,
  }, (props: OverlayProps) => {
    const customThemeActive = useCustomThemeActive(themes)
    if (!customThemeActive) return null
    if (typeof props.useInput === 'function' && typeof props.useSession === 'function') {
      return (
        <ComposerStateMarkerWithHooks
          blockService={blockService}
          sessionId={props.sessionId}
          useInput={props.useInput}
          useSession={props.useSession}
        />
      )
    }
    return <ComposerStateMarkerCore blockService={blockService} sessionId={props.sessionId} sniffed={FALLBACK_SNIFFED_FACTS} />
  }))
}
