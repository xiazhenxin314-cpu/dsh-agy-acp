import type { Context } from '@deepseek-ai/cordis'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { PLUGIN_ID } from '../../../shared/constants.js'
import { GeminiAuroraIcon } from '../../features/brand-marks/BrandIcons.js'
import type { EngineStore } from '../../features/engine-toggle/store.js'
import { AgyGeneralThemeRow, AgySettingsPage } from '../../features/settings-panel/AgySettingsPage.js'
import type { AuthStore } from '../../features/settings-panel/auth-store.js'
import type { ThemeController } from '../../features/theme-engine/controller.js'
import { LOCALE_NS } from '../../messages.js'

function AgySettingsIcon({ size }: PropsRuntime<'settings.section.icon'>) {
  return <GeminiAuroraIcon size={size || 16} />
}

export function registerSettingsSlot(
  ctx: Context,
  engine: EngineStore,
  themes: ThemeController,
  auth: AuthStore,
) {
  const translate = typeof ctx.locale.bind === 'function'
    ? ctx.locale.bind(LOCALE_NS)
    : ((key: string) => key)

  ctx.slots.inject('settings.general.group.display.item', () => ctx.slots.register({
    name: 'settings.general.group.display.item',
    id: `${PLUGIN_ID}/appearance`,
    order: 35,
    locale: LOCALE_NS,
  }, ({ t }: PropsLocale<typeof LOCALE_NS>) => <AgyGeneralThemeRow themes={themes} t={t} />))

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'agy-acp',
    order: 70,
    label: () => translate('settings.tabLabel'),
    locale: LOCALE_NS,
  }, ({ t }: PropsRuntime<'settings.section'> & PropsLocale<typeof LOCALE_NS>) => (
    <AgySettingsPage engine={engine} themes={themes} auth={auth} t={t} />
  )))

  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon',
    id: 'agy-acp',
  }, AgySettingsIcon))
}
