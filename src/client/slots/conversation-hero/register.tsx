import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { AGY_PROJECTION_KEY, PLUGIN_ID } from '../../../shared/constants.js'
import { DeepSeekWhaleIcon, GeminiAuroraIcon } from '../../features/brand-marks/BrandIcons.js'
import { useHeroCopySync } from '../../features/hero-custom/useHeroCopySync.js'
import { HeroCordisToggle } from '../../features/hero-cordis/HeroCordisToggle.js'
import { mainSessionId } from '../../features/engine-toggle/session.js'
import type { EngineStore } from '../../features/engine-toggle/store.js'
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

function HeroBrandMark({ size = 34, engine, starLabel }: { size?: number; engine: EngineStore; starLabel: string }) {
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const extras = snap.status as (typeof snap.status & HeroStatusExtras) | undefined
  const staticMode = Boolean(extras?.staticVisualMode)
  const heroTitle = extras?.heroTitle ?? ''
  const heroBadge = extras?.heroBadge ?? ''
  const markRef = useRef<HTMLSpanElement>(null)
  const spinTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [spinning, setSpinning] = useState(false)

  useHeroCopySync(markRef, snap.family, heroTitle, heroBadge, staticMode)

  useEffect(() => () => {
    if (spinTimerRef.current !== undefined) clearTimeout(spinTimerRef.current)
  }, [])

  const triggerSpin = () => {
    if (spinTimerRef.current !== undefined) clearTimeout(spinTimerRef.current)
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

  if (snap.family === 'agy-acp') {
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
        <span className="agy-acp-hero-mark-halo" aria-hidden="true" />
        <GeminiAuroraIcon size={Math.max(32, size + 2)} className="agy-acp-hero-mark-star" />
      </span>
    )
  }

  return (
    <span ref={markRef} className="agy-acp-hero-whale-wrap">
      <DeepSeekWhaleIcon size={size} monochrome className="agy-acp-hero-whale" />
    </span>
  )
}

function HeroAuroraFrame({ hero, engine, children }: { hero: boolean; engine: EngineStore; children?: ReactNode }) {
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const active = hero && snap.family === 'agy-acp'
  return (
    <div className="agy-acp-hero-frame" data-agy-hero-active={active ? 'true' : undefined}>
      {active && <div className="agy-acp-hero-aurora" aria-hidden="true" />}
      {children}
    </div>
  )
}

export function registerHeroSlot(ctx: Context, engine: EngineStore) {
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
  }, ({ size }: { size?: number }) => <HeroBrandMark size={size} engine={engine} starLabel={translate('hero.starSpin')} />))

  ctx.slots.inject('conversation.hero.frame', () => ctx.slots.register({
    name: 'conversation.hero.frame',
    id: `${PLUGIN_ID}/hero-stage`,
    order: -10,
  }, ({ hero, children }: { hero: boolean; children?: ReactNode }) => (
    <HeroAuroraFrame hero={hero} engine={engine}>{children}</HeroAuroraFrame>
  )))
}
