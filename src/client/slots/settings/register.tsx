import type { Context } from '@deepseek-ai/cordis'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { PLUGIN_ID } from '../../../shared/constants.js'
import { GeminiAuroraIcon } from '../../features/brand-marks/BrandIcons.js'
import type { EngineStore } from '../../features/engine-toggle/store.js'
import { AgyGeneralThemeRow, AgySettingsPage } from '../../features/settings-panel/AgySettingsPage.js'
import type { AuthStore } from '../../features/settings-panel/auth-store.js'
import type { ThemeController } from '../../features/theme-engine/controller.js'
import { ThemeSettingsPage } from '../../features/theme-engine/ThemeSettingsPage.js'
import { LOCALE_NS } from '../../messages.js'

function AgySettingsIcon({ size }: PropsRuntime<'settings.section.icon'>) {
  return <GeminiAuroraIcon size={size || 16} />
}

function AgyThemeSettingsIcon({ size }: PropsRuntime<'settings.section.icon'>) {
  const s = size || 16
  return (
    <svg width={s} height={s} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.35" />
      <circle cx="6.1" cy="6.2" r="1.05" fill="currentColor" />
      <circle cx="9.9" cy="6.2" r="1.05" fill="currentColor" />
      <circle cx="6.2" cy="9.9" r="1.05" fill="currentColor" />
      <path d="M9.4 10.6c.45.35 1.15.3 1.55-.15" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  )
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

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'agy-acp-theme',
    order: 71,
    label: () => translate('settings.themeTabLabel'),
    locale: LOCALE_NS,
  }, ({ t }: PropsRuntime<'settings.section'> & PropsLocale<typeof LOCALE_NS>) => (
    <ThemeSettingsPage engine={engine} themes={themes} t={t} />
  )))

  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon',
    id: 'agy-acp-theme',
  }, AgyThemeSettingsIcon))
}
