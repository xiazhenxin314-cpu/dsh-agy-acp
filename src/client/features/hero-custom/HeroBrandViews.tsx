/**
 * Hero brand mark (with Canvas contour-particle morph, 4-point star spin easter egg,
 * & whale replay) and aurora + Gemini Twin-Star ASCII stage frame.
 *
 * @module client/features/hero-custom/HeroBrandViews
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ThemePresetId } from '../../../shared/constants.js'
import type { EngineStore } from '../engine-toggle/store.js'
import type { ThemeController } from '../theme-engine/controller.js'
import { GlyphMark } from '../theme-engine/GlyphMark.js'
import { isMotionStatic, observeMotionMedia, readMotionMediaSnapshot } from '../theme-engine/motion-policy.js'
import { HeroAsciiStarfield } from './HeroAsciiStarfield.js'
import { HeroParticleCanvas } from './HeroParticleCanvas.js'
import { useHeroCopySync } from './useHeroCopySync.js'

const STAR_SPIN_MS = 2000
type ThemeViewSnapshot = Pick<ReturnType<ThemeController['getSnapshot']>, 'available' | 'active' | 'colorScheme' | 'config'>
const noopSubscribe = () => () => {}
const inactiveThemeSnapshot: ThemeViewSnapshot = {
  available: false,
  active: 'dsh-native',
  colorScheme: 'dark',
  config: undefined,
}
const getInactiveThemeSnapshot = () => inactiveThemeSnapshot

function useThemeSnap(themes?: ThemeController): {
  customThemeActive: boolean
  activeTheme: ThemePresetId
  colorScheme: 'light' | 'dark'
  themeConfig: ThemeViewSnapshot['config']
} {
  const snap = useSyncExternalStore<ThemeViewSnapshot>(
    themes ? themes.subscribe : noopSubscribe,
    themes ? themes.getSnapshot : getInactiveThemeSnapshot,
  )
  return {
    customThemeActive: snap.available && snap.active !== 'dsh-native',
    activeTheme: snap.available ? snap.active : 'dsh-native',
    colorScheme: snap.colorScheme,
    themeConfig: snap.available ? snap.config : undefined,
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
  const { customThemeActive, activeTheme, themeConfig } = useThemeSnap(themes)
  const themeEnabled = themeConfig !== undefined
  const mediaStatic = useMotionMediaStatic()
  const effectiveStatic = Boolean(themeConfig?.staticVisualMode) || mediaStatic
  const sessionKey = snap.sessionId ?? ''
  const markRef = useRef<HTMLSpanElement>(null)
  const spinTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [spinning, setSpinning] = useState(false)
  const [whaleReplayNonce, setWhaleReplayNonce] = useState(0)

  useHeroCopySync(
    markRef,
    snap.family,
    themeConfig?.heroTitle ?? '',
    themeConfig?.heroBadge ?? '',
    effectiveStatic,
    activeTheme,
    themeEnabled,
  )

  const clearSpinTimer = () => {
    if (spinTimerRef.current !== undefined) {
      clearTimeout(spinTimerRef.current)
      spinTimerRef.current = undefined
    }
  }

  useEffect(() => clearSpinTimer, [])
  useEffect(() => {
    if (snap.family !== 'agy-acp' || effectiveStatic || !themeEnabled) {
      clearSpinTimer()
      setSpinning(false)
    }
  }, [snap.family, effectiveStatic, sessionKey, themeEnabled])

  const triggerSpin = () => {
    if (effectiveStatic || !themeEnabled) return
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
        role={themeEnabled ? 'button' : undefined}
        tabIndex={themeEnabled ? 0 : undefined}
        aria-label={themeEnabled ? starLabel : undefined}
        onClick={triggerSpin}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            triggerSpin()
          }
        }}
      >
        {themeEnabled && (
          <HeroParticleCanvas engineFamily="agy-acp" activeTheme={activeTheme} staticMode={effectiveStatic} />
        )}
        <GlyphMark
          engineFamily="agy-acp"
          size={size}
          customThemeActive={customThemeActive}
          staticMode={effectiveStatic}
          sessionKey={sessionKey}
          spinning={spinning}
        />
        {showHalo && <span className="agy-acp-hero-mark-halo" aria-hidden="true" />}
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
        {customThemeActive && (
          <HeroParticleCanvas engineFamily="dsh" activeTheme={activeTheme} staticMode={effectiveStatic} replayNonce={whaleReplayNonce} />
        )}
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
      {themeEnabled && (
        <HeroParticleCanvas engineFamily="dsh" activeTheme={activeTheme} staticMode={effectiveStatic} />
      )}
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
  const { customThemeActive, activeTheme, colorScheme, themeConfig } = useThemeSnap(themes)
  const mediaStatic = useMotionMediaStatic()
  const effectiveStatic = Boolean(themeConfig?.staticVisualMode) || mediaStatic
  const active = hero && customThemeActive && !effectiveStatic
  const asciiActive = active && snap.family === 'agy-acp' && (themeConfig?.heroAsciiEnabled ?? true)
  return (
    <div className="agy-acp-hero-frame" data-agy-hero-active={active ? 'true' : undefined}>
      {active && <div className="agy-acp-hero-aurora" aria-hidden="true" />}
      {asciiActive && (
        <HeroAsciiStarfield
          active={asciiActive}
          preset={activeTheme}
          scheme={colorScheme}
          layout={themeConfig?.heroAsciiLayout ?? 'twins-diagonal'}
          colorMode={themeConfig?.heroAsciiColorMode ?? 'mono-tint'}
          cellSize={themeConfig?.heroAsciiCellSize ?? 10}
        />
      )}
      {children}
    </div>
  )
}
