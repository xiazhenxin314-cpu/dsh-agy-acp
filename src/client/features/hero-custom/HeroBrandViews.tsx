/**
 * Hero brand mark (with Canvas contour-particle morph, 4-point star spin easter egg,
 * & whale replay) and aurora stage frame.
 *
 * @module client/features/hero-custom/HeroBrandViews
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ThemePresetId } from '../../../shared/constants.js'
import type { EngineStore } from '../engine-toggle/store.js'
import type { ThemeController } from '../theme-engine/controller.js'
import { GlyphMark } from '../theme-engine/GlyphMark.js'
import { isMotionStatic, observeMotionMedia, readMotionMediaSnapshot } from '../theme-engine/motion-policy.js'
import { HeroParticleCanvas } from './HeroParticleCanvas.js'
import { useHeroCopySync } from './useHeroCopySync.js'

type HeroStatusExtras = {
  readonly staticVisualMode?: boolean
  readonly heroTitle?: string
  readonly heroBadge?: string
}

const STAR_SPIN_MS = 2000
type ThemeAvailabilitySnapshot = Pick<ReturnType<ThemeController['getSnapshot']>, 'available' | 'active'>
const noopSubscribe = () => () => {}
const inactiveThemeSnapshot = (): ThemeAvailabilitySnapshot => ({ available: false, active: 'dsh-native' })

function useThemeSnap(themes?: ThemeController): { customThemeActive: boolean; activeTheme: ThemePresetId } {
  const snap = useSyncExternalStore<ThemeAvailabilitySnapshot>(
    themes ? themes.subscribe : noopSubscribe,
    themes ? themes.getSnapshot : inactiveThemeSnapshot,
  )
  return {
    customThemeActive: snap.available && snap.active !== 'dsh-native',
    activeTheme: snap.available ? snap.active : 'dsh-native',
  }
}

const subscribeMotionMedia = (onStoreChange: () => void) => observeMotionMedia(() => onStoreChange())
const getMotionMediaStaticSnapshot = () => isMotionStatic(readMotionMediaSnapshot())
const useMotionMediaStatic = () => useSyncExternalStore(subscribeMotionMedia, getMotionMediaStaticSnapshot)

export function HeroBrandMark({
  size = 34,
  engine,
  themes,
  starLabel,
  dshLabel,
}: {
  size?: number
  engine: EngineStore
  themes?: ThemeController
  starLabel: string
  dshLabel: string
}) {
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const { customThemeActive, activeTheme } = useThemeSnap(themes)
  const mediaStatic = useMotionMediaStatic()
  const extras = snap.status as (typeof snap.status & HeroStatusExtras) | undefined
  const effectiveStatic = Boolean(extras?.staticVisualMode) || mediaStatic
  const sessionKey = snap.sessionId ?? ''
  const markRef = useRef<HTMLSpanElement>(null)
  const spinTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [spinning, setSpinning] = useState(false)
  const [whaleReplayNonce, setWhaleReplayNonce] = useState(0)

  useHeroCopySync(
    markRef,
    snap.family,
    extras?.heroTitle ?? '',
    extras?.heroBadge ?? '',
    effectiveStatic,
    activeTheme,
  )

  const clearSpinTimer = () => {
    if (spinTimerRef.current !== undefined) {
      clearTimeout(spinTimerRef.current)
      spinTimerRef.current = undefined
    }
  }

  useEffect(() => clearSpinTimer, [])
  useEffect(() => {
    if (snap.family !== 'agy-acp' || effectiveStatic) {
      clearSpinTimer()
      setSpinning(false)
    }
  }, [snap.family, effectiveStatic, sessionKey])

  const triggerSpin = () => {
    if (effectiveStatic) return
    clearSpinTimer()
    const startSpin = () => {
      setSpinning(true)
      spinTimerRef.current = setTimeout(() => {
        setSpinning(false)
        spinTimerRef.current = undefined
      }, STAR_SPIN_MS)
    }
    if (spinning) {
      setSpinning(false)
      queueMicrotask(startSpin)
    } else {
      startSpin()
    }
  }

  const triggerWhaleReplay = () => {
    if (!customThemeActive || effectiveStatic) return
    setWhaleReplayNonce(prev => prev + 1)
  }

  if (snap.family === 'agy-acp') {
    const showHalo = customThemeActive && !effectiveStatic
    return (
      <span
        ref={markRef}
        className="agy-acp-hero-mark"
        data-engine="AGY"
        data-spinning={spinning ? 'true' : undefined}
        role="button"
        tabIndex={0}
        aria-label={starLabel}
        onClick={triggerSpin}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            triggerSpin()
          }
        }}
      >
        {showHalo && <span className="agy-acp-hero-mark-halo" aria-hidden="true" />}
        <HeroParticleCanvas
          engineFamily="agy-acp"
          activeTheme={activeTheme}
          staticMode={effectiveStatic}
        />
        <GlyphMark
          engineFamily="agy-acp"
          size={size}
          customThemeActive={customThemeActive}
          staticMode={effectiveStatic}
          sessionKey={sessionKey}
          spinning={spinning}
        />
      </span>
    )
  }

  if (customThemeActive && !effectiveStatic) {
    return (
      <span
        ref={markRef}
        className="agy-acp-hero-whale-wrap"
        role="button"
        tabIndex={0}
        aria-label={dshLabel}
        onClick={triggerWhaleReplay}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            triggerWhaleReplay()
          }
        }}
      >
        <HeroParticleCanvas
          engineFamily="dsh"
          activeTheme={activeTheme}
          staticMode={effectiveStatic}
          replayNonce={whaleReplayNonce}
        />
        <GlyphMark
          engineFamily="dsh"
          size={size}
          customThemeActive={customThemeActive}
          staticMode={effectiveStatic}
          sessionKey={sessionKey}
          replayNonce={whaleReplayNonce}
        />
      </span>
    )
  }

  return (
    <span ref={markRef} className="agy-acp-hero-whale-wrap">
      <HeroParticleCanvas
        engineFamily="dsh"
        activeTheme={activeTheme}
        staticMode={effectiveStatic}
      />
      <GlyphMark
        engineFamily="dsh"
        size={size}
        customThemeActive={customThemeActive}
        staticMode={effectiveStatic}
        sessionKey={sessionKey}
      />
    </span>
  )
}

export function HeroAuroraFrame({
  hero,
  engine,
  themes,
  children,
}: {
  hero: boolean
  engine: EngineStore
  themes?: ThemeController
  children?: ReactNode
}) {
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const { customThemeActive } = useThemeSnap(themes)
  const mediaStatic = useMotionMediaStatic()
  const extras = snap.status as (typeof snap.status & HeroStatusExtras) | undefined
  const active = hero && customThemeActive && !Boolean(extras?.staticVisualMode) && !mediaStatic
  return (
    <div className="agy-acp-hero-frame" data-agy-hero-active={active ? 'true' : undefined}>
      {active && <div className="agy-acp-hero-aurora" aria-hidden="true" />}
      {children}
    </div>
  )
}
