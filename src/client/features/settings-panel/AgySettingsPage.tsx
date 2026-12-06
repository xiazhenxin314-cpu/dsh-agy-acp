import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react'
import { THEME_IDS } from '../../../shared/constants.js'
import type { AgyAuthQuotaBucket, AgyStatusResponse } from '../../../shared/contracts.js'
import type { AgyTranslate } from '../../messages.js'
import type { EngineStore } from '../engine-toggle/store.js'
import type { ThemeController } from '../theme-engine/controller.js'
import type { AuthStore } from './auth-store.js'

interface SettingsPageProps { engine: EngineStore; themes: ThemeController; auth: AuthStore; t: AgyTranslate }

function formatResetTime(raw: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw || null
  const target = Date.parse(raw)
  if (!Number.isFinite(target) || target < Date.UTC(2001, 0, 1)) return null
  const diffMin = Math.round((target - Date.now()) / 60_000)
  if (diffMin <= -5) return null
  if (diffMin <= 0) return '< 1m'
  if (diffMin < 60) return `${diffMin}m`
  const hours = Math.floor(diffMin / 60), mins = diffMin % 60
  if (hours < 24) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`
  const days = Math.floor(hours / 24), remHours = hours % 24
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`
}

function SwitchControl({ checked, disabled, label, onChange }: {
  checked: boolean; disabled?: boolean; label: string; onChange: (next: boolean) => void
}) {
  return (
    <label className="agy-acp-switch">
      <input type="checkbox" role="switch" className="agy-acp-switch-input" checked={Boolean(checked)} disabled={Boolean(disabled)}
        aria-label={label} onChange={e => onChange(e.currentTarget.checked)} />
      <span className="agy-acp-switch-track" aria-hidden="true"><span className="agy-acp-switch-thumb" /></span>
    </label>
  )
}

function SettingRow({ title, description, badge, disabled, children }: {
  title: string
  description?: string
  badge?: { label: string; tone: 'success' | 'warn' | 'info' | 'muted' }
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <div className="agy-acp-settings-row" data-disabled={disabled ? 'true' : undefined}>
      <div className="agy-acp-settings-copy">
        <div className="agy-acp-settings-label-row">
          <span className="agy-acp-settings-label">{title}</span>
          {badge && <span className="agy-acp-pill" data-tone={badge.tone}>{badge.label}</span>}
        </div>
        {description && <span className="agy-acp-settings-desc">{description}</span>}
      </div>
      <div className="agy-acp-settings-control">{children}</div>
    </div>
  )
}

