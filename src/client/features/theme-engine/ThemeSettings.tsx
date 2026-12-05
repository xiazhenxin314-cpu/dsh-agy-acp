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
        <span>{t('theme.preset')}</span>
        <select disabled={saving} value={config.manualOverride || !config.agyAutoLink ? config.activeTheme : 'follow'} onChange={e => {
          const preset = THEME_IDS.find(id => id === e.target.value)
          void (preset ? themes.choose(preset) : themes.follow())
        }}>
          <option value="follow">{t('theme.follow')}</option>
          {THEME_IDS.map(id => <option key={id} value={id}>{t(`theme.${id}`)}</option>)}
        </select>
      </label>
      <label>
        <span>{t('theme.autoLink')}</span>
        <input type="checkbox" checked={config.agyAutoLink && !config.manualOverride} disabled={saving}
          onChange={e => { void themes.autoLink(e.target.checked) }} />
      </label>
      <label>
        <span>{t('theme.autoPreset')}</span>
        <select value={config.agyAutoTheme} disabled={saving} onChange={e => {
          const preset = THEME_IDS.find(id => id === e.target.value)
          if (preset) void themes.setAutoTheme(preset)
        }}>
          {THEME_IDS.map(id => <option key={id} value={id}>{t(`theme.${id}`)}</option>)}
        </select>
      </label>
    </>}
    {saveFailed && <span className="agy-acp-error" role="alert">{t('theme.saveFailed')}</span>}
  </div>
}
