/**
 * Thin slot adapter for `conversation.composer.dock`.
 *
 * Activity (`activity`) and token usage (`usage`) pills are owned directly by
 * native DSH (`sessionStats` and `tokenUsage` projections fed by our V4 events);
 * this plugin registers only the exact ACP `usage_update` context occupancy ring.
 *
 * @module client/slots/conversation-dock/register
 */
import type { Context } from '@deepseek-ai/cordis'
import { PLUGIN_ID } from '../../../shared/constants.js'
import type { EngineStore } from '../../features/engine-toggle/store.js'
import { AgyContextDock } from '../../features/telemetry/DockSlotViews.js'
import { LOCALE_NS } from '../../messages.js'

export function registerConversationDockSlot(ctx: Context, engine: EngineStore): void {
  ctx.effect(() => {
    let disposeDock: (() => void) | undefined
    let mounted = false

    const disposeSlot = () => {
      try { disposeDock?.() } catch { /* ignore disposal failures */ }
      disposeDock = undefined
      mounted = false
    }

    const sync = () => {
      const enabled = engine.getSnapshot().telemetryPluginEnabled
      if (enabled && !mounted) {
        mounted = true
        const dDock = ctx.slots.inject('conversation.composer.dock', function* () {
          if (!engine.getSnapshot().telemetryPluginEnabled) return
          try {
            yield ctx.slots.register(
              { name: 'conversation.composer.dock', id: `${PLUGIN_ID}/context`, order: 2, priority: 0, locale: LOCALE_NS },
              AgyContextDock,
            )
          } catch (error) {
            ctx.get?.('logger')?.warn?.(`agy-acp: telemetry context dock skipped: ${String(error)}`)
          }
        })
        if (typeof dDock === 'function') disposeDock = dDock
      } else if (!enabled && mounted) {
        disposeSlot()
      }
    }

    const unsubscribe = engine.subscribe(sync)
    sync()
    return () => {
      unsubscribe()
      disposeSlot()
    }
  }, 'agy-acp: telemetry context dock slot')
}
