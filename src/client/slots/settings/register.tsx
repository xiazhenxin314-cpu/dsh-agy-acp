import type { Context } from '@deepseek-ai/cordis'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { PLUGIN_ID } from '../../../shared/constants.js'
import { ThemeSettings } from '../../features/theme-engine/ThemeSettings.js'
import type { ThemeController } from '../../features/theme-engine/controller.js'
import { LOCALE_NS } from '../../messages.js'

export function registerSettingsSlot(ctx: Context, themes: ThemeController) {
  ctx.slots.inject('settings.general.group.display.item', () => ctx.slots.register({
    name: 'settings.general.group.display.item', id: `${PLUGIN_ID}/appearance`, order: 35, locale: LOCALE_NS,
  }, ({ t }: PropsLocale<typeof LOCALE_NS>) => <ThemeSettings themes={themes} t={t} />))
}
