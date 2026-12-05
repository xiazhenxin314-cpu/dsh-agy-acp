/**
 * Deterministic multi-state Composer Neon Flow FSM & WeakSet editing-intent capture.
 * Pure decision table + per-card debounced state machine with zero DOM text reads.
 */

export type ComposerVisualState =
  | 'hidden'
  | 'idle-empty'
  | 'focused-idle'
  | 'typing-active'
  | 'submitting'
  | 'model-working'
  | 'error-or-locked'

export type ComposerLockKind = 'error' | 'locked' | null
export type ComposerRunState = 'idle' | 'submitting' | 'working' | 'error' | 'locked'
export type ComposerPhase = 'hero' | 'active' | 'settling' | 'unknown'
export type ComposerInputPhase = 'plain' | 'adjudicating' | 'claimed' | 'submitting' | 'sending' | 'inert'

export const COMPOSER_SUBMITTING_ENTER_MS = 60
export const COMPOSER_WORKING_ENTER_MS = 120
export const COMPOSER_WORKING_EXIT_MS = 220
export const COMPOSER_IDLE_CLEAR_MS = 100
export const COMPOSER_BLUR_RECHECK_MS = 80

export interface ComposerStateFacts {
  readonly sessionId?: string | null
  readonly customThemeActive: boolean
  readonly phase: ComposerPhase
  readonly visible: boolean
  readonly inputPhase?: ComposerInputPhase
  readonly hasDraft?: boolean
  readonly hasAttachments?: boolean
  readonly hasClaim?: boolean
  readonly composing?: boolean
  readonly editingIntent?: boolean
  readonly editorFocused?: boolean
  readonly sessionRunning?: boolean | undefined
  readonly hasError?: boolean
  readonly isLocked?: boolean
}

export interface ComposerStateSnapshot {
  readonly state: ComposerVisualState
  readonly runState: ComposerRunState
  readonly lockKind: ComposerLockKind
  readonly phase: ComposerPhase
  readonly editorFocused: boolean
  readonly hasContent: boolean
}

export interface ComposerTimerScheduler {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

const defaultScheduler: ComposerTimerScheduler = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
}

const activeEditingInputs = new WeakSet<HTMLElement>()

export function hasComposerEditingIntent(textbox: HTMLElement | null | undefined): boolean {
  return Boolean(textbox && activeEditingInputs.has(textbox))
}

/**
 * Bind timerless editing-intent tracking on a card's `[data-composer-input][role="textbox"]`.
 * Never reads or copies draft text into any DOM attribute.
 */
export function bindComposerEditingIntent(
  textbox: HTMLElement,
  onIntentChange: (active: boolean) => void,
): () => void {
  let disposed = false
  let current = activeEditingInputs.has(textbox)
  let pendingBlurToken = 0

  const setIntent = (next: boolean) => {
    if (disposed || next === current) return
    current = next
    if (next) activeEditingInputs.add(textbox)
    else activeEditingInputs.delete(textbox)
    onIntentChange(next)
  }

  const onEditSignal = () => {
    pendingBlurToken += 1
    setIntent(true)
  }

  const onPointerDown = () => {
    pendingBlurToken += 1
  }

  const onCompositionEnd = () => {
    const token = ++pendingBlurToken
    queueMicrotask(() => {
      if (disposed || token !== pendingBlurToken) return
      // Let host draft/attachment snapshot retain typing-active if text was committed;
      // clear ephemeral editing-intent so cancelled IME does not get stuck.
      setIntent(false)
    })
  }

  const onFocusOut = () => {
    const token = ++pendingBlurToken
    queueMicrotask(() => {
      if (disposed || token !== pendingBlurToken) return
      const active = typeof document !== 'undefined' ? document.activeElement : null
      if (active === textbox || (active instanceof Node && textbox.contains(active))) return
      setIntent(false)
    })
  }

  textbox.addEventListener('beforeinput', onEditSignal)
  textbox.addEventListener('input', onEditSignal)
  textbox.addEventListener('compositionstart', onEditSignal)
  textbox.addEventListener('compositionend', onCompositionEnd)
  textbox.addEventListener('pointerdown', onPointerDown)
  textbox.addEventListener('focusout', onFocusOut)

  return () => {
    disposed = true
    pendingBlurToken += 1
    activeEditingInputs.delete(textbox)
    textbox.removeEventListener('beforeinput', onEditSignal)
    textbox.removeEventListener('input', onEditSignal)
    textbox.removeEventListener('compositionstart', onEditSignal)
    textbox.removeEventListener('compositionend', onCompositionEnd)
    textbox.removeEventListener('pointerdown', onPointerDown)
    textbox.removeEventListener('focusout', onFocusOut)
  }
}

