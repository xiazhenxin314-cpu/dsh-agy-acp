/**
 * Composer Outer-Border Dot-Matrix Comet overlay React component driven by the 6-state FSM.
 * Orbits strictly outside `[data-composer-card]` (`0..16px`), charges on typing/working,
 * and dissipates naturally when typing pauses. Suspends completely in 0-GPU static mode.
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
} from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ThemePresetId } from '../../../shared/constants.js'
import type { ThemeController } from './controller.js'
import { mountOuterCometCanvas } from './composer-comet.js'
import {
  FALLBACK_SNIFFED_FACTS,
  NOOP_BLOCK_STORE,
  areComposerAnchorsConnected,
  createFrameCoalescer,
  isElementVisiblyMounted,
  observeComposerAttributes,
  readComposerPhase,
  readDocumentThemeActive,
  readDomInputPhase,
  readTextboxFocused,
  removeStylePropertyIfPresent,
  resolveCardWidthTier,
  resolveComposerAnchors,
  resolveStructureObserveRoot,
  setStylePropertyIfChanged,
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

interface ThemeVisualState {
  readonly active: boolean
  readonly preset: ThemePresetId
  readonly scheme: 'light' | 'dark'
}

const SSR_THEME_STATE: ThemeVisualState = { active: false, preset: 'dsh-native', scheme: 'dark' }

function readThemeVisualState(themes?: ThemeController): ThemeVisualState {
  if (themes) {
    const snap = themes.getSnapshot()
    return {
      active: snap.available && snap.active !== 'dsh-native',
      preset: snap.active,
      scheme: snap.colorScheme === 'light' ? 'light' : 'dark',
    }
  }
  const attrPreset = typeof document !== 'undefined'
    ? (document.documentElement.getAttribute('data-agy-theme') as ThemePresetId | null)
    : null
  const attrScheme = typeof document !== 'undefined'
    ? document.documentElement.getAttribute('data-agy-scheme')
    : null
  return {
    active: readDocumentThemeActive(),
    preset: attrPreset ?? 'gemini-optical',
    scheme: attrScheme === 'light' ? 'light' : 'dark',
  }
}

function useThemeVisualState(themes?: ThemeController): ThemeVisualState {
  // useSyncExternalStore compares snapshots with Object.is, so the object must be
  // memoized field-by-field or every store read looks like a brand-new state.
  const cache = useRef<ThemeVisualState>(SSR_THEME_STATE)
  return useSyncExternalStore(
    themes ? themes.subscribe : subscribeDocumentThemeAttr,
    () => {
      const next = readThemeVisualState(themes)
      const prev = cache.current
      if (prev.active === next.active && prev.preset === next.preset && prev.scheme === next.scheme) return prev
      cache.current = next
      return next
    },
    () => SSR_THEME_STATE,
  )
}

function ComposerStateMarkerCore({
  blockService,
  sessionId,
  sniffed,
  preset,
  scheme,
}: {
  readonly blockService: BlockServiceHandle
  readonly sessionId?: string
  readonly sniffed: SniffedInputFacts
  readonly preset: ThemePresetId
  readonly scheme: 'light' | 'dark'
}) {
  const markerRef = useRef<HTMLSpanElement | null>(null)
  const cometRef = useRef<HTMLCanvasElement | null>(null)
  const blocksRegistry = useSyncExternalStore(blockService.subscribe, blockService.getSnapshot, () => undefined)

  const blockStore = useMemo<BlockStoreLike>(() => {
    if (!sessionId || typeof blocksRegistry?.storeFor !== 'function') return NOOP_BLOCK_STORE
    const store = blocksRegistry.storeFor(sessionId)
    return store && typeof store.getSnapshot === 'function' && typeof store.subscribe === 'function'
      ? store
      : NOOP_BLOCK_STORE
  }, [blocksRegistry, sessionId])

  const composerBlock = useSyncExternalStore(blockStore.subscribe, blockStore.getSnapshot, () => undefined)
  const latestPropsRef = useRef({ sessionId, sniffed, composerBlock, preset, scheme })
  latestPropsRef.current = { sessionId, sniffed, composerBlock, preset, scheme }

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
  const lastTypeTimeRef = useRef(0)

  useLayoutEffect(() => {
    const markerEl = markerRef.current
    if (!markerEl) return

    let disposed = false
    let mediaSnapshot = readMotionMediaSnapshot()
    let resizeObserver: ResizeObserver | undefined
    let resizeObserverCard: HTMLElement | null = null
    let binding: ComposerBinding | null = null
    let observedStaticMode: boolean | null = null
    let structureRoot: Element | null = null
    let applyUpdate: () => void = () => {}

    const coalescer = createFrameCoalescer(() => {
      if (!disposed) applyUpdate()
    })
    const attributeObserver = typeof MutationObserver === 'function'
      ? new MutationObserver(coalescer.schedule)
      : undefined
    const structureObserver = typeof MutationObserver === 'function'
      ? new MutationObserver(() => {
          if (areComposerAnchorsConnected(binding)) return
          coalescer.schedule()
        })
      : undefined

    const syncObservers = (anchors: ComposerAnchors, staticMode: boolean) => {
      if (attributeObserver && observedStaticMode !== staticMode) {
        observeComposerAttributes(attributeObserver, anchors, staticMode)
        observedStaticMode = staticMode
      }
      if (!structureObserver) return
      if (staticMode) {
        if (structureRoot !== null) {
          structureObserver.disconnect()
          structureRoot = null
        }
        return
      }
      const nextRoot = resolveStructureObserveRoot(markerEl, anchors)
      if (nextRoot === structureRoot && structureRoot?.isConnected) return
      structureObserver.disconnect()
      structureRoot = nextRoot
      if (nextRoot) structureObserver.observe(nextRoot, { childList: true, subtree: true })
    }

    const disposeBinding = () => {
      resizeObserver?.disconnect()
      resizeObserver = undefined
      resizeObserverCard = null
      attributeObserver?.disconnect()
      observedStaticMode = null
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
        const onInput = () => {
          lastTypeTimeRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now()
        }
        textbox.addEventListener('input', onInput)
        current.cleanups.push(() => textbox.removeEventListener('input', onInput))
        current.cleanups.push(bindComposerEditingIntent(textbox, active => {
          current.editingIntent = active
          if (active) onInput()
          applyUpdate()
        }))
      }
      syncObservers(anchors, readDocumentStaticFlag())
    }

    const syncAnchors = () => {
      const anchors = resolveComposerAnchors(markerEl)
      if (binding
        && binding.cardEl === anchors.cardEl
        && binding.contentEl === anchors.contentEl
        && binding.textboxEl === anchors.textboxEl) {
        syncObservers(anchors, readDocumentStaticFlag())
        return
      }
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
      const cometDisabled = motionStatic || nextSnapshot.state === 'hidden' || nextSnapshot.state === 'error-or-locked'
      const cardEl = binding?.cardEl ?? null
      const measuredHeight = !cometDisabled && cardEl ? cardEl.offsetHeight : 0

      syncMarkerAttributes(markerEl, nextSnapshot, motionStatic, widthTier, workspaceTrigger)
      if (cometDisabled || !cardEl) {
        removeStylePropertyIfPresent(markerEl, '--agy-card-ring-h')
        resizeObserver?.disconnect()
        resizeObserver = undefined
        resizeObserverCard = null
      } else {
        if (measuredHeight > 0) setStylePropertyIfChanged(markerEl, '--agy-card-ring-h', `${measuredHeight}px`)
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
            if (nextHeight > 0) setStylePropertyIfChanged(markerEl, '--agy-card-ring-h', `${nextHeight}px`)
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
      if (disposed) return
      syncAnchors()
      const gathered = gatherFacts()
      commitState(machine.update(gathered.facts), gathered)
    }

    reconcileRef.current = applyUpdate
    applyUpdate()

    const cleanups: Array<() => void> = []
    cleanups.push(observeMotionMedia((nextMedia) => {
      mediaSnapshot = nextMedia
      coalescer.schedule()
    }))

    return () => {
      disposed = true
      coalescer.cancel()
      reconcileRef.current = null
      structureObserver?.disconnect()
      structureRoot = null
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
  const showComet = !renderState.motionStatic
    && renderState.snapshot.state !== 'hidden'
    && renderState.snapshot.state !== 'error-or-locked'

  useEffect(() => {
    if (!showComet || !cometRef.current) return
    return mountOuterCometCanvas(cometRef.current, () => ({
      state: renderState.snapshot.state,
      editorFocused: renderState.snapshot.editorFocused,
      preset: latestPropsRef.current.preset,
      scheme: latestPropsRef.current.scheme,
      lastTypeTime: lastTypeTimeRef.current,
    }))
  }, [showComet, renderState.snapshot.state, renderState.snapshot.editorFocused])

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
      {showComet ? <canvas ref={cometRef} className="agy-acp-composer-comet" aria-hidden="true" /> : null}
    </span>
  )
}

function ComposerStateMarkerWithHooks({
  blockService,
  sessionId,
  useInput,
  useSession,
  preset,
  scheme,
}: {
  blockService: BlockServiceHandle
  sessionId?: string
  useInput: NonNullable<OverlaySlotProps['useInput']>
  useSession: NonNullable<OverlaySlotProps['useSession']>
  preset: ThemePresetId
  scheme: 'light' | 'dark'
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
      preset={preset}
      scheme={scheme}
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
  const { active, preset, scheme } = useThemeVisualState(themes)
  if (!active) return null
  if (typeof props.useInput === 'function' && typeof props.useSession === 'function') {
    return (
      <ComposerStateMarkerWithHooks
        blockService={blockService}
        sessionId={props.sessionId}
        useInput={props.useInput}
        useSession={props.useSession}
        preset={preset}
        scheme={scheme}
      />
    )
  }
  return <ComposerStateMarkerCore blockService={blockService} sessionId={props.sessionId} preset={preset} scheme={scheme} sniffed={FALLBACK_SNIFFED_FACTS} />
}
