import type { Context } from '@deepseek-ai/cordis'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { AGY_PROJECTION_KEY, PLUGIN_ID } from '../../../shared/constants.js'
import { EngineIndicator } from '../../features/engine-toggle/EngineToggleBar.js'
import { projectedFamily } from '../../features/engine-toggle/session.js'
import { LOCALE_NS } from '../../messages.js'

type Props = PropsRuntime<'conversation.input.left'> & PropsLocale<typeof LOCALE_NS>

function ProjectedIndicator({ useProjection, t }: Pick<Props, 'useProjection' | 't'>) {
  const runtime = useProjection(AGY_PROJECTION_KEY)
  const model = useProjection('modelSelection')
  if (runtime === undefined) return null
  return <EngineIndicator family={projectedFamily(runtime, model)} locked={runtime.locked} t={t} />
}

export function registerInputSlot(ctx: Context) {
  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left', id: `${PLUGIN_ID}/status`, order: 50, locale: LOCALE_NS,
  }, ({ useProjection, t }: Props) => useProjection ? <ProjectedIndicator useProjection={useProjection} t={t} /> : null))
}