export function isSubmittingInputPhase(phase?: ComposerInputPhase): boolean {
  return phase === 'adjudicating' || phase === 'submitting' || phase === 'sending'
}

export function hasComposerContent(facts: ComposerStateFacts): boolean {
  return Boolean(
    facts.hasDraft
    || facts.hasAttachments
    || facts.hasClaim
    || facts.composing
    || facts.editingIntent,
  )
}

/**
 * Pure instantaneous priority decision table without debounce hysteresis.
 * Priority: hidden -> error-or-locked -> model-working -> submitting -> typing-active -> focused-idle -> idle-empty.
 */
export function resolveComposerState(facts: ComposerStateFacts): ComposerStateSnapshot {
  const hasContent = hasComposerContent(facts)
  const editorFocused = Boolean(facts.editorFocused)

  if (!facts.customThemeActive || facts.phase === 'settling' || !facts.visible) {
    return { state: 'hidden', runState: 'idle', lockKind: null, phase: facts.phase, editorFocused, hasContent }
  }
  if (facts.hasError) {
    return { state: 'error-or-locked', runState: 'error', lockKind: 'error', phase: facts.phase, editorFocused, hasContent }
  }
  if (facts.isLocked) {
    return { state: 'error-or-locked', runState: 'locked', lockKind: 'locked', phase: facts.phase, editorFocused, hasContent }
  }
  if (facts.sessionRunning === true) {
    return { state: 'model-working', runState: 'working', lockKind: null, phase: facts.phase, editorFocused, hasContent }
  }
  if (isSubmittingInputPhase(facts.inputPhase)) {
    return { state: 'submitting', runState: 'submitting', lockKind: null, phase: facts.phase, editorFocused, hasContent }
  }
  if (hasContent) {
    return { state: 'typing-active', runState: 'idle', lockKind: null, phase: facts.phase, editorFocused, hasContent }
  }
  if (editorFocused) {
    return { state: 'focused-idle', runState: 'idle', lockKind: null, phase: facts.phase, editorFocused, hasContent }
  }
  return { state: 'idle-empty', runState: 'idle', lockKind: null, phase: facts.phase, editorFocused, hasContent }
}

function snapshotsEqual(a: ComposerStateSnapshot, b: ComposerStateSnapshot): boolean {
  return (
    a.state === b.state
    && a.runState === b.runState
    && a.lockKind === b.lockKind
    && a.phase === b.phase
    && a.editorFocused === b.editorFocused
    && a.hasContent === b.hasContent
  )
}

export interface ComposerStateMachine {
  update(facts: ComposerStateFacts): ComposerStateSnapshot
  getSnapshot(): ComposerStateSnapshot
  dispose(): void
}

/**
 * Stateful per-card debounced FSM enforcing §4.4 transition windows:
 * - submitting: >=60ms enter, immediate exit
 * - model-working: >=120ms enter, >=220ms exit on explicit false; 0ms exit on session change/hidden/error/lock
 * - idle-empty: >=100ms clear from typing-active
 * - focused-idle: 80ms blur recheck
 */
