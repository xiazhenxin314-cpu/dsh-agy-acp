/**
 * Tools card inside「设置 - Antigravity - 工具&上下文」:
 * 1. Top bar: DSH Cordis developer suite primary toggle.
 * 2. Progressive disclosure: select a non-PTC DSH Preset -> pick tools inside it.
 * 3. Third-party plugin tools pool with explicit provenance badges & adapter health.
 *
 * @module client/features/bridge-settings/ToolsSection
 */
import type {
  BridgeStateResponse,
  BridgeToolItemView,
  UpdateBridgeConfigRequest,
} from '../../../shared/bridge-contracts.js'
import type { AgyTranslate } from '../../messages.js'

interface ToolsSectionProps {
  readonly state: BridgeStateResponse
  readonly saving: boolean
  readonly onUpdate: (patch: UpdateBridgeConfigRequest) => Promise<boolean>
  readonly t: AgyTranslate
}

/**
 * Source badge text for a third-party tool row.
 * Product-owned origins are localized; any other adapter keeps its brand label.
 */
function thirdPartySourceLabel(tool: BridgeToolItemView, t: AgyTranslate): string {
  if (tool.adapterId === 'dsh-present') return t('bridge.tools.thirdParty.presentSource')
  if (!tool.adapterId) return t('bridge.tools.thirdParty.source')
  return tool.sourceLabel
}

function ToggleSwitch({
  checked,
  disabled,
  label,
  onChange,
}: {
  readonly checked: boolean
  readonly disabled?: boolean
  readonly label: string
  readonly onChange: (next: boolean) => void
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
        onChange={(e) => onChange(e.currentTarget.checked)}
      />
      <span className="agy-acp-switch-track" aria-hidden="true">
        <span className="agy-acp-switch-thumb" />
      </span>
    </label>
  )
}

