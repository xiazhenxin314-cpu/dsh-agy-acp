import { useSyncExternalStore } from 'react'
import { THEME_IDS } from '../../../shared/constants.js'
import type { AgyTranslate } from '../../messages.js'
import type { ThemeController } from './controller.js'

export function ThemeSettings({ themes, t }: { themes: ThemeController; t: AgyTranslate }) {
  const { config, available, saving, saveFailed } = useSyncExternalStore(themes.subscribe, themes.getSnapshot)
  return <div className="agy-acp-theme-settings" aria-busy={saving}>
    <strong>{t('theme.title')}</strong>
    {(!available || !config) ? <span>{t('theme.unavailable')}</span> : <>
      <label>
        <span>{t('theme.agySkin')}</span>
        <select value={config.agyTheme ?? config.agyAutoTheme ?? 'gemini-optical'} disabled={saving} onChange={e => {
          const preset = THEME_IDS.find(id => id === e.target.value)
          if (preset) void themes.chooseFor('agy-acp', preset)
        }}>
          {THEME_IDS.map(id => <option key={id} value={id}>{t(`theme.${id}`)}</option>)}
        </select>
      </label>
      <label>
        <span>{t('theme.dshSkin')}</span>
        <select value={config.dshTheme ?? config.activeTheme ?? 'dsh-native'} disabled={saving} onChange={e => {
          const preset = THEME_IDS.find(id => id === e.target.value)
          if (preset) void themes.chooseFor('dsh', preset)
        }}>
          {THEME_IDS.map(id => <option key={id} value={id}>{t(`theme.${id}`)}</option>)}
        </select>
      </label>
      <button
        type="button"
        className="agy-acp-theme-reset"
        disabled={saving}
        onClick={() => { void themes.resetDefaults() }}
      >
        {t('theme.reset')}
      </button>
      <span className="agy-acp-theme-reset-hint">{t('theme.resetNativeHint')}</span>
    </>}
    {saveFailed && <span className="agy-acp-error" role="alert">{t('theme.saveFailed')}</span>}
  </div>
}
