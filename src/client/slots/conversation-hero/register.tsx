/**
 * Thin slot adapter for `conversation.hero.options`, `conversation.hero.brand.mark`, and `conversation.hero.frame`.
 *
 * @module client/slots/conversation-hero/register
 */
import type { ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { AGY_PROJECTION_KEY, PLUGIN_ID } from '../../../shared/constants.js'
import { HeroAuroraFrame, HeroBrandMark } from '../../features/hero-custom/HeroBrandViews.js'
import { registerNativeWhaleFrameGuard } from '../../features/hero-custom/native-whale-frame-guard.js'
import { HeroCordisToggle } from '../../features/hero-cordis/HeroCordisToggle.js'
import { mainSessionId } from '../../features/engine-toggle/session.js'
import type { EngineStore } from '../../features/engine-toggle/store.js'
import type { ThemeController } from '../../features/theme-engine/controller.js'
import { LOCALE_NS } from '../../messages.js'

type OptionsRuntime = PropsRuntime<'conversation.hero.options'>
type OptionsProps = Omit<OptionsRuntime, 'sessionId' | 'useSessions' | 'useProjection'>
  & Partial<Pick<OptionsRuntime, 'sessionId' | 'useSessions' | 'useProjection'>>
  & PropsLocale<typeof LOCALE_NS>

export function registerHeroSlot(ctx: Context, engine: EngineStore, themes?: ThemeController): void {
  if (themes) registerNativeWhaleFrameGuard(ctx, themes, engine)
  const translate = typeof ctx.locale?.bind === 'function' ? ctx.locale.bind(LOCALE_NS) : ((key: string) => key)

  function ProjectedHeroCordis({ useProjection, sessionId, t }: {
    useProjection: NonNullable<OptionsProps['useProjection']>
    sessionId?: OptionsRuntime['sessionId']
    t: OptionsProps['t']
  }) {
    const runtime = useProjection(AGY_PROJECTION_KEY)
    const model = useProjection('modelSelection')
    return <HeroCordisToggle sessionId={sessionId} runtime={runtime} model={model} engine={engine} t={t} />
  }

  function WithProjection({ useProjection, sessionId, t }: Pick<OptionsProps, 'useProjection' | 'sessionId' | 't'>) {
    return useProjection
      ? <ProjectedHeroCordis useProjection={useProjection} sessionId={sessionId} t={t} />
      : <HeroCordisToggle sessionId={sessionId} engine={engine} t={t} />
  }

  function WithSession({ useSessions, sessionId, ...rest }: {
    useSessions: NonNullable<OptionsProps['useSessions']>
    sessionId?: OptionsRuntime['sessionId']
    useProjection?: OptionsProps['useProjection']
    t: OptionsProps['t']
  }) {
    const activeId = useSessions(mainSessionId)
    return <WithProjection sessionId={sessionId ?? activeId ?? engine.getSnapshot().sessionId} {...rest} />
  }

  ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
    name: 'conversation.hero.options', id: `${PLUGIN_ID}/cordis`, order: 20, locale: LOCALE_NS,
  }, ({ sessionId, useSessions, useProjection, t }: OptionsProps) => (
    useSessions
      ? <WithSession useSessions={useSessions} sessionId={sessionId} useProjection={useProjection} t={t} />
      : <WithProjection sessionId={sessionId ?? engine.getSnapshot().sessionId} useProjection={useProjection} t={t} />
  )))

  ctx.slots.inject('conversation.hero.brand.mark', () => ctx.slots.register({
    name: 'conversation.hero.brand.mark', priority: -10,
  }, ({ size }: { size?: number }) => (
    <HeroBrandMark size={size} engine={engine} themes={themes} starLabel={translate('hero.starSpin')} dshLabel={translate('sidebar.engineDsh')} />
  )))

  ctx.slots.inject('conversation.hero.frame', () => ctx.slots.register({
    name: 'conversation.hero.frame', id: `${PLUGIN_ID}/hero-stage`, order: -10,
  }, ({ hero, children }: { hero: boolean; children?: ReactNode }) => (
    <HeroAuroraFrame hero={hero} engine={engine} themes={themes}>{children}</HeroAuroraFrame>
  )))
}
