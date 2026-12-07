/**
 * Dedicated `Antigravity_Theme` settings page for DSH Settings.
 * Centralizes all theme module controls:
 * 1) Gemini_Theme visual preview cards + per-engine skin selectors + reset,
 * 2) Gemini_ASCII Twin-Star background settings + live mini preview,
 * 3) 0-GPU static visual mode toggle.
 *
 * @module client/features/theme-engine/ThemeSettingsPage
 */
import { useEffect, useSyncExternalStore } from 'react'
import {
  HERO_ASCII_CELL_SIZES,
  HERO_ASCII_COLOR_MODES,
  HERO_ASCII_LAYOUTS,
  THEME_IDS,
  type HeroAsciiCellSize,
  type HeroAsciiColorMode,
  type HeroAsciiLayout,
  type ThemePresetId,
} from '../../../shared/constants.js'
import type { AgyTranslate } from '../../messages.js'
import type { EngineStore } from '../engine-toggle/store.js'
import { HeroAsciiStarfield } from '../hero-custom/HeroAsciiStarfield.js'
import type { ThemeController } from './controller.js'
import { isMotionStatic, observeMotionMedia, readMotionMediaSnapshot } from './motion-policy.js'

const subscribeMotionMedia = (onStoreChange: () => void) => observeMotionMedia(() => onStoreChange())
const getMotionMediaStatic = () => isMotionStatic(readMotionMediaSnapshot())

interface ThemeSettingsPageProps {
  engine: EngineStore
  themes: ThemeController
  t: AgyTranslate
}

function ThemeSwitch({ checked, disabled, label, onChange }: {
  checked: boolean
  disabled?: boolean
  label: string
  onChange: (next: boolean) => void
}) {
  return (
    <label className="agy-acp-switch">
      <input
        type="checkbox"
        role="switch"
        className="agy-acp-switch-input"
        checked={Boolean(checked)}
        disabled={Boolean(disabled)}
        aria-label={label}
        onChange={e => onChange(e.currentTarget.checked)}
      />
      <span className="agy-acp-switch-track" aria-hidden="true">
        <span className="agy-acp-switch-thumb" />
      </span>
    </label>
  )
}

