/**
 * `@xiaoxia/dsh-agy-acp/themes` subpath plugin — "Antigravity ACP 主题引擎".
 *
 * Owns every UI/UX setting: skins, zero-GPU static mode, the Gemini_ASCII
 * starfield, and the Hero copy. Ownership is structural — an independent
 * `Config`, an independent Loader row, `GET /api/agy-acp-themes/status`, and
 * `POST /api/agy-acp-themes/config` — so the main entry holds no theme field,
 * no theme validation, and no theme write path.
 *
 * @module host/themes
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { THEMES_ENTRY_ID } from '../shared/constants.js'
import { registerThemesWebRoutes } from './routes/themes-api.js'
import { getOptionalService } from './service-lookup.js'
import { registerThemesActivation } from './theme-state.js'
import {
  ThemesConfig,
  createThemesWriter,
  type AgyThemesPluginConfig,
  type ThemesConfigEditor,
} from './themes-config.js'

export { ThemesConfig as Config }
export const name = THEMES_ENTRY_ID

export function apply(ctx: Context, config: AgyThemesPluginConfig): void {
  const writer = createThemesWriter({
    config,
    // Read lazily: the row a write lands on is the one running this activation,
    // and a Host without a configEditor can still read but never persists.
    getEntry: () => ctx.fiber?.entry,
    getEditor: () => getOptionalService<ThemesConfigEditor>(ctx, 'configEditor'),
  })

  ctx.effect(() => registerThemesActivation(writer), 'dsh-agy-acp-themes: theme engine activation')

  const scope = (ctx.inject as unknown as (
    deps: string[],
    fn: (scoped: Context) => void,
  ) => { dispose?: () => void | Promise<void> })(['webServer'], (scopedCtx) => {
    scopedCtx.effect(
      () => registerThemesWebRoutes({ ctx: scopedCtx, writer }),
      'dsh-agy-acp-themes: theme web routes',
    )
  })
  ctx.effect(() => () => { void scope?.dispose?.() }, 'dsh-agy-acp-themes: theme web routes teardown')
}