import { type KeyboardEvent, type ReactNode, useEffect, useState, useSyncExternalStore } from 'react'
import type { AgyAuthQuotaBucket, AgyStatusResponse } from '../../../shared/contracts.js'
import type { AgyTranslate } from '../../messages.js'
import { GeminiAuroraIcon } from '../brand-marks/BrandIcons.js'
import type { EngineStore } from '../engine-toggle/store.js'
import type { ThemeController } from '../theme-engine/controller.js'
import { ThemeGlyph } from '../theme-engine/ThemeGlyph.js'
import { ThemeSettingsPanel } from '../theme-engine/ThemeSettingsPage.js'
import type { ProviderController } from '../dsh-provider/controller.js'
import type { SubagentsController, SubagentsState } from '../dsh-subagents/controller.js'
import { BridgeGlyph, BridgeSettingsPanel } from '../bridge-settings/BridgeSettingsPanel.js'
import { ModelsGlyph, ProviderSettingsPanel } from '../dsh-provider/ProviderSettingsPanel.js'
import type { AuthStore } from './auth-store.js'
import { quotaLevelForPct } from './extra-messages.js'

type SettingsTabId = 'main' | 'tools-context' | 'models' | 'theme'

interface SettingsPageProps { engine: EngineStore; auth: AuthStore; themes: ThemeController; provider?: ProviderController; subagents?: SubagentsController; t: AgyTranslate }

const SKELETON_DELAY_MS = 160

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

