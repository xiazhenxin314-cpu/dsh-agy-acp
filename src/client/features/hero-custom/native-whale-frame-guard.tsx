/**
 * `conversation.hero.frame` guard that replaces the official `pixel-whale` home canvas
 * only while the theme engine's 0-GPU static mode is on.
 *
 * The upstream HOC is registered at the default priority. A lower-priority occupant of
 * the same hoc id shadows it, so its `ref` disposes on unmount and the canvas re-attaches
 * natively once the switch turns off or the `./themes` entry disables.
 *
 * @module client/features/hero-custom/native-whale-frame-guard
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ReactNode } from 'react'
import type { ThemeController } from '../theme-engine/controller.js'

export function registerNativeWhaleFrameGuard(ctx: Context, themes: ThemeController): () => void {
  return ctx.slots.inject('conversation.hero.frame', () => {
    let disposeShadow: (() => void) | undefined
    const syncShadow = () => {
      const snap = themes.getSnapshot()
      const suspend = snap.available && snap.config?.staticVisualMode === true
      if (suspend && !disposeShadow) {
        disposeShadow = ctx.slots.register({
          name: 'conversation.hero.frame',
          id: 'pixel-whale',
          priority: -10,
        }, ({ children }: { hero?: boolean; children?: ReactNode }) => <>{children}</>)
      } else if (!suspend && disposeShadow) {
        disposeShadow()
        disposeShadow = undefined
      }
    }
    syncShadow()
    const stop = themes.subscribe(syncShadow)
    return () => {
      stop()
      disposeShadow?.()
      disposeShadow = undefined
    }
  })
}