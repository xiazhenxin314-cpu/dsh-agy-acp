/**
 * Composer Thunder Rainbow overlay React component driven by the 6-state FSM.
 *
 * @module client/features/theme-engine/ComposerOverlay
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ThemeController } from './controller.js'
import {
  FALLBACK_SNIFFED_FACTS,
  NOOP_BLOCK_STORE,
  isElementVisiblyMounted,
  readComposerPhase,
  readDocumentThemeActive,
  readDomInputPhase,
  readTextboxFocused,
  resolveComposerAnchors,
  resolveCardWidthTier,
  subscribeDocumentThemeAttr,
  syncMarkerAttributes,
  type BlockServiceHandle,
  type BlockStoreLike,
  type CardWidthTier,
  type ComposerAnchors,
  type SniffedInputFacts,
} from './composer-dom-bridge.js'
import {
  bindComposerEditingIntent,
  buildComposerStateAttributes,
  createComposerStateMachine,
  hasComposerEditingIntent,
  type ComposerStateFacts,
  type ComposerStateSnapshot,
} from './composer-state.js'
import {
  evaluateMotionPolicy,
  observeMotionMedia,
  readDocumentStaticFlag,
  readMotionMediaSnapshot,
} from './motion-policy.js'

export type OverlaySlotProps = Partial<PropsRuntime<'conversation.input.overlay'>>

interface ComposerBinding {
  readonly cardEl: HTMLElement | null
  readonly contentEl: HTMLElement | null
  readonly textboxEl: HTMLElement | null
  editingIntent: boolean
  readonly cleanups: Array<() => void>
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

function ComposerStateMarkerCore({
  blockService,
  sessionId,
  sniffed,
}: {
  readonly blockService: BlockServiceHandle
  readonly sessionId?: string
  readonly sniffed: SniffedInputFacts
}) {
  const markerRef = useRef<HTMLSpanElement | null>(null)
  const blocksRegistry = useSyncExternalStore(blockService.subscribe, blockService.getSnapshot, () => undefined)

  const blockStore = useMemo<BlockStoreLike>(() => {
    if (!sessionId || typeof blocksRegistry?.storeFor !== 'function') return NOOP_BLOCK_STORE
    const store = blocksRegistry.storeFor(sessionId)
    return store && typeof store.getSnapshot === 'function' && typeof store.subscribe === 'function'
      ? store
      : NOOP_BLOCK_STORE
  }, [blocksRegistry, sessionId])

  const composerBlock = useSyncExternalStore(blockStore.subscribe, blockStore.getSnapshot, () => undefined)
  const latestPropsRef = useRef({ sessionId, sniffed, composerBlock })
  latestPropsRef.current = { sessionId, sniffed, composerBlock }

  const [renderState, setRenderState] = useState<{
    snapshot: ComposerStateSnapshot
    motionStatic: boolean
    widthTier: CardWidthTier
    workspaceTrigger: boolean
  }>(() => {
    const motion = evaluateMotionPolicy({
      ...readMotionMediaSnapshot(),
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

    let mediaSnapshot = readMotionMediaSnapshot()
    let resizeObserver: ResizeObserver | undefined
    let resizeObserverCard: HTMLElement | null = null
    let binding: ComposerBinding | null = null
    let applyUpdate: () => void = () => {}

    const attributeObserver = typeof MutationObserver === 'function'
      ? new MutationObserver(() => applyUpdate())
      : undefined

    const disposeBinding = () => {
      resizeObserver?.disconnect()
      resizeObserver = undefined
      resizeObserverCard = null
      attributeObserver?.disconnect()
      for (const cleanup of binding?.cleanups ?? []) cleanup()
      binding = null
    }

    const attachBinding = (anchors: ComposerAnchors) => {
      const current: ComposerBinding = {
        ...anchors,
        editingIntent: hasComposerEditingIntent(anchors.textboxEl),
        cleanups: [],
      }
      binding = current
      const onFocusChange = () => applyUpdate()
      if (anchors.cardEl) {
        const card = anchors.cardEl
        card.addEventListener('focusin', onFocusChange)
        card.addEventListener('focusout', onFocusChange)
        current.cleanups.push(() => {
          card.removeEventListener('focusin', onFocusChange)
          card.removeEventListener('focusout', onFocusChange)
        })
      }
      if (anchors.textboxEl) {
        const textbox = anchors.textboxEl
        current.cleanups.push(bindComposerEditingIntent(textbox, active => {
          current.editingIntent = active
          applyUpdate()
        }))
      }
      if (attributeObserver) {
        if (anchors.contentEl) {
          attributeObserver.observe(anchors.contentEl, { attributes: true, attributeFilter: ['data-content-phase', 'style', 'hidden'] })
        }
        if (anchors.cardEl) {
          attributeObserver.observe(anchors.cardEl, { attributes: true, attributeFilter: ['aria-disabled', 'style', 'hidden'] })
        }
        if (anchors.textboxEl) {
          attributeObserver.observe(anchors.textboxEl, { attributes: true, attributeFilter: ['data-composer-composing', 'data-phase', 'aria-disabled', 'aria-haspopup'] })
        }
        if (typeof document !== 'undefined' && document.documentElement) {
          attributeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-agy-static'] })
        }
      }
    }

    const syncAnchors = () => {
      const anchors = resolveComposerAnchors(markerEl)
      if (binding
        && binding.cardEl === anchors.cardEl
        && binding.contentEl === anchors.contentEl
        && binding.textboxEl === anchors.textboxEl) return
      disposeBinding()
      attachBinding(anchors)
    }

    const gatherFacts = () => {
      const { sessionId: curSessionId, sniffed: curSniffed, composerBlock: curBlock } = latestPropsRef.current
      const { cardEl, contentEl, textboxEl } = binding ?? { cardEl: null, contentEl: null, textboxEl: null }
      const phase = readComposerPhase(contentEl)
      const visible = cardEl !== null
        && cardEl.isConnected !== false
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

      const workspaceTrigger = textboxEl?.getAttribute('aria-haspopup') === 'menu'
      const domDisabled = textboxEl?.getAttribute('aria-disabled') === 'true'
        || cardEl?.getAttribute('aria-disabled') === 'true'
      const facts: ComposerStateFacts = {
        sessionId: curSessionId ?? contentEl?.getAttribute('data-conversation-session') ?? null,
        customThemeActive: true,
        phase,
        visible,
        inputPhase: curSniffed.inputPhase ?? readDomInputPhase(textboxEl) ?? 'plain',
        hasDraft: curSniffed.hasDraft,
        hasAttachments: curSniffed.attachmentCount > 0,
        hasClaim: curSniffed.hasClaim,
        composing: textboxEl?.hasAttribute('data-composer-composing') ?? false,
        editingIntent: binding?.editingIntent ?? false,
        editorFocused: readTextboxFocused(textboxEl),
        sessionRunning: curSniffed.sessionRunning,
        hasError: Boolean(curSniffed.hasPromptError || curSniffed.hasOpenError || curSniffed.openState === 'error'),
        // Pinned InputBar.ts treats the workspace trigger as an inert recovery surface,
        // not a composer lock; blocks.ts reserves undefined for "no block".
        isLocked: Boolean(curSniffed.sessionRemoved || curBlock !== undefined || domDisabled),
      }
      return {
        facts,
        motionStatic: motion.staticMode,
        widthTier: resolveCardWidthTier(cardEl),
        workspaceTrigger,
      }
    }

    const commitState = (
      nextSnapshot: ComposerStateSnapshot,
      preGathered?: { motionStatic: boolean; widthTier: CardWidthTier; workspaceTrigger: boolean },
    ) => {
      const { motionStatic, widthTier, workspaceTrigger } = preGathered ?? gatherFacts()
      const ringDisabled = motionStatic || nextSnapshot.state === 'hidden' || nextSnapshot.state === 'error-or-locked'
      const cardEl = binding?.cardEl ?? null
      const measuredHeight = !ringDisabled && cardEl ? cardEl.offsetHeight : 0

      syncMarkerAttributes(markerEl, nextSnapshot, motionStatic, widthTier, workspaceTrigger)
      if (ringDisabled || !cardEl) {
        markerEl.style.removeProperty('--agy-card-ring-h')
        resizeObserver?.disconnect()
        resizeObserver = undefined
        resizeObserverCard = null
      } else {
        if (measuredHeight > 0) markerEl.style.setProperty('--agy-card-ring-h', `${measuredHeight}px`)
        if (resizeObserverCard !== cardEl) {
          resizeObserver?.disconnect()
          resizeObserver = undefined
        }
        if (!resizeObserver && typeof ResizeObserver === 'function') {
          const observedCard = cardEl
          resizeObserverCard = observedCard
          resizeObserver = new ResizeObserver(() => {
            const nextHeight = observedCard.offsetHeight
            const nextTier = resolveCardWidthTier(observedCard)
            if (nextHeight > 0) markerEl.style.setProperty('--agy-card-ring-h', `${nextHeight}px`)
            if (markerEl.getAttribute('data-agy-card-width') !== nextTier) {
              markerEl.setAttribute('data-agy-card-width', nextTier)
              setRenderState(prev => prev.widthTier === nextTier ? prev : { ...prev, widthTier: nextTier })
            }
          })
          resizeObserver.observe(observedCard)
        }
      }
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

    syncAnchors()
    const machine = createComposerStateMachine(gatherFacts().facts, nextSnapshot => commitState(nextSnapshot))
    applyUpdate = () => {
      syncAnchors()
      const gathered = gatherFacts()
      commitState(machine.update(gathered.facts), gathered)
    }

    // The host may replace the composer card (or move the marker) without
    // remounting this slot; re-resolve and rebind the observers when that happens.
    const structureObserver = typeof MutationObserver === 'function'
      && typeof document !== 'undefined'
      && document.documentElement
      ? new MutationObserver(() => {
          const current = binding
          const anchors = resolveComposerAnchors(markerEl)
          if (!current && !anchors.cardEl && !anchors.textboxEl && !anchors.contentEl) return
          if (current
            && current.cardEl === anchors.cardEl
            && current.contentEl === anchors.contentEl
            && current.textboxEl === anchors.textboxEl) return
          applyUpdate()
        })
      : undefined

    reconcileRef.current = applyUpdate
    applyUpdate()
    if (structureObserver && typeof document !== 'undefined' && document.documentElement) {
      structureObserver.observe(document.documentElement, { childList: true, subtree: true })
    }

    const cleanups: Array<() => void> = []
    cleanups.push(observeMotionMedia((nextMedia) => {
      mediaSnapshot = nextMedia
      applyUpdate()
    }))

    return () => {
      reconcileRef.current = null
      structureObserver?.disconnect()
      disposeBinding()
      for (const cleanup of cleanups) cleanup()
      machine.dispose()
    }
  }, [sessionId])

  useEffect(() => {
    reconcileRef.current?.()
  }, [
    sessionId, sniffed.hasDraft, sniffed.attachmentCount, sniffed.inputPhase, sniffed.hasClaim,
    sniffed.sessionRunning, sniffed.sessionRemoved, sniffed.hasPromptError, sniffed.openState,
    sniffed.hasOpenError, composerBlock,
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
              } as CSSProperties}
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
  useInput: NonNullable<OverlaySlotProps['useInput']>
  useSession: NonNullable<OverlaySlotProps['useSession']>
}) {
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
        hasDraft, attachmentCount, inputPhase, hasClaim,
        sessionRunning, sessionRemoved, hasPromptError, openState, hasOpenError,
      }}
    />
  )
}

export function renderComposerOverlay({
  props,
  blockService,
  themes,
}: {
  readonly props: OverlaySlotProps
  readonly blockService: BlockServiceHandle
  readonly themes?: ThemeController
}) {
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
}
