/**
 * `Theme` sub-panel of the single Antigravity settings page.
 * Centralizes every `./themes`-owned control:
 * 1) Gemini_Theme visual preview cards + per-engine skin selectors + reset,
 * 2) Gemini_ASCII Twin-Star background settings + live mini preview,
 * 3) 0-GPU static visual mode toggle,
 * 4) Hero headline/badge copy with draft + queued-save semantics.
 *
 * @module client/features/theme-engine/ThemeSettingsPage
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  HERO_ASCII_CELL_SIZES,
  HERO_ASCII_COLOR_MODES,
  HERO_ASCII_LAYOUTS,
  MAX_HERO_BADGE_LEN,
  MAX_HERO_TITLE_LEN,
  THEME_IDS,
  type HeroAsciiCellSize,
  type HeroAsciiColorMode,
  type HeroAsciiLayout,
  type ThemePresetId,
} from '../../../shared/constants.js'
import type { AgyThemesConfigSnapshot } from '../../../shared/contracts.js'
import type { AgyTranslate } from '../../messages.js'
import { HeroAsciiStarfield } from '../hero-custom/HeroAsciiStarfield.js'
import type { ThemeController } from './controller.js'
import { isMotionStatic, observeMotionMedia, readMotionMediaSnapshot } from './motion-policy.js'

const subscribeMotionMedia = (onStoreChange: () => void) => observeMotionMedia(() => onStoreChange())
const getMotionMediaStatic = () => isMotionStatic(readMotionMediaSnapshot())

interface ThemeSettingsPanelProps {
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

export function ThemeSettingsPanel({ themes, t }: ThemeSettingsPanelProps) {
  const themeSnap = useSyncExternalStore(themes.subscribe, themes.getSnapshot)
  const config = themeSnap.config

  // Read once per mount so a plugin enable/disable takes effect without polling.
  useEffect(() => { void themes.refresh() }, [themes])

  const mediaStatic = useSyncExternalStore(subscribeMotionMedia, getMotionMediaStatic)
  const staticVisualMode = Boolean(config?.staticVisualMode)
  const effectiveStatic = staticVisualMode || mediaStatic
  const asciiEnabled = config?.heroAsciiEnabled ?? true
  const asciiLayout: HeroAsciiLayout = config?.heroAsciiLayout ?? 'twins-diagonal'
  const asciiColorMode: HeroAsciiColorMode = config?.heroAsciiColorMode ?? 'mono-tint'
  const asciiCellSize: HeroAsciiCellSize = config?.heroAsciiCellSize ?? 10
  const agyTheme: ThemePresetId = config?.agyTheme ?? config?.agyAutoTheme ?? 'gemini-optical'
  const dshTheme: ThemePresetId = config?.dshTheme ?? config?.activeTheme ?? 'dsh-native'
  const previewPreset: ThemePresetId = agyTheme === 'dsh-native' ? 'gemini-optical' : agyTheme

  return (
    <div className="agy-acp-theme-panel" data-agy-panel="theme">
      {themeSnap.saveFailed && (
        <div className="agy-acp-banner-error" role="alert">{t('theme.saveFailed')}</div>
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
            onChange={next => { void themes.updateConfig({ heroAsciiEnabled: next }) }}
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
                  onClick={() => { void themes.updateConfig({ heroAsciiLayout: layout }) }}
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
                  onClick={() => { void themes.updateConfig({ heroAsciiColorMode: mode }) }}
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
                  onClick={() => { void themes.updateConfig({ heroAsciiCellSize: size }) }}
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
                onChange={next => { void themes.updateConfig({ staticVisualMode: next }) }}
              />
            </div>
          </div>
        </div>
      </section>

      <HeroCopyCard themes={themes} config={config} t={t} />
    </div>
  )
}

/** Hero headline/badge editor; drafts never clobber an in-flight save and every edit queues. */
function HeroCopyCard({ themes, config, t }: {
  themes: ThemeController
  config?: AgyThemesConfigSnapshot
  t: AgyTranslate
}) {
  const savedTitle = config?.heroTitle ?? ''
  const savedBadge = config?.heroBadge ?? ''
  // Status refreshes must never overwrite an unsaved draft: only adopt the
  // server value while the field is clean (or after an explicit revert).
  const [titleDraft, setTitleDraft] = useState(savedTitle)
  const [badgeDraft, setBadgeDraft] = useState(savedBadge)
  const [titleDirty, setTitleDirty] = useState(false)
  const [badgeDirty, setBadgeDirty] = useState(false)
  useEffect(() => { if (!titleDirty) setTitleDraft(savedTitle) }, [savedTitle, titleDirty])
  useEffect(() => { if (!badgeDirty) setBadgeDraft(savedBadge) }, [savedBadge, badgeDirty])

  const trimmedTitle = titleDraft.trim()
  const trimmedBadge = badgeDraft.trim()
  const saveTitle = async () => {
    if (trimmedTitle === savedTitle) { setTitleDirty(false); setTitleDraft(savedTitle); return }
    const ok = await themes.updateConfig({ heroTitle: trimmedTitle }).catch(() => false)
    if (ok) setTitleDirty(false)
  }
  const saveBadge = async () => {
    if (trimmedBadge === savedBadge) { setBadgeDirty(false); setBadgeDraft(savedBadge); return }
    const ok = await themes.updateConfig({ heroBadge: trimmedBadge }).catch(() => false)
    if (ok) setBadgeDirty(false)
  }
  const revertTitle = () => { setTitleDraft(savedTitle); setTitleDirty(false) }
  const revertBadge = () => { setBadgeDraft(savedBadge); setBadgeDirty(false) }

  return (
    <section className="agy-acp-settings-card" data-agy-card="hero-copy">
      <div className="agy-acp-settings-card-head">
        <h3 className="agy-acp-settings-card-title">{t('settings.heroCopy.title')}</h3>
      </div>
      <div className="agy-acp-settings-rows">
        <div className="agy-acp-settings-row">
          <div className="agy-acp-settings-copy">
            <span className="agy-acp-settings-label">{t('settings.runtime.heroTitle')}</span>
            <span className="agy-acp-settings-desc">{t('settings.runtime.heroCustomHint')}</span>
          </div>
          <div className="agy-acp-settings-control">
            <input id="agy-acp-hero-title-input" type="text" maxLength={MAX_HERO_TITLE_LEN}
              className="agy-acp-settings-input agy-acp-settings-input-hero"
              aria-label={t('settings.runtime.heroTitle')} value={titleDraft}
              placeholder={t('settings.runtime.heroTitlePlaceholder')}
              onChange={e => { setTitleDraft(e.currentTarget.value); setTitleDirty(true) }}
              onKeyDown={e => {
                if (e.nativeEvent?.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter') void saveTitle()
                else if (e.key === 'Escape') revertTitle()
              }} />
            <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary"
              disabled={trimmedTitle === savedTitle} onClick={() => { void saveTitle() }}>
              {t('settings.runtime.heroSave')}
            </button>
            {titleDirty && (
              <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary" data-agy-revert="title"
                aria-label={t('settings.runtime.revertDraft')} title={t('settings.runtime.revertDraft')} onClick={revertTitle}>
                ↺
              </button>
            )}
          </div>
        </div>
        <div className="agy-acp-settings-row">
          <div className="agy-acp-settings-copy">
            <span className="agy-acp-settings-label">{t('settings.runtime.heroBadge')}</span>
          </div>
          <div className="agy-acp-settings-control">
            <input id="agy-acp-hero-badge-input" type="text" maxLength={MAX_HERO_BADGE_LEN}
              className="agy-acp-settings-input agy-acp-settings-input-hero"
              aria-label={t('settings.runtime.heroBadge')} value={badgeDraft}
              placeholder={t('settings.runtime.heroBadgePlaceholder')}
              onChange={e => { setBadgeDraft(e.currentTarget.value); setBadgeDirty(true) }}
              onKeyDown={e => {
                if (e.nativeEvent?.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter') void saveBadge()
                else if (e.key === 'Escape') revertBadge()
              }} />
            <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary"
              disabled={trimmedBadge === savedBadge} onClick={() => { void saveBadge() }}>
              {t('settings.runtime.heroSave')}
            </button>
            {badgeDirty && (
              <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary" data-agy-revert="badge"
                aria-label={t('settings.runtime.revertDraft')} title={t('settings.runtime.revertDraft')} onClick={revertBadge}>
                ↺
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
