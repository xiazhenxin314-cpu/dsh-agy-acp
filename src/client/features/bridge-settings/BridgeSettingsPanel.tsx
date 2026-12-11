/**
 * Settings sub-tab panel ("工具&上下文" / "Tools & Context") owned by `./bridge`.
 *
 * @module client/features/bridge-settings/BridgeSettingsPanel
 */
import { useCallback, useEffect, useState } from 'react'
import type { BridgeStateResponse, UpdateBridgeConfigRequest } from '../../../shared/bridge-contracts.js'
import type { AgyTranslate } from '../../messages.js'
import { fetchBridgeState, updateBridgeConfig } from './bridge-api.js'
import { ContextSection } from './ContextSection.js'
import { ToolsSection } from './ToolsSection.js'

export function BridgeGlyph({ size = 15 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="4" cy="4.5" r="2" />
      <circle cx="12" cy="4.5" r="2" />
      <circle cx="8" cy="12" r="2" />
      <path d="M5.7 5.6L7.1 10.2M10.3 5.6L8.9 10.2" />
    </svg>
  )
}

export function BridgeSettingsPanel({
  onBridgeUpdated,
  t,
}: {
  readonly onBridgeUpdated?: () => void
  readonly t: AgyTranslate
}) {
  const [state, setState] = useState<BridgeStateResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    const next = await fetchBridgeState()
    setState(next)
    setLoading(false)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const handleUpdate = useCallback(async (patch: UpdateBridgeConfigRequest): Promise<boolean> => {
    setSaving(true)
    setError(null)
    try {
      const next = await updateBridgeConfig(patch)
      setState(next)
      onBridgeUpdated?.()
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setSaving(false)
    }
  }, [onBridgeUpdated])

  if (loading && !state) {
    return (
      <section className="agy-acp-settings-card" data-agy-card="bridge-loading">
        <div className="agy-acp-settings-desc">{t('bridge.loading')}</div>
      </section>
    )
  }

  if (!state) {
    return (
      <section className="agy-acp-settings-card" data-agy-card="bridge-unavailable">
        <div className="agy-acp-settings-card-head">
          <span className="agy-acp-settings-desc">{t('bridge.unavailable')}</span>
          <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary" onClick={() => void refresh()}>
            {t('bridge.retry')}
          </button>
        </div>
      </section>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {error && <div className="agy-acp-banner-error" role="alert">{t('bridge.saveFailed', { error })}</div>}
      <ToolsSection state={state} saving={saving} onUpdate={handleUpdate} t={t} />
      <ContextSection state={state} saving={saving} onUpdate={handleUpdate} t={t} />
    </div>
  )
}
