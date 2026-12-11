/**
 * Tools card inside「设置 - Antigravity - 拼多多」:
 * 1. Top bar: DSH Cordis developer suite primary toggle.
 * 2. Default-collapsed DSH preset tools drawer: Configure -> Save auto-collapses on success.
 * 3. Default-collapsed Third-party plugin tools drawer: Configure -> Save auto-collapses on success.
 *
 * @module client/features/bridge-settings/ToolsSection
 */
import { useEffect, useMemo, useState } from 'react'
import type { BridgeStateResponse, BridgeToolItemView } from '../../../shared/bridge-contracts.js'
import type { AgyTranslate } from '../../messages.js'
import type { BridgeUpdateFn } from './BridgeSettingsPanel.js'

const SUBTOOLBAR_THRESHOLD = 5

interface ToolsSectionProps {
  readonly state: BridgeStateResponse
  readonly syncing: boolean
  readonly onUpdate: BridgeUpdateFn
  readonly t: AgyTranslate
}

function thirdPartySourceLabel(tool: BridgeToolItemView, t: AgyTranslate): string {
  if (tool.adapterId === 'dsh-present') return t('bridge.tools.thirdParty.presentSource')
  if (!tool.adapterId) return t('bridge.tools.thirdParty.source')
  return tool.sourceLabel
}

function diffDraftTools(
  tools: readonly BridgeToolItemView[],
  draft: Readonly<Record<string, boolean>>,
): { nextMap: Record<string, boolean>; revertMap: Record<string, boolean>; changedCount: number } {
  const nextMap: Record<string, boolean> = {}
  const revertMap: Record<string, boolean> = {}
  let changedCount = 0
  for (const tool of tools) {
    const nextVal = draft[tool.name] ?? tool.enabled
    if (nextVal !== tool.enabled) {
      nextMap[tool.name] = nextVal
      revertMap[tool.name] = tool.enabled
      changedCount += 1
    }
  }
  return { nextMap, revertMap, changedCount }
}

function ToggleSwitch({ checked, disabled, label, onChange }: {
  readonly checked: boolean; readonly disabled?: boolean; readonly label: string; readonly onChange: (next: boolean) => void
}) {
  return (
    <label className="agy-acp-switch">
      <input type="checkbox" role="switch" className="agy-acp-switch-input" checked={Boolean(checked)}
        disabled={Boolean(disabled)} aria-label={label} onChange={(e) => onChange(e.currentTarget.checked)} />
      <span className="agy-acp-switch-track" aria-hidden="true"><span className="agy-acp-switch-thumb" /></span>
    </label>
  )
}