function QuotaBucketRow({ bucket, t }: { bucket: AgyAuthQuotaBucket; t: AgyTranslate }) {
  const pct = Math.max(0, Math.min(100, Math.round(bucket.remainingFraction * 100)))
  const level = pct < 20 ? 'low' : pct < 50 ? 'warn' : 'ok'
  const resetLabel = bucket.resetTime ? formatResetTime(bucket.resetTime) : null
  return (
    <div className="agy-acp-quota-item">
      <div className="agy-acp-quota-meta">
        <span className="agy-acp-quota-name">{bucket.name}</span>
        <span className="agy-acp-quota-numbers">
          <span>{t('settings.account.quotaRemaining', { pct })}</span>
          {resetLabel && <span className="agy-acp-quota-reset">{t('settings.account.quotaReset', { time: resetLabel })}</span>}
        </span>
      </div>
      <div className="agy-acp-quota-bar" aria-hidden="true">
        <div className="agy-acp-quota-fill" data-level={level} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

export function AgyGeneralThemeRow({ themes, t }: { themes: ThemeController; t: AgyTranslate }) {
  const { config, active, available, saving, saveFailed } = useSyncExternalStore(themes.subscribe, themes.getSnapshot)
  return (
    <div className="agy-acp-general-row" aria-busy={saving}>
      <div className="agy-acp-general-copy">
        <span className="agy-acp-general-title">{t('theme.title')}</span>
        <span className={saveFailed ? 'agy-acp-error' : 'agy-acp-general-hint'} role={saveFailed ? 'alert' : undefined}>
          {saveFailed ? t('theme.saveFailed') : !available ? t('theme.unavailable') : t('settings.generalHint')}
        </span>
      </div>
      {available && config && (
        <select className="agy-acp-settings-select" aria-label={t('theme.preset')} disabled={saving} value={active}
          onChange={e => { const p = THEME_IDS.find(id => id === e.target.value); if (p) void themes.choose(p) }}>
          {THEME_IDS.map(id => <option key={id} value={id}>{t(`theme.${id}`)}</option>)}
        </select>
      )}
    </div>
  )
}

function AccountCard({ status, auth, t }: {
  status: AgyStatusResponse; auth: AuthStore; t: AgyTranslate
}) {
  const authSnap = useSyncExternalStore(auth.subscribe, auth.getSnapshot)
  const authStatus = authSnap.authStatus ?? status.authStatus
  const signedIn = authStatus?.signedIn ?? false
  const accountEmail = authStatus?.accountEmail ?? null
  const loginState = authStatus?.loginState ?? 'idle'
  const quotaGroups = authStatus?.quotaGroups ?? []
  const [callbackDraft, setCallbackDraft] = useState('')

  useEffect(() => {
    if (signedIn && callbackDraft) setCallbackDraft('')
  }, [signedIn, callbackDraft])

  const busy = authSnap.busyAction !== 'idle'
  const showDrawer = !signedIn && (
    loginState === 'pending'
    || loginState === 'error'
    || authSnap.actionError === 'loginFailed'
    || authSnap.actionError === 'callbackFailed'
  )
  const safeAuthUrl = authStatus?.authUrl && /^https:\/\//i.test(authStatus.authUrl) ? authStatus.authUrl : null
  const cliVersionLabel = status.agyVersion ? `agy v${status.agyVersion}` : 'agy CLI'

  return (
    <section className="agy-acp-settings-card" data-agy-card="account">
      <div className="agy-acp-settings-card-head">
        <div className="agy-acp-settings-card-title-group">
          <h3 className="agy-acp-settings-card-title">{t('settings.account.title')}</h3>
          <span className="agy-acp-pill" data-tone={signedIn ? 'success' : 'warn'}>
            <span className="agy-acp-pill-dot" aria-hidden="true" />
            {t(signedIn ? 'settings.account.signedIn' : 'settings.account.signedOut')}
          </span>
          {(authStatus?.tierName || signedIn) && (
            <span className="agy-acp-pill" data-tone={authStatus?.tierName ? 'info' : 'muted'} title={t('settings.account.tierLabel')}>
              {authStatus?.tierName ?? t('settings.account.tierUnknown')}
            </span>
          )}
        </div>
        <div className="agy-acp-settings-actions">
          <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary" disabled={busy}
            onClick={() => void auth.refresh()}>{t('settings.refresh')}</button>
          {!signedIn ? (
            <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="primary"
              disabled={busy || !status.agyInstalled} onClick={() => void auth.login()}>
              {t('settings.account.login')}
            </button>
          ) : authSnap.logoutConfirming ? <>
            <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="danger" disabled={busy}
              onClick={() => void auth.confirmLogout()}>{t('settings.account.logoutConfirm')}</button>
            <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary" disabled={busy}
              onClick={() => auth.cancelLogout()}>{t('settings.account.logoutCancel')}</button>
          </> : (
            <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary" disabled={busy}
              onClick={() => auth.requestLogout()}>{t('settings.account.logout')}</button>
          )}
        </div>
      </div>

      {signedIn && (
        <div className="agy-acp-account-identity">
          {accountEmail ? (
            <span className="agy-acp-settings-label" data-agy-account-email="">{accountEmail}</span>
          ) : (
            <span className="agy-acp-settings-desc" data-agy-account-fallback="">
              {t('settings.account.signedInViaCli', { cli: cliVersionLabel })}
            </span>
          )}
          {accountEmail && <span className="agy-acp-settings-desc">· {cliVersionLabel}</span>}
        </div>
      )}

      {!status.agyInstalled && <div className="agy-acp-banner-warn" role="status">{t('settings.account.cliMissing')}</div>}
      {authSnap.actionError === 'logoutFailed' && (
        <div className="agy-acp-banner-error" role="alert">{authSnap.errorDetail ?? t('settings.account.logoutFailed')}</div>
      )}

      {showDrawer && (
        <div className="agy-acp-auth-drawer" data-login-state={loginState}>
          <div className="agy-acp-auth-drawer-head">
            <span className="agy-acp-settings-label">
              {loginState === 'pending' ? t('settings.account.loginPending') : t('settings.account.authUrlLabel')}
            </span>
            <div className="agy-acp-settings-actions">
              {safeAuthUrl && (
                <a className="agy-acp-btn agy-acp-btn-sm" data-variant="primary" href={safeAuthUrl} target="_blank" rel="noopener noreferrer">
                  {t('settings.account.openAuthUrl')}
                </a>
              )}
              <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary" onClick={() => void auth.copyLoginCommand()}>
                {t(authSnap.copiedCli ? 'settings.account.copied' : 'settings.account.copyCli')}
              </button>
            </div>
          </div>
          {(authSnap.actionError === 'loginFailed' || authSnap.actionError === 'callbackFailed' || authStatus?.loginError) && (
            <div className="agy-acp-banner-error" role="alert">
              {authSnap.errorDetail ?? authStatus?.loginError ?? t(authSnap.actionError === 'callbackFailed' ? 'settings.account.callbackFailed' : 'settings.account.loginFailed')}
            </div>
          )}
          <form className="agy-acp-callback-form" onSubmit={e => {
            e.preventDefault()
            void auth.submitCallback(callbackDraft).then(ok => { if (ok) setCallbackDraft('') })
          }}>
            <label className="agy-acp-settings-desc" htmlFor="agy-acp-callback-url">{t('settings.account.callbackLabel')}</label>
            <div className="agy-acp-callback-row">
              <input id="agy-acp-callback-url" type="password" autoComplete="off" spellCheck={false}
                className="agy-acp-settings-input agy-acp-settings-input-callback"
                value={callbackDraft} placeholder={t('settings.account.callbackPlaceholder')} onChange={e => setCallbackDraft(e.currentTarget.value)} />
              <button type="submit" className="agy-acp-btn agy-acp-btn-sm" data-variant="primary" disabled={busy || !callbackDraft.trim()}>
                {t('settings.account.callbackSubmit')}
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="agy-acp-quota-section">
        <span className="agy-acp-quota-title">{t('settings.account.quotaTitle')}</span>
        {quotaGroups.length === 0 ? <p className="agy-acp-settings-empty">{t('settings.account.quotaEmpty')}</p> : (
          <div className="agy-acp-quota-groups">
            {quotaGroups.map(group => (
              <div key={group.name} className="agy-acp-quota-group">
                <span className="agy-acp-quota-group-name">{group.name}</span>
                <div className="agy-acp-quota-list">{group.buckets.map(b => <QuotaBucketRow key={b.id} bucket={b} t={t} />)}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}

function RuntimeCard({ engine, status, themes, t }: {
  status: AgyStatusResponse; engine: EngineStore; themes: ThemeController; t: AgyTranslate
}) {
  const themeSnap = useSyncExternalStore(themes.subscribe, themes.getSnapshot)
  const savedTitle = status.heroTitle
  const savedBadge = status.heroBadge
  // Hero copy is optional; an unconfigured status must not crash the settings page.
  const [titleDraft, setTitleDraft] = useState(savedTitle ?? '')
  const [badgeDraft, setBadgeDraft] = useState(savedBadge ?? '')
  const [titleDirty, setTitleDirty] = useState(false)
  const [badgeDirty, setBadgeDirty] = useState(false)

  // Status refreshes must never overwrite an unsaved draft: only adopt the
  // server value while the field is clean (or after an explicit revert).
  useEffect(() => {
    if (!titleDirty) setTitleDraft(savedTitle)
  }, [savedTitle, titleDirty])
  useEffect(() => {
    if (!badgeDirty) setBadgeDraft(savedBadge)
  }, [savedBadge, badgeDirty])

  const trimmedTitle = titleDraft.trim()
  const trimmedBadge = badgeDraft.trim()
  const saveTitle = async () => {
    if (trimmedTitle === savedTitle) { setTitleDirty(false); setTitleDraft(savedTitle); return }
    const ok = await engine.updateConfig({ heroTitle: trimmedTitle }).catch(() => false)
    if (ok) setTitleDirty(false)
  }
  const saveBadge = async () => {
    if (trimmedBadge === savedBadge) { setBadgeDirty(false); setBadgeDraft(savedBadge); return }
    const ok = await engine.updateConfig({ heroBadge: trimmedBadge }).catch(() => false)
    if (ok) setBadgeDirty(false)
  }
  const revertTitle = () => { setTitleDraft(savedTitle); setTitleDirty(false) }
  const revertBadge = () => { setBadgeDraft(savedBadge); setBadgeDirty(false) }

  return (
    <section className="agy-acp-settings-card" data-agy-card="runtime">
      <div className="agy-acp-settings-card-head"><h3 className="agy-acp-settings-card-title">{t('settings.runtime.title')}</h3></div>
      <div className="agy-acp-settings-rows">
        {(!themeSnap.available || !themeSnap.config) ? (
          <SettingRow title={t('theme.preset')} description={t('theme.unavailable')} disabled>
            <span className="agy-acp-pill" data-tone="muted">{t('theme.unavailable')}</span>
          </SettingRow>
        ) : <>
          <SettingRow title={t('theme.agySkin')} description={t('theme.agySkinDesc')}>
            <select className="agy-acp-settings-select" aria-label={t('theme.agySkin')} disabled={themeSnap.saving} value={themeSnap.config.agyTheme ?? themeSnap.config.agyAutoTheme ?? 'gemini-optical'}
              onChange={e => { const p = THEME_IDS.find(id => id === e.target.value); if (p) void themes.chooseFor('agy-acp', p) }}>
              {THEME_IDS.map(id => <option key={id} value={id}>{t(`theme.${id}`)}</option>)}
            </select>
          </SettingRow>
          <SettingRow title={t('theme.dshSkin')} description={t('theme.dshSkinDesc')}>
            <select className="agy-acp-settings-select" aria-label={t('theme.dshSkin')} disabled={themeSnap.saving} value={themeSnap.config.dshTheme ?? themeSnap.config.activeTheme ?? 'dsh-native'}
              onChange={e => { const p = THEME_IDS.find(id => id === e.target.value); if (p) void themes.chooseFor('dsh', p) }}>
              {THEME_IDS.map(id => <option key={id} value={id}>{t(`theme.${id}`)}</option>)}
            </select>
          </SettingRow>
          <SettingRow title={t('theme.reset')} description={t('theme.resetNativeHint')}>
            <button
              type="button"
              className="agy-acp-btn agy-acp-btn-sm"
              data-variant="secondary"
              disabled={themeSnap.saving}
              onClick={() => { void themes.resetDefaults() }}
            >
              {t('theme.reset')}
            </button>
          </SettingRow>
        </>}
        <SettingRow title={t('settings.runtime.staticVisualMode')} description={t('settings.runtime.staticVisualModeDesc')}>
          <SwitchControl checked={Boolean(status.staticVisualMode)}
            label={t('settings.runtime.staticVisualMode')} onChange={next => { void engine.updateConfig({ staticVisualMode: next } as never) }} />
        </SettingRow>
        <SettingRow title={t('settings.runtime.heroTitle')} description={t('settings.runtime.heroCustomHint')}>
          <input id="agy-acp-hero-title-input" type="text" maxLength={80} className="agy-acp-settings-input agy-acp-settings-input-hero"
            aria-label={t('settings.runtime.heroTitle')} value={titleDraft} placeholder={t('settings.runtime.heroTitlePlaceholder')}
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
        </SettingRow>
        <SettingRow title={t('settings.runtime.heroBadge')}>
          <input id="agy-acp-hero-badge-input" type="text" maxLength={32} className="agy-acp-settings-input agy-acp-settings-input-hero"
            aria-label={t('settings.runtime.heroBadge')} value={badgeDraft} placeholder={t('settings.runtime.heroBadgePlaceholder')}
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
        </SettingRow>
        <SettingRow title={t('settings.runtime.filterSidebar')} description={t('settings.runtime.filterSidebarDesc')}>
          <SwitchControl checked={Boolean(status.filterSidebarByEngine)}
            label={t('settings.runtime.filterSidebar')} onChange={next => { void engine.updateConfig({ filterSidebarByEngine: next }) }} />
        </SettingRow>
        <SettingRow title={t('settings.runtime.hideHeroPreset')} description={t('settings.runtime.hideHeroPresetDesc')}>
          <SwitchControl checked={Boolean(status.hideHeroPresetInAgy)}
            label={t('settings.runtime.hideHeroPreset')} onChange={next => { void engine.updateConfig({ hideHeroPresetInAgy: next }) }} />
        </SettingRow>
        <SettingRow title={t('settings.runtime.strictLock')} description={t('settings.runtime.strictLockDesc')}>
          <span className="agy-acp-readonly-value" data-readonly="true" data-agy-strict-lock=""
            title={t('settings.runtime.strictLockDesc')}>
            <span className="agy-acp-pill" data-tone={status.strictSingleModelLock ? 'info' : 'muted'}>
              {t(status.strictSingleModelLock ? 'settings.runtime.strictLockOn' : 'settings.runtime.strictLockOff')}
            </span>
          </span>
        </SettingRow>
        <SettingRow title={t('settings.runtime.turboPermissionTitle')} description={t('settings.runtime.turboPermissionDesc')}>
          <span className="agy-acp-pill" data-tone={status.turboAutoApprove ? 'info' : 'muted'}>
            {t(status.turboAutoApprove ? 'settings.runtime.turboPermissionActive' : 'settings.runtime.turboPermissionSynced')}
          </span>
        </SettingRow>
      </div>
    </section>
  )
}

export function AgySettingsPage({ engine, themes, auth, t }: SettingsPageProps) {
  const engineSnap = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const themeSnap = useSyncExternalStore(themes.subscribe, themes.getSnapshot)
  const authSnap = useSyncExternalStore(auth.subscribe, auth.getSnapshot)
  const status = engineSnap.status
  const loginState = (authSnap.authStatus ?? status?.authStatus)?.loginState

  useEffect(() => { void engine.refreshStatus() }, [engine])
  useEffect(() => {
    auth.setPollingActive(loginState === 'pending')
    return () => auth.setPollingActive(false)
  }, [auth, loginState])

  const submodules = status?.submodules ?? {
    memoryPluginEnabled: false,
    cordisPluginEnabled: false,
    presentPluginEnabled: false,
    imageGenPluginEnabled: false,
    telemetryPluginEnabled: false,
    swarmPluginEnabled: false,
  }
  const moduleRows = status ? [
    { key: 'memory', title: t('settings.modules.memoryTitle'), desc: t('settings.modules.memoryDesc'), enabled: submodules.memoryPluginEnabled, checked: status.soulMemoryEnabled, onChange: (next: boolean) => void engine.updateConfig({ soulMemoryEnabled: next }) },
    { key: 'cordis', title: t('settings.modules.cordisTitle'), desc: t('settings.modules.cordisDesc'), enabled: submodules.cordisPluginEnabled, checked: status.cordisDefaultEnabled, onChange: (next: boolean) => void engine.updateConfig({ cordisDefaultEnabled: next }) },
    { key: 'present', title: t('settings.modules.presentTitle'), desc: t('settings.modules.presentDesc'), enabled: submodules.presentPluginEnabled, checked: status.presentEnabled, onChange: (next: boolean) => void engine.updateConfig({ presentEnabled: next }) },
  ] as const : []
  const optionalSubmodules = status ? [
    { key: 'image-gen', title: t('settings.modules.imageGenTitle'), desc: t('settings.modules.imageGenDesc'), enabled: Boolean(submodules.imageGenPluginEnabled) },
    { key: 'telemetry', title: t('settings.modules.telemetryTitle'), desc: t('settings.modules.telemetryDesc'), enabled: Boolean(submodules.telemetryPluginEnabled) },
    { key: 'swarm', title: t('settings.modules.swarmTitle'), desc: t('settings.modules.swarmDesc'), enabled: Boolean(submodules.swarmPluginEnabled) },
  ] as const : []

  return (
    <section className="agy-acp-settings" data-agy-section="agy-acp">
      <header className="agy-acp-settings-header">
        <h2 className="agy-acp-settings-title">{t('settings.pageTitle')}</h2>
        <p className="agy-acp-settings-subtitle">{t('settings.pageSubtitle')}</p>
      </header>
      {!status ? (
        <div className="agy-acp-settings-card">
          <div className="agy-acp-settings-card-head">
            <span className="agy-acp-settings-desc">{engineSnap.statusFailed ? t('engine.statusFailed') : t('settings.loading')}</span>
            <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary" onClick={() => void engine.refreshStatus()}>
              {t('settings.refresh')}
            </button>
          </div>
        </div>
      ) : <>
        {(engineSnap.configError || themeSnap.saveFailed) && (
          <div className="agy-acp-banner-error" role="alert">{themeSnap.saveFailed ? t('theme.saveFailed') : t('settings.saveFailed')}</div>
        )}
        <AccountCard status={status} auth={auth} t={t} />
        <section className="agy-acp-settings-card" data-agy-card="modules">
          <div className="agy-acp-settings-card-head"><h3 className="agy-acp-settings-card-title">{t('settings.modules.title')}</h3></div>
          <div className="agy-acp-settings-rows">
            {moduleRows.map(row => (
              <SettingRow
                key={row.key}
                title={row.title}
                description={row.enabled ? row.desc : `${row.desc} (${t('settings.pluginDisabled')})`}
                disabled={!row.enabled}
              >
                <SwitchControl
                  checked={row.enabled ? row.checked : false}
                  disabled={!row.enabled}
                  label={row.title}
                  onChange={row.onChange}
                />
              </SettingRow>
            ))}
            {optionalSubmodules.map(mod => (
              <SettingRow
                key={mod.key}
                title={mod.title}
                description={mod.enabled ? mod.desc : `${mod.desc} (${t('settings.pluginDisabled')})`}
                disabled={!mod.enabled}
              >
                <span className="agy-acp-pill" data-tone={mod.enabled ? 'success' : 'muted'}>
                  {mod.enabled && <span className="agy-acp-pill-dot" aria-hidden="true" />}
                  {t(mod.enabled ? 'settings.pluginActive' : 'settings.pluginDisabled')}
                </span>
              </SettingRow>
            ))}
            <SettingRow
              title={t('settings.modules.forwardWorkspaceTitle')}
              description={t('settings.modules.forwardWorkspaceDesc')}
            >
              <SwitchControl
                checked={Boolean(status.forwardWorkspaceInstructions)}
                label={t('settings.modules.forwardWorkspaceTitle')}
                onChange={next => { void engine.updateConfig({ forwardWorkspaceInstructions: next }) }}
              />
            </SettingRow>
          </div>
        </section>
        <RuntimeCard status={status} engine={engine} themes={themes} t={t} />
      </>}
    </section>
  )
}
