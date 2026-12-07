/**
 * `conversation.hero.frame` guard (`id: 'pixel-whale'`, `priority: -10`):
 * - In `0-GPU` (`staticVisualMode`) or `AGY` (`agy-acp`) mode, shadows DSH's native
 *   pixel-whale canvas so it never leaks into AGY or burns CPU/GPU in static mode.
 * - In `AGY` GPU mode, delegates to `renderAgyHeroCenterpiece` (currently an empty
 *   passthrough slot reserved for a future AGY Hero centerpiece).
 * - In `DSH` GPU mode, disposes the shadow so DSH's native pixel-whale attaches cleanly.
 *
 * @module client/features/hero-custom/native-whale-frame-guard
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ReactNode } from 'react'
import type { EngineStore } from '../engine-toggle/store.js'
import type { ThemeController } from '../theme-engine/controller.js'

export interface AgyHeroCenterpieceProps {
  readonly hero?: boolean
  readonly children?: ReactNode
}

/** Reserved empty AGY Hero centerpiece slot (replaces DSH pixel-whale in AGY mode). */
export function renderAgyHeroCenterpiece({ children }: AgyHeroCenterpieceProps): ReactNode {
  return <>{children}</>
}

export function registerNativeWhaleFrameGuard(
  ctx: Context,
  themes: ThemeController,
  engine?: EngineStore,
): () => void {
  return ctx.slots.inject('conversation.hero.frame', () => {
    let disposeShadow: (() => void) | undefined
    let activeMode: 'none' | 'static' | 'agy' = 'none'

    const syncShadow = () => {
      const snap = themes.getSnapshot()
      const staticMode = snap.available && snap.config?.staticVisualMode === true
      const isAgy = engine?.getSnapshot().family === 'agy-acp'
      const nextMode: 'none' | 'static' | 'agy' = staticMode ? 'static' : isAgy ? 'agy' : 'none'
      if (nextMode === activeMode) return

      disposeShadow?.()
      disposeShadow = undefined
      activeMode = nextMode

      if (nextMode === 'static') {
        disposeShadow = ctx.slots.register({
          name: 'conversation.hero.frame',
          id: 'pixel-whale',
          priority: -10,
        }, ({ children }: AgyHeroCenterpieceProps) => <>{children}</>)
      } else if (nextMode === 'agy') {
        disposeShadow = ctx.slots.register({
          name: 'conversation.hero.frame',
          id: 'pixel-whale',
          priority: -10,
        }, (props: AgyHeroCenterpieceProps) => renderAgyHeroCenterpiece(props))
      }
    }

    syncShadow()
    const stopThemes = themes.subscribe(syncShadow)
    const stopEngine = engine?.subscribe(syncShadow)
    return () => {
      stopThemes()
      stopEngine?.()
      disposeShadow?.()
      disposeShadow = undefined
      activeMode = 'none'
    }
  })
}