import { type KeyboardEvent, type ReactNode, useEffect, useState, useSyncExternalStore } from 'react'
import type { AgyAuthQuotaBucket, AgyStatusResponse } from '../../../shared/contracts.js'
import type { AgyTranslate } from '../../messages.js'
import { GeminiAuroraIcon } from '../brand-marks/BrandIcons.js'
import type { EngineStore } from '../engine-toggle/store.js'
import type { ThemeController } from '../theme-engine/controller.js'
import { ThemeGlyph } from '../theme-engine/ThemeGlyph.js'
import { ThemeSettingsPanel } from '../theme-engine/ThemeSettingsPage.js'
import type { ProviderController } from '../dsh-provider/controller.js'
import { ModelsGlyph, ProviderSettingsPanel } from '../dsh-provider/ProviderSettingsPanel.js'
import type { AuthStore } from './auth-store.js'

interface SettingsPageProps { engine: EngineStore; auth: AuthStore; themes: ThemeController; provider?: ProviderController; t: AgyTranslate }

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

function RuntimeCard({ engine, status, t }: {
  status: AgyStatusResponse; engine: EngineStore; t: AgyTranslate
}) {

  return (
    <section className="agy-acp-settings-card" data-agy-card="runtime">
      <div className="agy-acp-settings-card-head"><h3 className="agy-acp-settings-card-title">{t('settings.runtime.title')}</h3></div>
      <div className="agy-acp-settings-rows">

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

const EMPTY_SUB = () => () => {}
const EMPTY_PROVIDER_SNAP = { enabled: false, loading: false, saving: false, saveFailed: false, availableDshModels: [], enabledModels: [], advertisedBridgedModels: [] } as const
export function AgySettingsPage({ engine, auth, themes, provider, t }: SettingsPageProps) {
  const engineSnap = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const authSnap = useSyncExternalStore(auth.subscribe, auth.getSnapshot)
  const themeSnap = useSyncExternalStore(themes.subscribe, themes.getSnapshot)
  const providerSnap = useSyncExternalStore(provider ? provider.subscribe : EMPTY_SUB, provider ? provider.getSnapshot : () => EMPTY_PROVIDER_SNAP)
  const [tab, setTab] = useState<'main' | 'models' | 'theme'>('main')
  const status = engineSnap.status
  const loginState = (authSnap.authStatus ?? status?.authStatus)?.loginState
  const modelsTabVisible = Boolean(provider && providerSnap.enabled)
  const themeTabVisible = themeSnap.enabled
  const visibleTabs: Array<'main' | 'models' | 'theme'> = ['main', ...(modelsTabVisible ? ['models' as const] : []), ...(themeTabVisible ? ['theme' as const] : [])]
  const activeTab = visibleTabs.includes(tab) ? tab : 'main'
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const idx = visibleTabs.indexOf(activeTab)
    let nextTab: 'main' | 'models' | 'theme'
    if (event.key === 'ArrowRight') nextTab = visibleTabs[(idx + 1) % visibleTabs.length]!
    else if (event.key === 'ArrowLeft') nextTab = visibleTabs[(idx - 1 + visibleTabs.length) % visibleTabs.length]!
    else if (event.key === 'Home') nextTab = visibleTabs[0]!
    else if (event.key === 'End') nextTab = visibleTabs[visibleTabs.length - 1]!
    else return
    event.preventDefault()
    setTab(nextTab)
    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`#agy-acp-tab-${nextTab}`)?.focus()
  }

  useEffect(() => { void engine.refreshStatus() }, [engine])
  // Re-read the theme entry once on open: a plugin enable/disable then shows up without polling.
  useEffect(() => { void themes.refresh() }, [themes])
  useEffect(() => { if (provider) void provider.refresh() }, [provider])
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
        <div className="agy-acp-settings-tabs" role="tablist" aria-label={t('settings.subTabsLabel')}>
          <button type="button" role="tab" id="agy-acp-tab-main" className="agy-acp-settings-tab"
            aria-selected={activeTab === 'main'} aria-controls="agy-acp-main-panel"
            tabIndex={activeTab === 'main' ? 0 : -1} data-active={activeTab === 'main' ? 'true' : undefined}
            onClick={() => setTab('main')} onKeyDown={onTabKeyDown}>
            <GeminiAuroraIcon size={15} />
            <span>{t('settings.subTab.main')}</span>
          </button>
          {modelsTabVisible && (
            <button type="button" role="tab" id="agy-acp-tab-models" className="agy-acp-settings-tab"
              aria-selected={activeTab === 'models'} aria-controls="agy-acp-models-panel"
              tabIndex={activeTab === 'models' ? 0 : -1} data-active={activeTab === 'models' ? 'true' : undefined}
              onClick={() => setTab('models')} onKeyDown={onTabKeyDown}>
              <ModelsGlyph size={15} />
              <span>{t('settings.subTab.models')}</span>
            </button>
          )}
          {themeTabVisible && (
            <button type="button" role="tab" id="agy-acp-tab-theme" className="agy-acp-settings-tab"
              aria-selected={activeTab === 'theme'} aria-controls="agy-acp-theme-panel"
              tabIndex={activeTab === 'theme' ? 0 : -1} data-active={activeTab === 'theme' ? 'true' : undefined}
              onClick={() => setTab('theme')} onKeyDown={onTabKeyDown}>
              <ThemeGlyph size={15} />
              <span>{t('settings.subTab.theme')}</span>
            </button>
          )}
        </div>
        {activeTab === 'main' ? (
          <div className="agy-acp-settings-tabpanel" role="tabpanel" id="agy-acp-main-panel" aria-labelledby="agy-acp-tab-main">
            {engineSnap.configError && (
              <div className="agy-acp-banner-error" role="alert">{t('settings.saveFailed')}</div>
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
            <RuntimeCard status={status} engine={engine} t={t} />
          </div>
        ) : activeTab === 'models' && provider ? (
          <div className="agy-acp-settings-tabpanel" role="tabpanel" id="agy-acp-models-panel" aria-labelledby="agy-acp-tab-models">
            <ProviderSettingsPanel provider={provider} t={t} />
          </div>
        ) : (
          <div className="agy-acp-settings-tabpanel" role="tabpanel" id="agy-acp-theme-panel" aria-labelledby="agy-acp-tab-theme">
            <ThemeSettingsPanel themes={themes} t={t} />
          </div>
        )}
      </>}
    </section>
  )
}
