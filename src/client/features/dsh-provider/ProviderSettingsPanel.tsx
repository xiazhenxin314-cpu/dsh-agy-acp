/**
 * Settings sub-tab panel ("模型" / "Models") owned by `./provider`.
 * Renders collapsible per-provider capsules (matching DSH native Models list);
 * click Configure to select models and Save to auto-collapse.
 *
 * @module client/features/dsh-provider/ProviderSettingsPanel
 */
import { useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react'
import type { AgyBridgedModelRef, AgyDshCatalogModel } from '../../../shared/contracts.js'
import type { AgyTranslate } from '../../messages.js'
import type { ProviderController } from './controller.js'

const MODEL_FILTER_THRESHOLD = 4

/** Colorful dual-capsule gradient glyph matching the colorful Main & Theme icons. */
export function ModelsGlyph({ size = 15 }: { readonly size?: number }) {
  const uid = useId()
  const leftId = `agy-models-l-${uid}`
  const rightId = `agy-models-r-${uid}`
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={leftId} x1="1.5" y1="3.5" x2="7" y2="12.5" gradientUnits="userSpaceOnUse">
          <stop stopColor="#38BDF8" />
          <stop offset="1" stopColor="#3B82F6" />
        </linearGradient>
        <linearGradient id={rightId} x1="9" y1="3.5" x2="14.5" y2="12.5" gradientUnits="userSpaceOnUse">
          <stop stopColor="#8B5CF6" />
          <stop offset="1" stopColor="#EC4899" />
        </linearGradient>
      </defs>
      <rect x="1.75" y="3.75" width="4.85" height="8.5" rx="2" fill={`url(#${leftId})`} />
      <rect x="9.4" y="3.75" width="4.85" height="8.5" rx="2" fill={`url(#${rightId})`} />
      <path d="M6.6 8h2.8" stroke="#6366F1" strokeWidth="1.6" strokeLinecap="round" />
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
  const [query, setQuery] = useState('')
  const [filterMode, setFilterMode] = useState<'all' | 'enabled'>('all')
  const [openProvider, setOpenProvider] = useState<string | null>(null)
  const [draftModels, setDraftModels] = useState<ReadonlySet<string> | null>(null)
  const [lastFailedModels, setLastFailedModels] = useState<readonly AgyBridgedModelRef[] | null>(null)

  useEffect(() => {
    void provider.refresh()
  }, [provider])

  const enabledKeys = useMemo(
    () => new Set(snap.enabledModels.map((m) => `${m.provider}\0${m.model}`)),
    [snap.enabledModels],
  )

  const allProviderModels = useMemo(() => {
    const map = new Map<string, AgyDshCatalogModel[]>()
    for (const item of snap.availableDshModels) {
      let list = map.get(item.provider)
      if (!list) {
        list = []
        map.set(item.provider, list)
      }
      list.push(item)
    }
    return map
  }, [snap.availableDshModels])

  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase()
    return snap.availableDshModels.filter((item) => {
      const key = `${item.provider}\0${item.model}`
      if (filterMode === 'enabled' && !enabledKeys.has(key)) return false
      if (!q) return true
      return `${item.name} ${item.providerName} ${item.provider}/${item.model}`.toLowerCase().includes(q)
    })
  }, [enabledKeys, filterMode, query, snap.availableDshModels])

  const groups = useMemo<readonly ProviderGroup[]>(() => {
    const map = new Map<string, { providerName: string; models: AgyDshCatalogModel[] }>()
    for (const item of filteredModels) {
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
  }, [filteredModels])

  const availableKeys = useMemo(
    () => new Set(snap.availableDshModels.map((m) => `${m.provider}\0${m.model}`)),
    [snap.availableDshModels],
  )
  const staleModels = useMemo(
    () => snap.enabledModels.filter((ref) => !availableKeys.has(`${ref.provider}\0${ref.model}`)),
    [snap.enabledModels, availableKeys],
  )

  const showFilterBar = snap.availableDshModels.length > MODEL_FILTER_THRESHOLD
  const hasActiveFilter = query.trim().length > 0 || filterMode === 'enabled'

  const openGroup = (group: ProviderGroup) => {
    if (openProvider === group.provider) {
      setOpenProvider(null)
      setDraftModels(null)
      return
    }
    const fullModels = allProviderModels.get(group.provider) ?? group.models
    const initial = new Set<string>()
    for (const item of fullModels) {
      if (enabledKeys.has(`${item.provider}\0${item.model}`)) initial.add(item.model)
    }
    setOpenProvider(group.provider)
    setDraftModels(initial)
  }

  const toggleDraftModel = (modelId: string, checked: boolean) => {
    setDraftModels((prev) => {
      const next = new Set(prev ?? [])
      if (checked) next.add(modelId)
      else next.delete(modelId)
      return next
    })
  }

  const saveGroup = async (group: ProviderGroup) => {
    if (!draftModels) return
    const visibleIds = new Set(group.models.map((item) => item.model))
    const preserved = snap.enabledModels.filter(
      (ref) => ref.provider !== group.provider || !visibleIds.has(ref.model),
    )
    const nextVisibleRefs: AgyBridgedModelRef[] = group.models
      .filter((item) => draftModels.has(item.model))
      .map((item) => ({ provider: item.provider, model: item.model }))
    const payload = [...preserved, ...nextVisibleRefs]
    const ok = await provider.setEnabledModels(payload)
    if (ok) {
      setLastFailedModels(null)
      setOpenProvider(null)
      setDraftModels(null)
    } else {
      setLastFailedModels(payload)
    }
  }

  const handleRefresh = () => {
    setOpenProvider(null)
    setDraftModels(null)
    setLastFailedModels(null)
    void provider.refresh()
  }

  const handleRetry = async () => {
    if (lastFailedModels) {
      const ok = await provider.setEnabledModels(lastFailedModels)
      if (ok) {
        setLastFailedModels(null)
        setOpenProvider(null)
        setDraftModels(null)
      }
      return
    }
    void provider.refresh()
  }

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
            onClick={handleRefresh}
          >
            {t('settings.refresh')}
          </button>
        </div>
      </div>

      <p className="agy-acp-settings-desc">{t('settings.models.desc')}</p>

      {snap.saveFailed && (
        <div className="agy-acp-banner-error" role="alert">
          <span>{t('settings.saveFailed')}</span>
          <div className="agy-acp-banner-actions">
            <button
              type="button"
              className="agy-acp-btn agy-acp-btn-sm"
              data-variant="secondary"
              disabled={snap.loading || snap.saving}
              onClick={() => void handleRetry()}
            >
              {t('bridge.retry')}
            </button>
          </div>
        </div>
      )}

      {showFilterBar && (
        <div className="agy-acp-subtoolbar" data-provider-subtoolbar="models">
          <input
            type="text"
            className="agy-acp-settings-input agy-acp-filter-input"
            placeholder={t('settings.models.filterPlaceholder')}
            aria-label={t('settings.models.filterPlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.preventDefault()
                setQuery('')
              }
            }}
          />
          <div className="agy-acp-filter-segment" role="group" aria-label={t('settings.models.filterPlaceholder')}>
            <button
              type="button"
              className="agy-acp-filter-seg-btn"
              data-active={filterMode === 'all' ? 'true' : undefined}
              aria-pressed={filterMode === 'all'}
              onClick={() => setFilterMode('all')}
            >
              {t('settings.models.filterAll')}
            </button>
            <button
              type="button"
              className="agy-acp-filter-seg-btn"
              data-active={filterMode === 'enabled' ? 'true' : undefined}
              aria-pressed={filterMode === 'enabled'}
              onClick={() => setFilterMode('enabled')}
            >
              {t('settings.models.filterEnabled')}
            </button>
          </div>
        </div>
      )}

      {snap.availableDshModels.length === 0 ? (
        <p className="agy-acp-settings-empty">{t('settings.models.empty')}</p>
      ) : groups.length === 0 ? (
        <div className="agy-acp-empty-box" data-agy-empty-filter="provider-models">
          <span className="agy-acp-settings-empty">
            {query.trim()
              ? t('settings.models.noMatches', { query: query.trim() })
              : t('settings.models.noEnabled')}
          </span>
          {hasActiveFilter && (
            <button
              type="button"
              className="agy-acp-btn agy-acp-btn-sm"
              data-variant="secondary"
              onClick={() => { setQuery(''); setFilterMode('all') }}
            >
              {t('settings.models.clearFilter')}
            </button>
          )}
        </div>
      ) : (
        <div className="agy-acp-capsule-list">
          {groups.map((group) => {
            const isOpen = openProvider === group.provider && draftModels !== null
            const fullModels = allProviderModels.get(group.provider) ?? group.models
            const visibleIds = new Set(group.models.map((m) => m.model))
            const selectedCount = fullModels.filter((m) => enabledKeys.has(`${m.provider}\0${m.model}`)).length
            const draftSelectedCount = draftModels
              ? fullModels.filter((m) => (
                visibleIds.has(m.model) ? draftModels.has(m.model) : enabledKeys.has(`${m.provider}\0${m.model}`)
              )).length
              : selectedCount
            return (
              <div
                key={group.provider}
                className="agy-acp-capsule-card"
                data-dsh-provider={group.provider}
                data-open={isOpen ? 'true' : undefined}
              >
                <div className="agy-acp-capsule-head">
                  <div className="agy-acp-capsule-title-group">
                    <span className="agy-acp-settings-label">{group.providerName}</span>
                    {selectedCount > 0 && <span className="agy-acp-status-dot" aria-hidden="true" />}
                    <span className="agy-acp-settings-desc">
                      {selectedCount > 0
                        ? t('settings.models.selectedSummary', { enabled: selectedCount, total: fullModels.length })
                        : t('settings.models.availableCount', { count: fullModels.length })}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="agy-acp-btn agy-acp-btn-sm"
                    data-variant="secondary"
                    aria-expanded={isOpen}
                    onClick={() => openGroup(group)}
                  >
                    {t(isOpen ? 'settings.models.collapse' : 'settings.models.configure')}
                  </button>
                </div>

                {isOpen && draftModels && (
                  <div className="agy-acp-capsule-body">
                    <div className="agy-acp-settings-rows">
                      {group.models.map((item) => {
                        const checked = draftModels.has(item.model)
                        return (
                          <div key={`${item.provider}\0${item.model}`} className="agy-acp-settings-row" data-dsh-model-row={`${item.provider}/${item.model}`}>
                            <div className="agy-acp-settings-copy">
                              <span className="agy-acp-settings-label">{item.name}</span>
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
                                  onChange={(e) => toggleDraftModel(item.model, e.currentTarget.checked)}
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
                    <div className="agy-acp-capsule-footer">
                      <span className="agy-acp-settings-desc">
                        {t('settings.models.selectedSummary', { enabled: draftSelectedCount, total: fullModels.length })}
                      </span>
                      <div className="agy-acp-settings-actions">
                        <button
                          type="button"
                          className="agy-acp-btn agy-acp-btn-sm"
                          data-variant="ghost"
                          disabled={snap.saving}
                          onClick={() => { setOpenProvider(null); setDraftModels(null) }}
                        >
                          {t('settings.models.cancel')}
                        </button>
                        <button
                          type="button"
                          className="agy-acp-btn agy-acp-btn-sm"
                          data-variant="primary"
                          disabled={snap.saving}
                          onClick={() => { void saveGroup(group) }}
                        >
                          {t('settings.models.save')}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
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
