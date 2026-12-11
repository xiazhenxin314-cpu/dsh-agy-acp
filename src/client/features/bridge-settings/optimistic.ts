/**
 * Pure optimistic state projection for `@xiaoxia/dsh-agy-acp/bridge` settings.
 *
 * Applies user-initiated toggles, preset selections, context additions, removals,
 * and reorders immediately so the UI responds in 0ms while the POST reconciles
 * in the background. On failure, callers roll back cleanly to the prior snapshot.
 *
 * @module client/features/bridge-settings/optimistic
 */
import type {
  BridgeContextItemView,
  BridgeStateResponse,
  UpdateBridgeConfigRequest,
} from '../../../shared/bridge-contracts.js'

function fileBaseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/)
  return parts[parts.length - 1] || filePath
}

export function applyOptimisticBridgePatch(
  prev: BridgeStateResponse,
  patch: UpdateBridgeConfigRequest,
): BridgeStateResponse {
  const nextCordis = patch.tools?.cordisDefaultEnabled ?? prev.config.tools.cordisDefaultEnabled
  const nextPresetId = patch.tools?.selectedPresetId !== undefined
    ? patch.tools.selectedPresetId
    : prev.config.tools.selectedPresetId
  const nextPresetTools = patch.tools?.presetTools
    ? { ...prev.config.tools.presetTools, ...patch.tools.presetTools }
    : prev.config.tools.presetTools
  const nextThirdPartyTools = patch.tools?.thirdPartyTools
    ? { ...prev.config.tools.thirdPartyTools, ...patch.tools.thirdPartyTools }
    : prev.config.tools.thirdPartyTools

  const nextPresets = prev.presets.map((preset) => ({
    ...preset,
    tools: preset.tools.map((tool) => ({
      ...tool,
      enabled: nextPresetTools[tool.name] ?? tool.enabled,
    })),
  }))

  const nextThirdPartyViews = prev.thirdPartyTools.map((tool) => ({
    ...tool,
    enabled: nextThirdPartyTools[tool.name] ?? tool.enabled,
  }))

  const nextCordisViews = prev.cordisTools.map((tool) => ({
    ...tool,
    enabled: nextCordis,
  }))

  let nextContextItems = prev.contextItems
  let nextConfigContextItems = prev.config.context.items
  if (patch.context?.items !== undefined) {
    nextConfigContextItems = patch.context.items
    const prevById = new Map(prev.contextItems.map((item) => [item.id, item]))
    nextContextItems = patch.context.items
      .map((item): BridgeContextItemView => {
        const existing = prevById.get(item.id)
        if (existing) {
          return {
            ...existing,
            enabled: item.enabled,
            order: item.order,
            ...(item.kind === 'file' ? { filePath: item.filePath, title: item.label || existing.title } : {}),
          }
        }
        if (item.kind === 'file') {
          return {
            id: item.id,
            kind: 'file',
            enabled: item.enabled,
            order: item.order,
            title: item.label || fileBaseName(item.filePath),
            sourceLabel: 'Local .md file',
            filePath: item.filePath,
            byteSize: 0,
            status: 'ok',
          }
        }
        return {
          id: item.id,
          kind: 'plugin',
          enabled: item.enabled,
          order: item.order,
          title: item.sectionId,
          sourceLabel: item.sourceLabel,
          sectionId: item.sectionId,
          adapterId: item.adapterId,
          byteSize: 0,
          status: 'ok',
        }
      })
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
  }

  return {
    ...prev,
    config: {
      version: 1,
      tools: {
        cordisDefaultEnabled: nextCordis,
        selectedPresetId: nextPresetId,
        presetTools: nextPresetTools,
        thirdPartyTools: nextThirdPartyTools,
      },
      context: {
        items: nextConfigContextItems,
      },
    },
    cordisTools: nextCordisViews,
    presets: nextPresets,
    thirdPartyTools: nextThirdPartyViews,
    contextItems: nextContextItems,
  }
}
