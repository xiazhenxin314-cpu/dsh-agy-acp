import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { AGY_PROJECTION_KEY, PLUGIN_ID } from '../../../shared/constants.js'
import { useHeroCopySync } from '../../features/hero-custom/useHeroCopySync.js'
import { HeroCordisToggle } from '../../features/hero-cordis/HeroCordisToggle.js'
import { mainSessionId } from '../../features/engine-toggle/session.js'
import type { EngineStore } from '../../features/engine-toggle/store.js'
import type { ThemeController } from '../../features/theme-engine/controller.js'
import { GlyphMark } from '../../features/theme-engine/GlyphMark.js'
import {
  isMotionStatic,
  observeMotionMedia,
  readMotionMediaSnapshot,
} from '../../features/theme-engine/motion-policy.js'
import { LOCALE_NS } from '../../messages.js'

type OptionsRuntime = PropsRuntime<'conversation.hero.options'>
type OptionsProps = Omit<OptionsRuntime, 'sessionId' | 'useSessions' | 'useProjection'>
  & Partial<Pick<OptionsRuntime, 'sessionId' | 'useSessions' | 'useProjection'>>
  & PropsLocale<typeof LOCALE_NS>

type HeroStatusExtras = {
  readonly staticVisualMode?: boolean
  readonly heroTitle?: string
  readonly heroBadge?: string
}

const STAR_SPIN_MS = 2000

type ThemeAvailabilitySnapshot = Pick<ReturnType<ThemeController['getSnapshot']>, 'available' | 'active'>

const noopSubscribe = () => () => {}
const inactiveThemeSnapshot = (): ThemeAvailabilitySnapshot => ({ available: false, active: 'dsh-native' })

function useThemeActive(themes?: ThemeController): boolean {
  const snap = useSyncExternalStore<ThemeAvailabilitySnapshot>(
    themes ? themes.subscribe : noopSubscribe,
    themes ? themes.getSnapshot : inactiveThemeSnapshot,
  )
  return snap.available && snap.active !== 'dsh-native'
}

function subscribeMotionMedia(onStoreChange: () => void): () => void {
  return observeMotionMedia(() => onStoreChange())
}

function getMotionMediaStaticSnapshot(): boolean {
  return isMotionStatic(readMotionMediaSnapshot())
}

function useMotionMediaStatic(): boolean {
  return useSyncExternalStore(subscribeMotionMedia, getMotionMediaStaticSnapshot)
}

function HeroBrandMark({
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
  const customThemeActive = useThemeActive(themes)
  const mediaStatic = useMotionMediaStatic()
  const extras = snap.status as (typeof snap.status & HeroStatusExtras) | undefined
  const staticMode = Boolean(extras?.staticVisualMode)
  const effectiveStatic = staticMode || mediaStatic
  const sessionKey = snap.sessionId ?? ''
  const heroTitle = extras?.heroTitle ?? ''
  const heroBadge = extras?.heroBadge ?? ''
  const markRef = useRef<HTMLSpanElement>(null)
  const spinTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [spinning, setSpinning] = useState(false)
  const [whaleReplayNonce, setWhaleReplayNonce] = useState(0)

  useHeroCopySync(markRef, snap.family, heroTitle, heroBadge, effectiveStatic)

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

function HeroAuroraFrame({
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
  const customThemeActive = useThemeActive(themes)
  const mediaStatic = useMotionMediaStatic()
  const extras = snap.status as (typeof snap.status & HeroStatusExtras) | undefined
  const staticMode = Boolean(extras?.staticVisualMode)
  const active = hero && customThemeActive && !staticMode && !mediaStatic
  return (
    <div className="agy-acp-hero-frame" data-agy-hero-active={active ? 'true' : undefined}>
      {active && <div className="agy-acp-hero-aurora" aria-hidden="true" />}
      {children}
    </div>
  )
}

export function registerHeroSlot(ctx: Context, engine: EngineStore, themes?: ThemeController) {
  const translate = typeof ctx.locale?.bind === 'function'
    ? ctx.locale.bind(LOCALE_NS)
    : ((key: string) => key)

  function WithSession({ useSessions, sessionId, ...rest }: {
    useSessions: NonNullable<OptionsProps['useSessions']>
    sessionId?: OptionsRuntime['sessionId']
    useProjection?: OptionsProps['useProjection']
    t: OptionsProps['t']
  }) {
    const activeId = useSessions(mainSessionId)
    return <WithProjection sessionId={sessionId ?? activeId ?? engine.getSnapshot().sessionId} {...rest} />
  }

  function WithProjection({ useProjection, sessionId, t }: {
    useProjection?: OptionsProps['useProjection']
    sessionId?: OptionsRuntime['sessionId']
    t: OptionsProps['t']
  }) {
    if (!useProjection) return <HeroCordisToggle sessionId={sessionId} engine={engine} t={t} />
    return <ProjectedHeroCordis useProjection={useProjection} sessionId={sessionId} t={t} />
  }

  function ProjectedHeroCordis({ useProjection, sessionId, t }: {
    useProjection: NonNullable<OptionsProps['useProjection']>
    sessionId?: OptionsRuntime['sessionId']
    t: OptionsProps['t']
  }) {
    const runtime = useProjection(AGY_PROJECTION_KEY)
    const model = useProjection('modelSelection')
    return <HeroCordisToggle sessionId={sessionId} runtime={runtime} model={model} engine={engine} t={t} />
  }

  ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
    name: 'conversation.hero.options',
    id: `${PLUGIN_ID}/cordis`,
    order: 20,
    locale: LOCALE_NS,
  }, ({ sessionId, useSessions, useProjection, t }: OptionsProps) => (
    useSessions
      ? <WithSession useSessions={useSessions} sessionId={sessionId} useProjection={useProjection} t={t} />
      : <WithProjection sessionId={sessionId ?? engine.getSnapshot().sessionId} useProjection={useProjection} t={t} />
  )))

  ctx.slots.inject('conversation.hero.brand.mark', () => ctx.slots.register({
    name: 'conversation.hero.brand.mark',
    priority: -10,
  }, ({ size }: { size?: number }) => (
    <HeroBrandMark
      size={size}
      engine={engine}
      themes={themes}
      starLabel={translate('hero.starSpin')}
      dshLabel={translate('sidebar.engineDsh')}
    />
  )))

  ctx.slots.inject('conversation.hero.frame', () => ctx.slots.register({
    name: 'conversation.hero.frame',
    id: `${PLUGIN_ID}/hero-stage`,
    order: -10,
  }, ({ hero, children }: { hero: boolean; children?: ReactNode }) => (
    <HeroAuroraFrame hero={hero} engine={engine} themes={themes}>{children}</HeroAuroraFrame>
  )))
}
