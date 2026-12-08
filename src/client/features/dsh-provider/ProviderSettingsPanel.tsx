/**
 * Settings sub-tab panel ("模型" / "Models") owned by `./provider`.
 * Lists only existing DSH `ctx.llm` models so the user can allowlist which
 * DSH models are exposed inside Antigravity ACP's model selector.
 *
 * @module client/features/dsh-provider/ProviderSettingsPanel
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { AgyDshCatalogModel } from '../../../shared/contracts.js'
import type { AgyTranslate } from '../../messages.js'
import type { ProviderController } from './controller.js'

export function ModelsGlyph({ size = 15 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="1.75" y="4.25" width="4.75" height="7.5" rx="1.4" />
      <rect x="9.5" y="4.25" width="4.75" height="7.5" rx="1.4" />
      <path d="M6.5 8h3" />
    </svg>
  )
}

interface ProviderGroup {
  readonly provider: string
  readonly providerName: string
  readonly models: readonly AgyDshCatalogModel[]
}

export function ProviderSettingsPanel({
  provider,
  t,
}: {
  readonly provider: ProviderController
  readonly t: AgyTranslate
}) {
  const snap = useSyncExternalStore(provider.subscribe, provider.getSnapshot)

  useEffect(() => {
    void provider.refresh()
  }, [provider])

  const enabledKeys = useMemo(
    () => new Set(snap.enabledModels.map((m) => `${m.provider}\0${m.model}`)),
    [snap.enabledModels],
  )

  const groups = useMemo<readonly ProviderGroup[]>(() => {
    const map = new Map<string, { providerName: string; models: AgyDshCatalogModel[] }>()
    for (const item of snap.availableDshModels) {
      let bucket = map.get(item.provider)
      if (!bucket) {
        bucket = { providerName: item.providerName, models: [] }
        map.set(item.provider, bucket)
      }
      bucket.models.push(item)
    }
    return [...map.entries()].map(([id, g]) => ({
      provider: id,
      providerName: g.providerName,
      models: g.models,
    }))
  }, [snap.availableDshModels])

  const availableKeys = useMemo(
    () => new Set(snap.availableDshModels.map((m) => `${m.provider}\0${m.model}`)),
    [snap.availableDshModels],
  )
  const staleModels = useMemo(
    () => snap.enabledModels.filter((ref) => !availableKeys.has(`${ref.provider}\0${ref.model}`)),
    [snap.enabledModels, availableKeys],
  )

  return (
    <section className="agy-acp-settings-card" data-agy-card="provider-models">
      <div className="agy-acp-settings-card-head">
        <div className="agy-acp-settings-card-title-group">
          <h3 className="agy-acp-settings-card-title">{t('settings.models.title')}</h3>
          <span className="agy-acp-pill" data-tone={snap.advertisedBridgedModels.length > 0 ? 'info' : 'muted'}>
            {t('settings.models.enabledCount', { count: snap.advertisedBridgedModels.length })}
          </span>
        </div>
        <div className="agy-acp-settings-actions">
          <button
            type="button"
            className="agy-acp-btn agy-acp-btn-sm"
            data-variant="secondary"
            disabled={snap.loading || snap.saving}
            onClick={() => void provider.refresh()}
          >
            {t('settings.refresh')}
          </button>
        </div>
      </div>

      <p className="agy-acp-settings-desc">{t('settings.models.desc')}</p>

      {snap.saveFailed && (
        <div className="agy-acp-banner-error" role="alert">{t('settings.saveFailed')}</div>
      )}

      {groups.length === 0 ? (
        <p className="agy-acp-settings-empty">{t('settings.models.empty')}</p>
      ) : (
        <div className="agy-acp-quota-groups">
          {groups.map((group) => (
            <div key={group.provider} className="agy-acp-quota-group" data-dsh-provider={group.provider}>
              <span className="agy-acp-quota-group-name">{group.providerName}</span>
              <div className="agy-acp-settings-rows">
                {group.models.map((item) => {
                  const key = `${item.provider}\0${item.model}`
                  const checked = enabledKeys.has(key)
                  return (
                    <div key={key} className="agy-acp-settings-row" data-dsh-model-row={`${item.provider}/${item.model}`}>
                      <div className="agy-acp-settings-copy">
                        <div className="agy-acp-settings-label-row">
                          <span className="agy-acp-settings-label">{item.name}</span>
                          {item.supportsImages && (
                            <span className="agy-acp-pill" data-tone="info">{t('settings.models.badgeVision')}</span>
                          )}
                          {item.efforts.length > 0 && (
                            <span className="agy-acp-pill" data-tone="muted">
                              {t('settings.models.badgeReasoning', { count: item.efforts.length })}
                            </span>
                          )}
                        </div>
                        <span className="agy-acp-settings-desc">{`${item.provider}/${item.model}`}</span>
                      </div>
                      <div className="agy-acp-settings-control">
                        <label className="agy-acp-switch">
                          <input
                            type="checkbox"
                            role="switch"
                            className="agy-acp-switch-input"
                            checked={checked}
                            disabled={snap.saving}
                            aria-label={`${item.providerName} ${item.name}`}
                            onChange={(e) => {
                              void provider.toggleModel(item.provider, item.model, e.currentTarget.checked)
                            }}
                          />
                          <span className="agy-acp-switch-track" aria-hidden="true">
                            <span className="agy-acp-switch-thumb" />
                          </span>
                        </label>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {staleModels.length > 0 && (
        <div className="agy-acp-settings-rows" data-agy-stale-models="true">
          {staleModels.map((ref) => (
            <div key={`${ref.provider}\0${ref.model}`} className="agy-acp-settings-row">
              <div className="agy-acp-settings-copy">
                <div className="agy-acp-settings-label-row">
                  <span className="agy-acp-settings-label">{`${ref.provider}/${ref.model}`}</span>
                  <span className="agy-acp-pill" data-tone="warn">{t('settings.models.badgeMissing')}</span>
                </div>
              </div>
              <div className="agy-acp-settings-control">
                <button
                  type="button"
                  className="agy-acp-btn agy-acp-btn-sm"
                  data-variant="secondary"
                  disabled={snap.saving}
                  onClick={() => void provider.toggleModel(ref.provider, ref.model, false)}
                >
                  {t('settings.models.removeStale')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
