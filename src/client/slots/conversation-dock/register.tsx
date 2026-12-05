/**
 * Thin slot adapter for `conversation.composer.dock` and `conversation.chat.turnTail`.
 *
 * @module client/slots/conversation-dock/register
 */
import type { Context } from '@deepseek-ai/cordis'
import { PLUGIN_ID } from '../../../shared/constants.js'
import type { EngineStore } from '../../features/engine-toggle/store.js'
import { createDockSlotComponents } from '../../features/telemetry/DockSlotViews.js'
import { LOCALE_NS } from '../../messages.js'

export function registerConversationDockSlot(ctx: Context, engine: EngineStore): void {
  const { AgyOrNativeActivity, AgyOrNativeUsage, AgyContextDock, AgyTurnTailTelemetry } = createDockSlotComponents(ctx)

  ctx.effect(() => {
    let disposeInjects: Array<() => void> = []
    let mounted = false

    const disposeSlots = () => {
      for (const dispose of disposeInjects.splice(0).reverse()) {
        try { dispose() } catch { /* ignore disposal failures */ }
      }
      mounted = false
    }

    const sync = () => {
      const enabled = engine.getSnapshot().telemetryPluginEnabled
      if (enabled && !mounted) {
        mounted = true
        const dDock = ctx.slots.inject('conversation.composer.dock', function* () {
          if (!engine.getSnapshot().telemetryPluginEnabled) return
          for (const entry of [
            { id: 'activity', order: 0, priority: -1, comp: AgyOrNativeActivity },
            { id: 'usage', order: 1, priority: -1, comp: AgyOrNativeUsage },
            { id: `${PLUGIN_ID}/context`, order: 2, priority: 0, comp: AgyContextDock },
          ] as const) {
            try {
              yield ctx.slots.register({ name: 'conversation.composer.dock', id: entry.id, order: entry.order, priority: entry.priority, locale: LOCALE_NS }, entry.comp)
            } catch (error) {
              ctx.logger?.warn?.(`agy-acp: telemetry dock slot ${entry.id} skipped: ${String(error)}`)
            }
          }
        })
        if (typeof dDock === 'function') disposeInjects.push(dDock)

        const dTurn = ctx.slots.inject('conversation.chat.turnTail', function* () {
          if (!engine.getSnapshot().telemetryPluginEnabled) return
          try {
            yield ctx.slots.register({ name: 'conversation.chat.turnTail', id: `${PLUGIN_ID}/turn-telemetry`, order: 10, locale: LOCALE_NS }, AgyTurnTailTelemetry)
          } catch (error) {
            ctx.logger?.warn?.(`agy-acp: telemetry turnTail slot skipped: ${String(error)}`)
          }
        })
        if (typeof dTurn === 'function') disposeInjects.push(dTurn)
      } else if (!enabled && mounted) {
        disposeSlots()
      }
    }

    const unsubscribe = engine.subscribe(sync)
    sync()
    return () => {
      unsubscribe()
      disposeSlots()
    }
  }, 'agy-acp: telemetry dock and turnTail slots')
}
