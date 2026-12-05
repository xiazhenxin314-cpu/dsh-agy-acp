/**
 * Thin slot adapter for `conversation.input.left`, `conversation.input.right`, and `conversation.input.overlay`.
 *
 * @module client/slots/conversation-input/register
 */
import type { Context } from '@deepseek-ai/cordis'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { AGY_PROJECTION_KEY, PLUGIN_ID } from '../../../shared/constants.js'
import { EngineIndicator } from '../../features/engine-toggle/EngineToggleBar.js'
import { projectedFamily } from '../../features/engine-toggle/session.js'
import type { EngineStore } from '../../features/engine-toggle/store.js'
import { AgyModelPicker } from '../../features/model-selector/AgyModelPicker.js'
import type { ThemeController } from '../../features/theme-engine/controller.js'
import { createOptionalBlockService } from '../../features/theme-engine/composer-dom-bridge.js'
import { renderComposerOverlay, type OverlaySlotProps } from '../../features/theme-engine/ComposerOverlay.js'
import { LOCALE_NS } from '../../messages.js'

type LeftProps = PropsRuntime<'conversation.input.left'> & PropsLocale<typeof LOCALE_NS>
type RightProps = PropsRuntime<'conversation.input.right'> & PropsLocale<typeof LOCALE_NS>

function ProjectedIndicator({ useProjection, t }: Pick<LeftProps, 'useProjection' | 't'>) {
  const runtime = useProjection(AGY_PROJECTION_KEY)
  const model = useProjection('modelSelection')
  if (runtime === undefined) return null
  return <EngineIndicator family={projectedFamily(runtime, model)} locked={runtime.locked} t={t} />
}

function RightModelPicker({ sessionId, engine, useProjection, useDocumentPortal, t }: RightProps & { engine: EngineStore }) {
  const runtime = useProjection?.(AGY_PROJECTION_KEY)
  return (
    <AgyModelPicker
      sessionId={sessionId}
      engine={engine}
      runtime={runtime}
      useDocumentPortal={useDocumentPortal}
      t={t}
    />
  )
}

export function registerInputSlot(ctx: Context, themes?: ThemeController, engine?: EngineStore): void {
  const blockService = createOptionalBlockService(ctx)

  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left',
    id: `${PLUGIN_ID}/status`,
    order: 50,
    locale: LOCALE_NS,
  }, ({ useProjection, t }: LeftProps) => (
    useProjection ? <ProjectedIndicator useProjection={useProjection} t={t} /> : null
  )))

  if (engine) {
    ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
      name: 'conversation.input.right',
      id: `${PLUGIN_ID}/agy-model-picker`,
      order: 50,
      locale: LOCALE_NS,
    }, (props: RightProps) => <RightModelPicker {...props} engine={engine} />))
  }

  ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
    name: 'conversation.input.overlay',
    id: `${PLUGIN_ID}/composer-state-marker`,
    order: 50,
  }, (props: OverlaySlotProps) => renderComposerOverlay({ props, blockService, themes })))
}