export function ToolsSection({ state, saving, onUpdate, t }: ToolsSectionProps) {
  const { config, cordisTools, presets, thirdPartyTools } = state
  const selectedPreset = presets.find((p) => p.id === config.tools.selectedPresetId) ?? null
  const missingPresetId = config.tools.selectedPresetId && !selectedPreset
    ? config.tools.selectedPresetId
    : null
  // Neutral comma keeps the tool list readable in every locale.
  const cordisToolNames = cordisTools.map((tool) => tool.name).join(', ')

  return (
    <section className="agy-acp-settings-card" data-agy-card="bridge-tools">
      <div className="agy-acp-settings-card-head">
        <div className="agy-acp-settings-card-title-group">
          <h3 className="agy-acp-settings-card-title">{t('bridge.tools.title')}</h3>
          <span className="agy-acp-pill" data-tone="muted">{t('bridge.tools.hint')}</span>
        </div>
      </div>

      {/* 1. 顶栏：DSH Cordis 套件工具（首要可选开关） */}
      <div className="agy-acp-settings-rows">
        <div className="agy-acp-settings-row" data-bridge-section="cordis">
          <div className="agy-acp-settings-copy">
            <div className="agy-acp-settings-label-row">
              <span className="agy-acp-settings-label">{t('bridge.tools.cordis.title')}</span>
            </div>
            <span className="agy-acp-settings-desc">
              {t('bridge.tools.cordis.description', { tools: cordisToolNames })}
            </span>
          </div>
          <div className="agy-acp-settings-control">
            <ToggleSwitch
              checked={config.tools.cordisDefaultEnabled}
              disabled={saving}
              label={t('bridge.tools.cordis.title')}
              onChange={(next) => { void onUpdate({ tools: { cordisDefaultEnabled: next } }) }}
            />
          </div>
        </div>

        {/* 2. 渐进式披露：先选非 PTC Preset，再选对应 Preset 内工具 */}
        <div className="agy-acp-settings-row" data-bridge-section="preset-picker">
          <div className="agy-acp-settings-copy">
            <div className="agy-acp-settings-label-row">
              <span className="agy-acp-settings-label">{t('bridge.tools.preset.title')}</span>
              {missingPresetId && (
                <span className="agy-acp-pill" data-tone="warn">
                  {t('bridge.tools.preset.missing', { id: missingPresetId })}
                </span>
              )}
            </div>
            <span className="agy-acp-settings-desc">
              {t('bridge.tools.preset.description')}
            </span>
          </div>
          <div className="agy-acp-settings-control">
            <select
              className="agy-acp-settings-select"
              aria-label={t('bridge.tools.preset.select')}
              disabled={saving}
              value={selectedPreset?.id ?? ''}
              onChange={(e) => {
                const val = e.target.value.trim()
                void onUpdate({ tools: { selectedPresetId: val || null } })
              }}
            >
              <option value="">{t('bridge.tools.preset.none')}</option>
              {presets.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {t('bridge.tools.preset.option', { name: preset.name, count: preset.tools.length })}
                </option>
              ))}
            </select>
          </div>
        </div>

        {selectedPreset && (
          <div className="agy-acp-bridge-sublist" data-bridge-section="preset-tools">
            {selectedPreset.tools.length === 0 ? (
              <div className="agy-acp-settings-desc">{t('bridge.tools.preset.empty')}</div>
            ) : selectedPreset.tools.map((tool) => (
              <div key={tool.name} className="agy-acp-settings-row" data-bridge-tool={tool.name}>
                <div className="agy-acp-settings-copy">
                  <div className="agy-acp-settings-label-row">
                    <span className="agy-acp-settings-label"><code>{tool.name}</code></span>
                    <span className="agy-acp-pill" data-tone="muted">
                      {t('bridge.tools.preset.source', { name: selectedPreset.name })}
                    </span>
                  </div>
                  {tool.description && <span className="agy-acp-settings-desc">{tool.description}</span>}
                </div>
                <div className="agy-acp-settings-control">
                  <ToggleSwitch
                    checked={tool.enabled}
                    disabled={saving}
                    label={tool.name}
                    onChange={(next) => { void onUpdate({ tools: { presetTools: { [tool.name]: next } } }) }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        {/* 3. 第三方插件工具池（显示工具来源与适配器健康态） */}
        <div className="agy-acp-settings-row" data-bridge-section="third-party-header">
          <div className="agy-acp-settings-copy">
            <div className="agy-acp-settings-label-row">
              <span className="agy-acp-settings-label">{t('bridge.tools.thirdParty.title')}</span>
            </div>
            <span className="agy-acp-settings-desc">
              {t('bridge.tools.thirdParty.description')}
            </span>
          </div>
          <div className="agy-acp-settings-control">
            <span className="agy-acp-pill" data-tone={thirdPartyTools.length > 0 ? 'info' : 'muted'}>
              {t('bridge.tools.thirdParty.count', { count: thirdPartyTools.length })}
            </span>
          </div>
        </div>

        {thirdPartyTools.length === 0 ? (
          <div className="agy-acp-settings-desc" style={{ padding: '4px 0 8px' }}>
            {t('bridge.tools.thirdParty.empty')}
          </div>
        ) : thirdPartyTools.map((tool) => (
          <div key={tool.name} className="agy-acp-settings-row" data-bridge-third-party-tool={tool.name}>
            <div className="agy-acp-settings-copy">
              <div className="agy-acp-settings-label-row">
                <span className="agy-acp-settings-label"><code>{tool.name}</code></span>
                <span
                  className="agy-acp-pill"
                  data-tone={tool.adapterStatus === 'error' ? 'danger' : 'info'}
                >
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
              <ToggleSwitch
                checked={tool.enabled}
                disabled={saving}
                label={t('bridge.tools.thirdParty.ariaLabel', {
                  name: tool.name,
                  source: thirdPartySourceLabel(tool, t),
                })}
                onChange={(next) => { void onUpdate({ tools: { thirdPartyTools: { [tool.name]: next } } }) }}
              />
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