function SettingRow({ title, description, badge, disabled, stacked, children }: {
  title: string
  description?: string
  badge?: { label: string; tone: 'success' | 'warn' | 'info' | 'muted' }
  disabled?: boolean
  stacked?: boolean
  children: ReactNode
}) {
  return (
    <div className="agy-acp-settings-row" data-layout={stacked ? 'stacked' : undefined} data-disabled={disabled ? 'true' : undefined}>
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
  const rawFraction = Number.isFinite(bucket.remainingFraction) ? bucket.remainingFraction : 0
  const rawPct = Math.max(0, Math.min(100, rawFraction * 100))
  const pct = Math.round(rawPct)
  const level = quotaLevelForPct(rawPct)
  const resetLabel = bucket.resetTime ? formatResetTime(bucket.resetTime) : null
  return (
    <div className="agy-acp-quota-item">
      <div className="agy-acp-quota-meta">
        <span className="agy-acp-quota-name">{bucket.name}</span>
        <span className="agy-acp-quota-numbers">
          <span className="agy-acp-quota-remaining" data-level={level}>{t('settings.account.quotaRemaining', { pct })}</span>
          {resetLabel && <span className="agy-acp-quota-reset">{t('settings.account.quotaReset', { time: resetLabel })}</span>}
        </span>
      </div>
      <div className="agy-acp-quota-bar" aria-hidden="true">
        <div className="agy-acp-quota-fill" style={{ width: `${pct}%` }} />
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

function encodeSubagentModelValue(ref: { readonly provider: string; readonly model: string } | null): string {
  return ref ? `${ref.provider}\0${ref.model}` : ''
}

function carrySubagentEffort(
  efforts: readonly { readonly id: string }[],
  effort: string | undefined,
): string | undefined {
  return effort && efforts.some((e) => e.id === effort) ? effort : undefined
}

function RuntimeCard({ engine, status, subagents, subagentsSnap, t }: {
  status: AgyStatusResponse
  engine: EngineStore
  subagents?: SubagentsController
  subagentsSnap: SubagentsState
  t: AgyTranslate
}) {
  const showSubagentDefault = Boolean(subagents && subagentsSnap.enabled)
  const selectedVal = encodeSubagentModelValue(subagentsSnap.defaultModel)
  const options = subagentsSnap.selectableModels
  const hasSavedOutsideList = Boolean(
    subagentsSnap.defaultModel
    && !options.some((m) => m.provider === subagentsSnap.defaultModel!.provider && m.model === subagentsSnap.defaultModel!.model),
  )
  const savedModel = subagentsSnap.defaultModel
  const selectedModel = savedModel ? options.find((m) => m.provider === savedModel.provider && m.model === savedModel.model) : undefined
  const efforts = selectedModel?.efforts ?? []
  const savedEffort = savedModel?.reasoningEffort ?? ''
  const showEffort = Boolean(savedModel) && efforts.length > 0
  const hasStaleEffort = Boolean(savedEffort) && !efforts.some((e) => e.id === savedEffort)

  return (
    <section className="agy-acp-settings-card" data-agy-card="runtime">
      <div className="agy-acp-settings-card-head"><h3 className="agy-acp-settings-card-title">{t('settings.runtime.title')}</h3></div>
      <div className="agy-acp-settings-rows">
        <SettingRow stacked title={t('settings.runtime.filterSidebar')} description={t('settings.runtime.filterSidebarDesc')}>
          <SwitchControl checked={Boolean(status.filterSidebarByEngine)}
            label={t('settings.runtime.filterSidebar')} onChange={next => { void engine.updateConfig({ filterSidebarByEngine: next }) }} />
        </SettingRow>
        {showSubagentDefault && (
          <SettingRow stacked title={t('settings.runtime.defaultSubagentModel')} description={t('settings.runtime.defaultSubagentModelDesc')}>
            <select
              className="agy-acp-settings-input"
              aria-label={t('settings.runtime.defaultSubagentModel')}
              data-agy-subagent-default-model=""
              value={selectedVal}
              disabled={subagentsSnap.saving}
              onChange={(e) => {
                const raw = e.currentTarget.value
                if (!raw) {
                  void subagents?.setDefaultModel(null)
                  return
                }
                const sep = raw.indexOf('\0')
                if (sep > 0) {
                  const provider = raw.slice(0, sep)
                  const model = raw.slice(sep + 1)
                  const nextEfforts = options.find((m) => m.provider === provider && m.model === model)?.efforts ?? []
                  const nextEffort = carrySubagentEffort(nextEfforts, savedModel?.reasoningEffort)
                  void subagents?.setDefaultModel({ provider, model, ...(nextEffort ? { reasoningEffort: nextEffort } : {}) })
                }
              }}
            >
              <option value="">{t('settings.runtime.defaultSubagentModelAuto')}</option>
              {hasSavedOutsideList && subagentsSnap.defaultModel && (
                <option value={selectedVal}>{`${subagentsSnap.defaultModel.provider} / ${subagentsSnap.defaultModel.model}`}</option>
              )}
              {options.length === 0 ? (
                <option value="" disabled>{t('settings.runtime.defaultSubagentModelEmpty')}</option>
              ) : (
                options.map((m) => (
                  <option key={`${m.provider}\0${m.model}`} value={`${m.provider}\0${m.model}`}>
                    {`${m.providerName || m.provider} · ${m.name || m.model}`}
                  </option>
                ))
              )}
            </select>
            {showEffort && (
              <select
                className="agy-acp-settings-input"
                aria-label={t('settings.runtime.defaultSubagentEffort')}
                title={t('settings.runtime.defaultSubagentEffort')}
                data-agy-subagent-default-effort=""
                value={savedEffort}
                disabled={subagentsSnap.saving}
                onChange={(e) => {
                  if (!savedModel) return
                  const nextEffort = e.currentTarget.value
                  void subagents?.setDefaultModel({ provider: savedModel.provider, model: savedModel.model, ...(nextEffort ? { reasoningEffort: nextEffort } : {}) })
                }}
              >
                <option value="">{t('settings.runtime.defaultSubagentEffortAuto')}</option>
                {hasStaleEffort && (<option value={savedEffort}>{t('settings.runtime.defaultSubagentEffortStale', { effort: savedEffort })}</option>)}
                {efforts.map((ef) => (<option key={ef.id} value={ef.id}>{ef.name || ef.id}</option>))}
              </select>
            )}
          </SettingRow>
        )}
      </div>
    </section>
  )
}

const EMPTY_SUB = () => () => {}
const EMPTY_PROVIDER_SNAP = { enabled: false, loading: false, saving: false, saveFailed: false, availableDshModels: [], enabledModels: [], advertisedBridgedModels: [] } as const
const EMPTY_SUBAGENTS_SNAP: SubagentsState = { enabled: false, loading: false, saving: false, saveFailed: false, defaultModel: null, selectableModels: [], allowlistSource: 'all-dsh-llm' }

export function AgySettingsPage({ engine, auth, themes, provider, subagents, t }: SettingsPageProps) {
  const engineSnap = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const authSnap = useSyncExternalStore(auth.subscribe, auth.getSnapshot)
  const themeSnap = useSyncExternalStore(themes.subscribe, themes.getSnapshot)
  const providerSnap = useSyncExternalStore(provider ? provider.subscribe : EMPTY_SUB, provider ? provider.getSnapshot : () => EMPTY_PROVIDER_SNAP)
  const subagentsSnap = useSyncExternalStore(subagents ? subagents.subscribe : EMPTY_SUB, subagents ? subagents.getSnapshot : () => EMPTY_SUBAGENTS_SNAP)
  const [tab, setTab] = useState<SettingsTabId>('main')
  const [showSkeleton, setShowSkeleton] = useState(false)
  const status = engineSnap.status
  const loginState = (authSnap.authStatus ?? status?.authStatus)?.loginState
  const bridgeTabVisible = Boolean(status?.submodules?.bridgePluginEnabled)
  const modelsTabVisible = Boolean(provider && providerSnap.enabled)
  const themeTabVisible = themeSnap.enabled
  const visibleTabs: SettingsTabId[] = [
    'main',
    ...(bridgeTabVisible ? ['tools-context' as const] : []),
    ...(modelsTabVisible ? ['models' as const] : []),
    ...(themeTabVisible ? ['theme' as const] : []),
  ]
  const activeTab = visibleTabs.includes(tab) ? tab : 'main'

  useEffect(() => {
    if (status || engineSnap.statusFailed) {
      setShowSkeleton(false)
      return
    }
    const timer = setTimeout(() => setShowSkeleton(true), SKELETON_DELAY_MS)
    return () => clearTimeout(timer)
  }, [engineSnap.statusFailed, status])

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const idx = visibleTabs.indexOf(activeTab)
    let nextTab: SettingsTabId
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
  useEffect(() => { void themes.refresh() }, [themes])
  useEffect(() => { if (provider) void provider.refresh() }, [provider])
  useEffect(() => { if (subagents) void subagents.refresh() }, [subagents])
  useEffect(() => {
    auth.setPollingActive(loginState === 'pending')
    return () => auth.setPollingActive(false)
  }, [auth, loginState])

  return (
    <section className="agy-acp-settings" data-agy-section="agy-acp">
      <header className="agy-acp-settings-header">
        <div className="agy-acp-settings-header-copy">
          <h2 className="agy-acp-settings-title">{t('settings.pageTitle')}</h2>
          <p className="agy-acp-settings-subtitle">{t('settings.pageSubtitle')}</p>
        </div>
      </header>
      {!status ? (
        engineSnap.statusFailed ? (
          <div className="agy-acp-settings-card">
            <div className="agy-acp-settings-card-head">
              <span className="agy-acp-settings-desc">{t('engine.statusFailed')}</span>
              <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary" onClick={() => void engine.refreshStatus()}>
                {t('settings.refresh')}
              </button>
            </div>
          </div>
        ) : (
          <div className="agy-acp-settings-card agy-acp-skeleton-card" aria-busy="true" aria-label={t('settings.loading')}>
            {showSkeleton && (
              <>
                <div className="agy-acp-skeleton-line" style={{ width: '36%', height: 15 }} />
                <div className="agy-acp-skeleton-line" style={{ width: '85%' }} />
                <div className="agy-acp-skeleton-line" style={{ width: '68%' }} />
              </>
            )}
          </div>
        )
      ) : <>
        <div className="agy-acp-settings-tabs" role="tablist" aria-label={t('settings.subTabsLabel')}>
          <button type="button" role="tab" id="agy-acp-tab-main" className="agy-acp-settings-tab"
            aria-selected={activeTab === 'main'} aria-controls="agy-acp-main-panel"
            tabIndex={activeTab === 'main' ? 0 : -1} data-active={activeTab === 'main' ? 'true' : undefined}
            onClick={() => setTab('main')} onKeyDown={onTabKeyDown}>
            <GeminiAuroraIcon size={15} />
            <span>{t('settings.subTab.main')}</span>
          </button>
          {bridgeTabVisible && (
            <button type="button" role="tab" id="agy-acp-tab-tools-context" className="agy-acp-settings-tab"
              aria-selected={activeTab === 'tools-context'} aria-controls="agy-acp-tools-context-panel"
              tabIndex={activeTab === 'tools-context' ? 0 : -1} data-active={activeTab === 'tools-context' ? 'true' : undefined}
              onClick={() => setTab('tools-context')} onKeyDown={onTabKeyDown}>
              <BridgeGlyph size={15} />
              <span>{t('settings.subTab.toolsContext')}</span>
            </button>
          )}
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
            <RuntimeCard status={status} engine={engine} subagents={subagents} subagentsSnap={subagentsSnap} t={t} />
          </div>
        ) : activeTab === 'tools-context' ? (
          <div className="agy-acp-settings-tabpanel" role="tabpanel" id="agy-acp-tools-context-panel" aria-labelledby="agy-acp-tab-tools-context">
            <BridgeSettingsPanel t={t} onBridgeUpdated={() => { void engine.refreshStatus() }} />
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