export function createComposerStateMachine(
  initialFacts: ComposerStateFacts,
  onChange?: (snapshot: ComposerStateSnapshot) => void,
  scheduler: ComposerTimerScheduler = defaultScheduler,
): ComposerStateMachine {
  let disposed = false
  let currentFacts = initialFacts
  let currentSessionId = initialFacts.sessionId ?? null

  let submittingActive = false
  let workingActive = false
  let typingLatch = hasComposerContent(initialFacts)
  let focusLatch = Boolean(initialFacts.editorFocused)

  let submittingEnterTimer: unknown
  let workingEnterTimer: unknown
  let workingExitTimer: unknown
  let idleClearTimer: unknown
  let blurRecheckTimer: unknown

  const clearTimer = (handle: unknown): undefined => {
    if (handle !== undefined) scheduler.clearTimeout(handle)
    return undefined
  }

  const clearAllTimers = () => {
    submittingEnterTimer = clearTimer(submittingEnterTimer)
    workingEnterTimer = clearTimer(workingEnterTimer)
    workingExitTimer = clearTimer(workingExitTimer)
    idleClearTimer = clearTimer(idleClearTimer)
    blurRecheckTimer = clearTimer(blurRecheckTimer)
  }

  const computeSnapshot = (): ComposerStateSnapshot => {
    const hasContent = hasComposerContent(currentFacts)
    const editorFocused = Boolean(currentFacts.editorFocused)
    const hidden = !currentFacts.customThemeActive || currentFacts.phase === 'settling' || !currentFacts.visible

    if (hidden) {
      return { state: 'hidden', runState: 'idle', lockKind: null, phase: currentFacts.phase, editorFocused, hasContent }
    }
    if (currentFacts.hasError) {
      return { state: 'error-or-locked', runState: 'error', lockKind: 'error', phase: currentFacts.phase, editorFocused, hasContent }
    }
    if (currentFacts.isLocked) {
      return { state: 'error-or-locked', runState: 'locked', lockKind: 'locked', phase: currentFacts.phase, editorFocused, hasContent }
    }
    if (workingActive) {
      return { state: 'model-working', runState: 'working', lockKind: null, phase: currentFacts.phase, editorFocused, hasContent }
    }
    if (submittingActive) {
      return { state: 'submitting', runState: 'submitting', lockKind: null, phase: currentFacts.phase, editorFocused, hasContent }
    }
    if (hasContent || typingLatch) {
      return { state: 'typing-active', runState: 'idle', lockKind: null, phase: currentFacts.phase, editorFocused, hasContent }
    }
    if (editorFocused || focusLatch) {
      return { state: 'focused-idle', runState: 'idle', lockKind: null, phase: currentFacts.phase, editorFocused, hasContent }
    }
    return { state: 'idle-empty', runState: 'idle', lockKind: null, phase: currentFacts.phase, editorFocused, hasContent }
  }

  let snapshot = computeSnapshot()

  const emitIfChanged = () => {
    if (disposed) return
    const next = computeSnapshot()
    if (snapshotsEqual(snapshot, next)) return
    snapshot = next
    onChange?.(next)
  }

  const reconcileTimers = (facts: ComposerStateFacts) => {
    const hidden = !facts.customThemeActive || facts.phase === 'settling' || !facts.visible
    const errorOrLocked = Boolean(facts.hasError || facts.isLocked)

    if (hidden || errorOrLocked) {
      clearAllTimers()
      submittingActive = false
      workingActive = false
      typingLatch = hasComposerContent(facts)
      focusLatch = Boolean(facts.editorFocused)
      return
    }

    // 1. model-working (120ms enter, 220ms exit on explicit false)
    if (facts.sessionRunning === true) {
      workingExitTimer = clearTimer(workingExitTimer)
      if (!workingActive && workingEnterTimer === undefined) {
        workingEnterTimer = scheduler.setTimeout(() => {
          workingEnterTimer = undefined
          if (disposed) return
          workingActive = true
          emitIfChanged()
        }, COMPOSER_WORKING_ENTER_MS)
      }
    } else if (facts.sessionRunning === false) {
      workingEnterTimer = clearTimer(workingEnterTimer)
      if (workingActive && workingExitTimer === undefined) {
        workingExitTimer = scheduler.setTimeout(() => {
          workingExitTimer = undefined
          if (disposed) return
          workingActive = false
          emitIfChanged()
        }, COMPOSER_WORKING_EXIT_MS)
      }
    } else {
      // sessionRunning === undefined (unknown): do not start enter or idle-exit timers
      workingEnterTimer = clearTimer(workingEnterTimer)
    }

    // 2. submitting (60ms enter, immediate 0ms exit on leave)
    if (isSubmittingInputPhase(facts.inputPhase)) {
      if (!submittingActive && submittingEnterTimer === undefined) {
        submittingEnterTimer = scheduler.setTimeout(() => {
          submittingEnterTimer = undefined
          if (disposed) return
          submittingActive = true
          emitIfChanged()
        }, COMPOSER_SUBMITTING_ENTER_MS)
      }
    } else {
      submittingEnterTimer = clearTimer(submittingEnterTimer)
      submittingActive = false
    }

    // 3. typing-active -> idle-empty/focused-idle (100ms clear after empty)
    if (hasComposerContent(facts)) {
      idleClearTimer = clearTimer(idleClearTimer)
      typingLatch = true
    } else if (typingLatch && idleClearTimer === undefined) {
      idleClearTimer = scheduler.setTimeout(() => {
        idleClearTimer = undefined
        if (disposed) return
        typingLatch = false
        emitIfChanged()
      }, COMPOSER_IDLE_CLEAR_MS)
    }

    // 4. focused-idle (immediate focus, 80ms blur recheck)
    if (facts.editorFocused) {
      blurRecheckTimer = clearTimer(blurRecheckTimer)
      focusLatch = true
    } else if (focusLatch && blurRecheckTimer === undefined) {
      blurRecheckTimer = scheduler.setTimeout(() => {
        blurRecheckTimer = undefined
        if (disposed) return
        focusLatch = false
        emitIfChanged()
      }, COMPOSER_BLUR_RECHECK_MS)
    }
  }

  reconcileTimers(initialFacts)
  snapshot = computeSnapshot()

  return {
    update(facts: ComposerStateFacts) {
      if (disposed) return snapshot
      const nextSessionId = facts.sessionId ?? null
      if (nextSessionId !== currentSessionId) {
        currentSessionId = nextSessionId
        clearAllTimers()
        submittingActive = false
        workingActive = false
        typingLatch = hasComposerContent(facts)
        focusLatch = Boolean(facts.editorFocused)
      }
      currentFacts = facts
      reconcileTimers(facts)
      const next = computeSnapshot()
      if (!snapshotsEqual(snapshot, next)) {
        snapshot = next
        onChange?.(next)
      }
      return snapshot
    },
    getSnapshot: () => snapshot,
    dispose() {
      if (disposed) return
      disposed = true
      clearAllTimers()
    },
  }
}

export interface ComposerStateAttributes {
  readonly 'data-agy-composer-state': ComposerVisualState
  readonly 'data-agy-run-state': ComposerRunState
  readonly 'data-agy-composer-phase': ComposerPhase
  readonly 'data-agy-motion': 'static' | 'dynamic'
  readonly 'data-agy-lock-kind'?: 'error' | 'locked'
}

export function buildComposerStateAttributes(
  snapshot: ComposerStateSnapshot,
  motionStatic: boolean,
): ComposerStateAttributes {
  return {
    'data-agy-composer-state': snapshot.state,
    'data-agy-run-state': snapshot.runState,
    'data-agy-composer-phase': snapshot.phase,
    'data-agy-motion': motionStatic ? 'static' : 'dynamic',
    ...(snapshot.lockKind ? { 'data-agy-lock-kind': snapshot.lockKind } : {}),
  }
}