export function ToolsSection({ state, syncing, onUpdate, t }: ToolsSectionProps) {
  const { config, cordisTools, presets, thirdPartyTools } = state
  const [presetOpen, setPresetOpen] = useState(false)
  const [presetDraft, setPresetDraft] = useState<Record<string, boolean> | null>(null)
  const [toolQuery, setToolQuery] = useState('')
  const [toolFilter, setToolFilter] = useState<'all' | 'enabled'>('all')
  const [thirdPartyOpen, setThirdPartyOpen] = useState(false)
  const [thirdPartyDraft, setThirdPartyDraft] = useState<Record<string, boolean> | null>(null)

  const selectedPreset = presets.find((p) => p.id === config.tools.selectedPresetId) ?? null
  const missingPresetId = config.tools.selectedPresetId && !selectedPreset ? config.tools.selectedPresetId : null
  const cordisToolNames = cordisTools.map((tool) => tool.name).join(', ')

  useEffect(() => {
    setPresetOpen(false)
    setPresetDraft(null)
    setToolQuery('')
    setToolFilter('all')
  }, [selectedPreset?.id])

  const enabledPresetCount = useMemo(
    () => (selectedPreset ? selectedPreset.tools.filter((tool) => tool.enabled).length : 0),
    [selectedPreset],
  )
  const enabledThirdPartyCount = useMemo(
    () => thirdPartyTools.filter((tool) => tool.enabled).length,
    [thirdPartyTools],
  )
  const draftPresetEnabledCount = useMemo(() => {
    if (!selectedPreset || !presetDraft) return enabledPresetCount
    return selectedPreset.tools.filter((tool) => presetDraft[tool.name] ?? tool.enabled).length
  }, [enabledPresetCount, presetDraft, selectedPreset])
  const draftThirdPartyEnabledCount = useMemo(() => {
    if (!thirdPartyDraft) return enabledThirdPartyCount
    return thirdPartyTools.filter((tool) => thirdPartyDraft[tool.name] ?? tool.enabled).length
  }, [enabledThirdPartyCount, thirdPartyDraft, thirdPartyTools])

  const filteredPresetTools = useMemo(() => {
    if (!selectedPreset) return []
    const q = toolQuery.trim().toLowerCase()
    return selectedPreset.tools.filter((tool) => {
      const isEnabled = presetDraft ? (presetDraft[tool.name] ?? tool.enabled) : tool.enabled
      if (toolFilter === 'enabled' && !isEnabled) return false
      if (!q) return true
      return `${tool.name} ${tool.description ?? ''}`.toLowerCase().includes(q)
    })
  }, [presetDraft, selectedPreset, toolFilter, toolQuery])

  const showSubtoolbar = Boolean(selectedPreset && selectedPreset.tools.length > SUBTOOLBAR_THRESHOLD)
  const hasActiveFilter = toolQuery.trim().length > 0 || toolFilter === 'enabled'

  const togglePresetDrawer = () => {
    if (!selectedPreset) return
    if (presetOpen) {
      setPresetOpen(false)
      setPresetDraft(null)
      setToolQuery('')
      setToolFilter('all')
      return
    }
    const nextDraft: Record<string, boolean> = {}
    for (const tool of selectedPreset.tools) nextDraft[tool.name] = tool.enabled
    setPresetDraft(nextDraft)
    setPresetOpen(true)
  }

  const handleBatchPresetDraft = (targetEnabled: boolean) => {
    if (!selectedPreset || !presetDraft || filteredPresetTools.length === 0) return
    const nextDraft = { ...presetDraft }
    for (const tool of filteredPresetTools) nextDraft[tool.name] = targetEnabled
    setPresetDraft(nextDraft)
  }

  const savePresetDrawer = async () => {
    if (!selectedPreset || !presetDraft) return
    const { nextMap, revertMap, changedCount } = diffDraftTools(selectedPreset.tools, presetDraft)
    if (changedCount === 0) {
      setPresetOpen(false)
      setPresetDraft(null)
      setToolQuery('')
      setToolFilter('all')
      return
    }
    const ok = await onUpdate(
      { tools: { presetTools: nextMap } },
      { undo: { label: t('bridge.undo.batchTools', { count: changedCount }), revertPatch: { tools: { presetTools: revertMap } } } },
    )
    if (ok) {
      setPresetOpen(false)
      setPresetDraft(null)
      setToolQuery('')
      setToolFilter('all')
    }
  }

  const toggleThirdPartyDrawer = () => {
    if (thirdPartyTools.length === 0) return
    if (thirdPartyOpen) {
      setThirdPartyOpen(false)
      setThirdPartyDraft(null)
      return
    }
    const nextDraft: Record<string, boolean> = {}
    for (const tool of thirdPartyTools) nextDraft[tool.name] = tool.enabled
    setThirdPartyDraft(nextDraft)
    setThirdPartyOpen(true)
  }

  const saveThirdPartyDrawer = async () => {
    if (!thirdPartyDraft) return
    const { nextMap, revertMap, changedCount } = diffDraftTools(thirdPartyTools, thirdPartyDraft)
    if (changedCount === 0) {
      setThirdPartyOpen(false)
      setThirdPartyDraft(null)
      return
    }
    const ok = await onUpdate(
      { tools: { thirdPartyTools: nextMap } },
      { undo: { label: t('bridge.undo.thirdPartyTools', { count: changedCount }), revertPatch: { tools: { thirdPartyTools: revertMap } } } },
    )
    if (ok) {
      setThirdPartyOpen(false)
      setThirdPartyDraft(null)
    }
  }

  return (
    <section className="agy-acp-settings-card" data-agy-card="bridge-tools">
      <div className="agy-acp-settings-card-head">
        <div className="agy-acp-settings-card-title-group">
          <h3 className="agy-acp-settings-card-title">{t('bridge.tools.title')}</h3>
          <span className="agy-acp-pill" data-tone="muted">{t('bridge.tools.hint')}</span>
          {syncing && <span className="agy-acp-pill" data-tone="info" role="status">{t('bridge.syncing')}</span>}
        </div>
      </div>

      <div className="agy-acp-settings-rows">
        <div className="agy-acp-settings-row" data-bridge-section="cordis">
          <div className="agy-acp-settings-copy">
            <div className="agy-acp-settings-label-row">
              <span className="agy-acp-settings-label">{t('bridge.tools.cordis.title')}</span>
            </div>
            <span className="agy-acp-settings-desc">{t('bridge.tools.cordis.description', { tools: cordisToolNames })}</span>
          </div>
          <div className="agy-acp-settings-control">
            <ToggleSwitch checked={config.tools.cordisDefaultEnabled} label={t('bridge.tools.cordis.title')}
              onChange={(next) => { void onUpdate({ tools: { cordisDefaultEnabled: next } }) }} />
          </div>
        </div>

        <div className="agy-acp-settings-row" data-bridge-section="preset-picker">
          <div className="agy-acp-settings-copy">
            <div className="agy-acp-settings-label-row">
              <span className="agy-acp-settings-label">{t('bridge.tools.preset.title')}</span>
              {selectedPreset && selectedPreset.tools.length > 0 && (
                <span className="agy-acp-pill" data-tone={enabledPresetCount > 0 ? 'info' : 'muted'}>
                  {t('bridge.tools.preset.enabledSummary', { enabled: enabledPresetCount, total: selectedPreset.tools.length })}
                </span>
              )}
              {missingPresetId && (
                <span className="agy-acp-pill" data-tone="warn">{t('bridge.tools.preset.missing', { id: missingPresetId })}</span>
              )}
            </div>
            <span className="agy-acp-settings-desc">{t('bridge.tools.preset.description')}</span>
          </div>
          <div className="agy-acp-settings-control">
            <select className="agy-acp-settings-select" aria-label={t('bridge.tools.preset.select')}
              value={selectedPreset?.id ?? ''}
              onChange={(e) => { void onUpdate({ tools: { selectedPresetId: e.target.value.trim() || null } }) }}>
              <option value="">{t('bridge.tools.preset.none')}</option>
              {presets.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {t('bridge.tools.preset.option', { name: preset.name, count: preset.tools.length })}
                </option>
              ))}
            </select>
            {selectedPreset && selectedPreset.tools.length > 0 && (
              <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary"
                data-bridge-action="configure-preset" aria-expanded={presetOpen} onClick={togglePresetDrawer}>
                {t(presetOpen ? 'bridge.tools.collapse' : 'bridge.tools.configure')}
              </button>
            )}
          </div>
        </div>

        {selectedPreset && selectedPreset.tools.length === 0 && (
          <p className="agy-acp-settings-empty" data-bridge-section="preset-empty">
            {t('bridge.tools.preset.empty', { name: selectedPreset.name })}
          </p>
        )}

        {selectedPreset && presetOpen && presetDraft && (
          <div className="agy-acp-bridge-sublist" data-bridge-section="preset-tools">
            {showSubtoolbar && (
              <div className="agy-acp-subtoolbar" data-bridge-subtoolbar="preset-tools">
                <input type="text" className="agy-acp-settings-input agy-acp-filter-input"
                  placeholder={t('bridge.tools.preset.filterPlaceholder')}
                  aria-label={t('bridge.tools.preset.filterPlaceholder')}
                  value={toolQuery} onChange={(e) => setToolQuery(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Escape' && toolQuery) { e.preventDefault(); setToolQuery('') } }} />
                <div className="agy-acp-subtoolbar-group">
                  <div className="agy-acp-filter-segment" role="group" aria-label={t('bridge.tools.preset.filterPlaceholder')}>
                    <button type="button" className="agy-acp-filter-seg-btn"
                      data-active={toolFilter === 'all' ? 'true' : undefined} aria-pressed={toolFilter === 'all'}
                      onClick={() => setToolFilter('all')}>{t('bridge.tools.preset.filterAll')}</button>
                    <button type="button" className="agy-acp-filter-seg-btn"
                      data-active={toolFilter === 'enabled' ? 'true' : undefined} aria-pressed={toolFilter === 'enabled'}
                      onClick={() => setToolFilter('enabled')}>{t('bridge.tools.preset.filterEnabled')}</button>
                  </div>
                  <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary"
                    disabled={filteredPresetTools.length === 0 || filteredPresetTools.every((tool) => presetDraft[tool.name] ?? tool.enabled)}
                    onClick={() => handleBatchPresetDraft(true)}>{t('bridge.tools.preset.enableAll')}</button>
                  <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary"
                    disabled={filteredPresetTools.length === 0 || filteredPresetTools.every((tool) => !(presetDraft[tool.name] ?? tool.enabled))}
                    onClick={() => handleBatchPresetDraft(false)}>{t('bridge.tools.preset.disableAll')}</button>
                </div>
              </div>
            )}

            <div className="agy-acp-drawer-scroll">
              {filteredPresetTools.length === 0 ? (
                <div className="agy-acp-empty-box" data-agy-empty-filter="preset-tools">
                  <span className="agy-acp-settings-empty">
                    {toolQuery.trim()
                      ? t('bridge.tools.preset.noMatches', { query: toolQuery.trim() })
                      : t('bridge.tools.preset.noEnabled')}
                  </span>
                  {hasActiveFilter && (
                    <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary"
                      onClick={() => { setToolQuery(''); setToolFilter('all') }}>
                      {t('bridge.tools.preset.clearFilter')}
                    </button>
                  )}
                </div>
              ) : filteredPresetTools.map((tool) => (
                <div key={tool.name} className="agy-acp-settings-row" data-bridge-tool={tool.name}>
                  <div className="agy-acp-settings-copy">
                    <div className="agy-acp-settings-label-row">
                      <span className="agy-acp-settings-label"><code>{tool.name}</code></span>
                      <span className="agy-acp-pill" data-tone="muted">{t('bridge.tools.preset.source', { name: selectedPreset.name })}</span>
                    </div>
                    {tool.description && <span className="agy-acp-settings-desc">{tool.description}</span>}
                  </div>
                  <div className="agy-acp-settings-control">
                    <ToggleSwitch checked={presetDraft[tool.name] ?? tool.enabled} disabled={syncing} label={tool.name}
                      onChange={(next) => setPresetDraft((prev) => ({ ...(prev ?? {}), [tool.name]: next }))} />
                  </div>
                </div>
              ))}
            </div>

            <div className="agy-acp-capsule-footer">
              <span className="agy-acp-settings-desc">
                {t('bridge.tools.selectedDraft', { enabled: draftPresetEnabledCount, total: selectedPreset.tools.length })}
              </span>
              <div className="agy-acp-settings-actions">
                <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="ghost"
                  disabled={syncing} onClick={togglePresetDrawer}>{t('bridge.tools.cancel')}</button>
                <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="primary"
                  disabled={syncing} data-bridge-action="save-preset" onClick={() => { void savePresetDrawer() }}>{t('bridge.tools.save')}</button>
              </div>
            </div>
          </div>
        )}

        <div className="agy-acp-settings-row" data-bridge-section="third-party-header">
          <div className="agy-acp-settings-copy">
            <div className="agy-acp-settings-label-row">
              <span className="agy-acp-settings-label">{t('bridge.tools.thirdParty.title')}</span>
              {thirdPartyTools.length > 0 && (
                <span className="agy-acp-pill" data-tone={enabledThirdPartyCount > 0 ? 'info' : 'muted'}>
                  {t('bridge.tools.thirdParty.enabledSummary', { enabled: enabledThirdPartyCount, total: thirdPartyTools.length })}
                </span>
              )}
            </div>
            <span className="agy-acp-settings-desc">
              {thirdPartyTools.length === 0 ? t('bridge.tools.thirdParty.empty') : t('bridge.tools.thirdParty.description')}
            </span>
          </div>
          <div className="agy-acp-settings-control">
            {thirdPartyTools.length === 0 ? (
              <span className="agy-acp-pill" data-tone="muted">{t('bridge.tools.thirdParty.count', { count: 0 })}</span>
            ) : (
              <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="secondary"
                data-bridge-action="configure-third-party" aria-expanded={thirdPartyOpen} onClick={toggleThirdPartyDrawer}>
                {t(thirdPartyOpen ? 'bridge.tools.collapse' : 'bridge.tools.configure')}
              </button>
            )}
          </div>
        </div>

        {thirdPartyOpen && thirdPartyDraft && thirdPartyTools.length > 0 && (
          <div className="agy-acp-bridge-sublist" data-bridge-section="third-party-tools">
            <div className="agy-acp-drawer-scroll">
              {thirdPartyTools.map((tool) => (
                <div key={tool.name} className="agy-acp-settings-row" data-bridge-third-party-tool={tool.name}>
                  <div className="agy-acp-settings-copy">
                    <div className="agy-acp-settings-label-row">
                      <span className="agy-acp-settings-label"><code>{tool.name}</code></span>
                      <span className="agy-acp-pill" data-tone={tool.adapterStatus === 'error' ? 'danger' : 'info'}>
                        {thirdPartySourceLabel(tool, t)}
                      </span>
                    </div>
                    <span className="agy-acp-settings-desc">
                      {tool.adapterError
                        ? t('bridge.tools.thirdParty.adapterError', { error: tool.adapterError })
                        : (tool.description || t('bridge.tools.thirdParty.fallback'))}
                    </span>
                  </div>
                  <div className="agy-acp-settings-control">
                    <ToggleSwitch checked={thirdPartyDraft[tool.name] ?? tool.enabled} disabled={syncing}
                      label={t('bridge.tools.thirdParty.ariaLabel', { name: tool.name, source: thirdPartySourceLabel(tool, t) })}
                      onChange={(next) => setThirdPartyDraft((prev) => ({ ...(prev ?? {}), [tool.name]: next }))} />
                  </div>
                </div>
              ))}
            </div>

            <div className="agy-acp-capsule-footer">
              <span className="agy-acp-settings-desc">
                {t('bridge.tools.selectedDraft', { enabled: draftThirdPartyEnabledCount, total: thirdPartyTools.length })}
              </span>
              <div className="agy-acp-settings-actions">
                <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="ghost"
                  disabled={syncing} onClick={toggleThirdPartyDrawer}>{t('bridge.tools.cancel')}</button>
                <button type="button" className="agy-acp-btn agy-acp-btn-sm" data-variant="primary"
                  disabled={syncing} data-bridge-action="save-third-party" onClick={() => { void saveThirdPartyDrawer() }}>{t('bridge.tools.save')}</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
