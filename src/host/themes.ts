import type { Context } from '@deepseek-ai/cordis'
import { registerThemesActivation } from './theme-state.js'

export const name = 'agy-acp-themes'

export function apply(ctx: Context): void {
  ctx.effect(() => registerThemesActivation(), 'dsh-agy-acp: themes subpath activation')
}