export function ThemeSettingsPage({ engine, themes, t }: ThemeSettingsPageProps) {
  const engineSnap = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const themeSnap = useSyncExternalStore(themes.subscribe, themes.getSnapshot)
  const status = engineSnap.status

  useEffect(() => { void engine.refreshStatus() }, [engine])

  const mediaStatic = useSyncExternalStore(subscribeMotionMedia, getMotionMediaStatic)
  const staticVisualMode = Boolean(status?.staticVisualMode)
  const effectiveStatic = staticVisualMode || mediaStatic
  const asciiEnabled = status?.heroAsciiEnabled ?? true
  const asciiLayout: HeroAsciiLayout = status?.heroAsciiLayout ?? 'twins-diagonal'
  const asciiColorMode: HeroAsciiColorMode = status?.heroAsciiColorMode ?? 'mono-tint'
  const asciiCellSize: HeroAsciiCellSize = status?.heroAsciiCellSize ?? 10
  const agyTheme: ThemePresetId = themeSnap.config?.agyTheme ?? themeSnap.config?.agyAutoTheme ?? 'gemini-optical'
  const dshTheme: ThemePresetId = themeSnap.config?.dshTheme ?? themeSnap.config?.activeTheme ?? 'dsh-native'
  const previewPreset: ThemePresetId = agyTheme === 'dsh-native' ? 'gemini-optical' : agyTheme

  return (
    <section className="agy-acp-settings" data-agy-section="agy-acp-theme">
      <header className="agy-acp-settings-header">
        <h2 className="agy-acp-settings-title">{t('settings.themePageTitle')}</h2>
        <p className="agy-acp-settings-subtitle">{t('settings.themePageSubtitle')}</p>
      </header>

      {(engineSnap.configError || themeSnap.saveFailed) && (
        <div className="agy-acp-banner-error" role="alert">
          {themeSnap.saveFailed ? t('theme.saveFailed') : t('settings.saveFailed')}
        </div>
      )}

      {/* Card 1: Gemini_Theme Preview & Per-Engine Skin Selection */}
      <section className="agy-acp-settings-card" data-agy-card="gemini-theme">
        <div className="agy-acp-settings-card-head">
          <div className="agy-acp-settings-card-title-group">
            <h3 className="agy-acp-settings-card-title">{t('settings.theme.previewTitle')}</h3>
            <span className="agy-acp-pill" data-tone={themeSnap.available ? 'info' : 'muted'}>
              {themeSnap.available ? t(`theme.${themeSnap.active}`) : t('theme.unavailable')}
            </span>
          </div>
          {themeSnap.available && themeSnap.config && (
            <button
              type="button"
              className="agy-acp-btn agy-acp-btn-sm"
              data-variant="secondary"
              disabled={themeSnap.saving}
              onClick={() => { void themes.resetDefaults() }}
            >
              {t('theme.reset')}
            </button>
          )}
        </div>

        {!themeSnap.available || !themeSnap.config ? (
          <p className="agy-acp-settings-desc">{t('theme.unavailable')}</p>
        ) : <>
          <div className="agy-acp-theme-preview-grid" role="radiogroup" aria-label={t('settings.theme.previewTitle')}>
            {THEME_IDS.map(presetId => {
              const selected = themeSnap.active === presetId
              return (
                <button
                  key={presetId}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={themeSnap.saving}
                  className="agy-acp-theme-preview-card"
                  data-theme={presetId}
                  data-selected={selected ? 'true' : undefined}
                  onClick={() => { void themes.choose(presetId) }}
                >
                  <span className="agy-acp-theme-preview-bar" data-theme={presetId} aria-hidden="true" />
                  <span className="agy-acp-theme-preview-meta">
                    <span className="agy-acp-theme-preview-name">{t(`theme.${presetId}`)}</span>
                    {selected && <span className="agy-acp-theme-preview-active">{t('settings.theme.activeTag')}</span>}
                  </span>
                </button>
              )
            })}
          </div>

          <div className="agy-acp-settings-rows">
            <div className="agy-acp-settings-row">
              <div className="agy-acp-settings-copy">
                <span className="agy-acp-settings-label">{t('theme.agySkin')}</span>
                <span className="agy-acp-settings-desc">{t('theme.agySkinDesc')}</span>
              </div>
              <div className="agy-acp-settings-control">
                <select
                  className="agy-acp-settings-select"
                  aria-label={t('theme.agySkin')}
                  disabled={themeSnap.saving}
                  value={agyTheme}
                  onChange={e => {
                    const p = THEME_IDS.find(id => id === e.target.value)
                    if (p) void themes.chooseFor('agy-acp', p)
                  }}
                >
                  {THEME_IDS.map(id => <option key={id} value={id}>{t(`theme.${id}`)}</option>)}
                </select>
              </div>
            </div>

            <div className="agy-acp-settings-row">
              <div className="agy-acp-settings-copy">
                <span className="agy-acp-settings-label">{t('theme.dshSkin')}</span>
                <span className="agy-acp-settings-desc">{t('theme.dshSkinDesc')}</span>
              </div>
              <div className="agy-acp-settings-control">
                <select
                  className="agy-acp-settings-select"
                  aria-label={t('theme.dshSkin')}
                  disabled={themeSnap.saving}
                  value={dshTheme}
                  onChange={e => {
                    const p = THEME_IDS.find(id => id === e.target.value)
                    if (p) void themes.chooseFor('dsh', p)
                  }}
                >
                  {THEME_IDS.map(id => <option key={id} value={id}>{t(`theme.${id}`)}</option>)}
                </select>
              </div>
            </div>
          </div>
        </>}
      </section>

      {/* Card 2: Gemini_ASCII Twin-Star Background */}
      <section className="agy-acp-settings-card" data-agy-card="gemini-ascii">
        <div className="agy-acp-settings-card-head">
          <div className="agy-acp-settings-card-title-group">
            <h3 className="agy-acp-settings-card-title">{t('settings.ascii.title')}</h3>
            <span className="agy-acp-pill" data-tone={asciiEnabled && !effectiveStatic ? 'success' : 'muted'}>
              {effectiveStatic ? t('settings.ascii.pausedStatic') : t(asciiEnabled ? 'settings.pluginActive' : 'settings.ascii.off')}
            </span>
          </div>
          <ThemeSwitch
            checked={asciiEnabled}
            disabled={staticVisualMode}
            label={t('settings.ascii.enable')}
            onChange={next => { void engine.updateConfig({ heroAsciiEnabled: next }) }}
          />
        </div>

        <div className="agy-acp-ascii-preview" data-disabled={!asciiEnabled || effectiveStatic ? 'true' : undefined}>
          <HeroAsciiStarfield
            active={asciiEnabled && !effectiveStatic}
            preset={previewPreset}
            scheme={themeSnap.colorScheme}
            layout={asciiLayout}
            colorMode={asciiColorMode}
            cellSize={asciiCellSize}
            className="agy-acp-hero-ascii"
            interactive
          />
          <span className="agy-acp-ascii-preview-label">
            {effectiveStatic ? t('settings.ascii.pausedStatic') : t('settings.ascii.previewCaption')}
          </span>
        </div>

        <div className="agy-acp-settings-rows">
          <div className="agy-acp-settings-row" data-disabled={!asciiEnabled || effectiveStatic ? 'true' : undefined}>
            <div className="agy-acp-settings-copy">
              <span className="agy-acp-settings-label">{t('settings.ascii.layout')}</span>
              <span className="agy-acp-settings-desc">{t('settings.ascii.layoutDesc')}</span>
            </div>
            <div className="agy-acp-settings-control agy-acp-seg-group" role="group" aria-label={t('settings.ascii.layout')}>
              {HERO_ASCII_LAYOUTS.map(layout => (
                <button
                  key={layout}
                  type="button"
                  className="agy-acp-seg-btn"
                  data-active={asciiLayout === layout ? 'true' : undefined}
                  disabled={!asciiEnabled || staticVisualMode}
                  onClick={() => { void engine.updateConfig({ heroAsciiLayout: layout }) }}
                >
                  {t(`settings.ascii.layout.${layout}`)}
                </button>
              ))}
            </div>
          </div>

          <div className="agy-acp-settings-row" data-disabled={!asciiEnabled || effectiveStatic ? 'true' : undefined}>
            <div className="agy-acp-settings-copy">
              <span className="agy-acp-settings-label">{t('settings.ascii.colorMode')}</span>
              <span className="agy-acp-settings-desc">{t('settings.ascii.colorModeDesc')}</span>
            </div>
            <div className="agy-acp-settings-control agy-acp-seg-group" role="group" aria-label={t('settings.ascii.colorMode')}>
              {HERO_ASCII_COLOR_MODES.map(mode => (
                <button
                  key={mode}
                  type="button"
                  className="agy-acp-seg-btn"
                  data-active={asciiColorMode === mode ? 'true' : undefined}
                  disabled={!asciiEnabled || staticVisualMode}
                  onClick={() => { void engine.updateConfig({ heroAsciiColorMode: mode }) }}
                >
                  {t(`settings.ascii.color.${mode}`)}
                </button>
              ))}
            </div>
          </div>

          <div className="agy-acp-settings-row" data-disabled={!asciiEnabled || effectiveStatic ? 'true' : undefined}>
            <div className="agy-acp-settings-copy">
              <span className="agy-acp-settings-label">{t('settings.ascii.density')}</span>
              <span className="agy-acp-settings-desc">{t('settings.ascii.densityDesc')}</span>
            </div>
            <div className="agy-acp-settings-control agy-acp-seg-group" role="group" aria-label={t('settings.ascii.density')}>
              {HERO_ASCII_CELL_SIZES.map(size => (
                <button
                  key={size}
                  type="button"
                  className="agy-acp-seg-btn"
                  data-active={asciiCellSize === size ? 'true' : undefined}
                  disabled={!asciiEnabled || staticVisualMode}
                  onClick={() => { void engine.updateConfig({ heroAsciiCellSize: size }) }}
                >
                  {t(`settings.ascii.density.${size}`)}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Card 3: 0-GPU Static Visual Mode */}
      <section className="agy-acp-settings-card" data-agy-card="zero-gpu">
        <div className="agy-acp-settings-rows">
          <div className="agy-acp-settings-row">
            <div className="agy-acp-settings-copy">
              <span className="agy-acp-settings-label">{t('settings.runtime.staticVisualMode')}</span>
              <span className="agy-acp-settings-desc">{t('settings.runtime.staticVisualModeDesc')}</span>
            </div>
            <div className="agy-acp-settings-control">
              <ThemeSwitch
                checked={staticVisualMode}
                label={t('settings.runtime.staticVisualMode')}
                onChange={next => { void engine.updateConfig({ staticVisualMode: next }) }}
              />
            </div>
          </div>
        </div>
      </section>
    </section>
  )
}
