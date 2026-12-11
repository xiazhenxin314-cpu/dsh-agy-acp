/**
 * Tools card inside「设置 - Antigravity - 工具&上下文」:
 * 1. Top bar: DSH Cordis developer suite primary toggle.
 * 2. Progressive disclosure: select a non-PTC DSH Preset -> pick tools inside it.
 * 3. Third-party plugin tools pool with explicit provenance badges & adapter health.
 *
 * @module client/features/bridge-settings/ToolsSection
 */
import type { BridgeStateResponse, UpdateBridgeConfigRequest } from '../../../shared/bridge-contracts.js'

interface ToolsSectionProps {
  readonly state: BridgeStateResponse
  readonly saving: boolean
  readonly onUpdate: (patch: UpdateBridgeConfigRequest) => Promise<boolean>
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

export function ToolsSection({ state, saving, onUpdate }: ToolsSectionProps) {
  const { config, cordisTools, presets, thirdPartyTools } = state
  const selectedPreset = presets.find((p) => p.id === config.tools.selectedPresetId) ?? null
  const missingPresetId = config.tools.selectedPresetId && !selectedPreset
    ? config.tools.selectedPresetId
    : null

  return (
    <section className="agy-acp-settings-card" data-agy-card="bridge-tools">
      <div className="agy-acp-settings-card-head">
        <div className="agy-acp-settings-card-title-group">
          <h3 className="agy-acp-settings-card-title">工具</h3>
          <span className="agy-acp-pill" data-tone="muted">新会话生效 · 不含 PTC</span>
        </div>
      </div>

      {/* 1. 顶栏：DSH Cordis 套件工具（首要可选开关） */}
      <div className="agy-acp-settings-rows">
        <div className="agy-acp-settings-row" data-bridge-section="cordis">
          <div className="agy-acp-settings-copy">
            <div className="agy-acp-settings-label-row">
              <span className="agy-acp-settings-label">DSH Cordis 套件工具</span>
            </div>
            <span className="agy-acp-settings-desc">
              默认向新 AGY 会话暴露 {cordisTools.map((t) => t.name).join('、')}（不含 run_code，仍支持空白页单次覆盖）。
            </span>
          </div>
          <div className="agy-acp-settings-control">
            <ToggleSwitch
              checked={config.tools.cordisDefaultEnabled}
              disabled={saving}
              label="DSH Cordis 套件工具"
              onChange={(next) => { void onUpdate({ tools: { cordisDefaultEnabled: next } }) }}
            />
          </div>
        </div>

        {/* 2. 渐进式披露：先选非 PTC Preset，再选对应 Preset 内工具 */}
        <div className="agy-acp-settings-row" data-bridge-section="preset-picker">
          <div className="agy-acp-settings-copy">
            <div className="agy-acp-settings-label-row">
              <span className="agy-acp-settings-label">DSH 预设工具（渐进式选择）</span>
              {missingPresetId && (
                <span className="agy-acp-pill" data-tone="warn">原预设「{missingPresetId}」已失效</span>
              )}
            </div>
            <span className="agy-acp-settings-desc">
              先选择已有的非 PTC 预设，再按需勾选该预设中的工具（如 present）；已自动排除 PTC 预设与冲突原生工具。
            </span>
          </div>
          <div className="agy-acp-settings-control">
            <select
              className="agy-acp-settings-select"
              aria-label="选择 DSH 预设"
              disabled={saving}
              value={selectedPreset?.id ?? ''}
              onChange={(e) => {
                const val = e.target.value.trim()
                void onUpdate({ tools: { selectedPresetId: val || null } })
              }}
            >
              <option value="">不展开预设工具（仅保留默认）</option>
              {presets.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.name}（{preset.tools.length} 个工具）
                </option>
              ))}
            </select>
          </div>
        </div>

        {selectedPreset && (
          <div className="agy-acp-bridge-sublist" data-bridge-section="preset-tools">
            {selectedPreset.tools.length === 0 ? (
              <div className="agy-acp-settings-desc">该预设下暂无可桥接的非 PTC 工具。</div>
            ) : selectedPreset.tools.map((tool) => (
              <div key={tool.name} className="agy-acp-settings-row" data-bridge-tool={tool.name}>
                <div className="agy-acp-settings-copy">
                  <div className="agy-acp-settings-label-row">
                    <span className="agy-acp-settings-label"><code>{tool.name}</code></span>
                    <span className="agy-acp-pill" data-tone="muted">{tool.sourceLabel}</span>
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
              <span className="agy-acp-settings-label">第三方插件工具</span>
            </div>
            <span className="agy-acp-settings-desc">
              自动探测当前运行中的第三方 DSH 插件工具（如 memory、image-gen），插件卸载后自动休眠，不影响主会话。
            </span>
          </div>
          <div className="agy-acp-settings-control">
            <span className="agy-acp-pill" data-tone={thirdPartyTools.length > 0 ? 'info' : 'muted'}>
              {thirdPartyTools.length} 个已探测
            </span>
          </div>
        </div>

        {thirdPartyTools.length === 0 ? (
          <div className="agy-acp-settings-desc" style={{ padding: '4px 0 8px' }}>
            当前未探测到可桥接的第三方插件工具。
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
                  {tool.sourceLabel}
                </span>
              </div>
              <span className="agy-acp-settings-desc">
                {tool.adapterError ? `适配器异常：${tool.adapterError}` : (tool.description || '第三方 DSH 工具')}
              </span>
            </div>
            <div className="agy-acp-settings-control">
              <ToggleSwitch
                checked={tool.enabled}
                disabled={saving}
                label={`${tool.name} (${tool.sourceLabel})`}
                onChange={(next) => { void onUpdate({ tools: { thirdPartyTools: { [tool.name]: next } } }) }}
              />
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
