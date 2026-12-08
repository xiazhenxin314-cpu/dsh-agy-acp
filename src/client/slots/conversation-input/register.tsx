/**
 * Thin slot adapter for `conversation.input.left`, `conversation.input.right`, and
 * `conversation.input.overlay`.
 *
 * @module client/slots/conversation-input/register
 */
import type { Context } from '@deepseek-ai/cordis'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { AGY_PROJECTION_KEY, PLUGIN_ID } from '../../../shared/constants.js'
import { EngineStatusIndicator } from '../../features/engine-toggle/EngineStatusSeam.js'
import type { EngineStore } from '../../features/engine-toggle/store.js'
import { AgyModelPicker } from '../../features/model-selector/AgyModelPicker.js'
import type { ModelLabelSlotRegistry } from '../../features/model-selector/ModelLabelBridge.js'
import type { ProviderController } from '../../features/dsh-provider/controller.js'
import type { ThemeController } from '../../features/theme-engine/controller.js'
import { createOptionalBlockService } from '../../features/theme-engine/composer-dom-bridge.js'
import { renderComposerOverlay, type OverlaySlotProps } from '../../features/theme-engine/ComposerOverlay.js'
import { LOCALE_NS } from '../../messages.js'

type LeftProps = PropsRuntime<'conversation.input.left'> & PropsLocale<typeof LOCALE_NS>
type RightProps = PropsRuntime<'conversation.input.right'> & PropsLocale<typeof LOCALE_NS>

function RightModelPicker({
  sessionId, engine, provider, slots, useProjection, useDocumentPortal, t,
}: RightProps & { engine: EngineStore; provider?: ProviderController; slots?: ModelLabelSlotRegistry }) {
  const runtime = useProjection?.(AGY_PROJECTION_KEY)
  return (
    <AgyModelPicker
      sessionId={sessionId}
      engine={engine}
      provider={provider}
      slots={slots}
      runtime={runtime}
      useDocumentPortal={useDocumentPortal}
      t={t}
    />
  )
}

export function registerInputSlot(ctx: Context, themes?: ThemeController, engine?: EngineStore, provider?: ProviderController): void {
  const blockService = createOptionalBlockService(ctx)

  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left',
    id: `${PLUGIN_ID}/status`,
    order: 50,
    locale: LOCALE_NS,
  }, ({ sessionId, useProjection, t }: LeftProps) => (
    <EngineStatusIndicator sessionId={sessionId} engine={engine} useProjection={useProjection} t={t} />
  )))

  if (engine) {
    const slots = ctx.slots as unknown as ModelLabelSlotRegistry
    ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
      name: 'conversation.input.right',
      id: `${PLUGIN_ID}/agy-model-picker`,
      order: 50,
      locale: LOCALE_NS,
    }, (props: RightProps) => <RightModelPicker {...props} engine={engine} provider={provider} slots={slots} />))
  }

  ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
    name: 'conversation.input.overlay',
    id: `${PLUGIN_ID}/composer-state-marker`,
    order: 50,
  }, (props: OverlaySlotProps) => renderComposerOverlay({ props, blockService, themes })))
}
