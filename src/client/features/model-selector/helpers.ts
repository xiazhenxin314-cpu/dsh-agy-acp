/**
 * Pure selection, context-badge, and popover-coordinate helpers for AgyModelPicker.
 *
 * @module client/features/model-selector/helpers
 */
import type { AgyAdvertisedModel, AgyRuntimeProjectionView, ModelRouteRef } from '../../../shared/contracts.js'

export function formatContextBadge(tokens: number): string {
  if (tokens >= 1_000_000) {
    const millions = Math.round((tokens / 1_048_576) * 10) / 10
    return `${millions === 1 ? '1' : millions}M`
  }
  return `${Math.max(1, Math.round(tokens / 1000))}K`
}

export function resolveNextEffort(model: AgyAdvertisedModel, currentEffortId?: string): string | undefined {
  if (model.efforts.length === 0) return undefined
  if (model.defaultEffort && model.efforts.some(e => e.id === model.defaultEffort)) return model.defaultEffort
  if (currentEffortId && model.efforts.some(e => e.id === currentEffortId)) return currentEffortId
  return model.efforts[0]?.id
}

export function resolveActiveModelAndEffort(
  models: readonly AgyAdvertisedModel[],
  runtime: AgyRuntimeProjectionView | undefined,
  defaultSel: ModelRouteRef | null | undefined,
) {
  const activeModelId = runtime?.lockedModel ?? defaultSel?.model ?? models[0]?.id
  const activeModel = models.find(m => m.id === activeModelId) ?? models[0]
  const efforts = activeModel?.efforts ?? []
  const candidateEffort = runtime?.reasoningEffort
    ?? (defaultSel && (!activeModel || defaultSel.model === activeModel.id) ? defaultSel.reasoningEffort : undefined)
    ?? activeModel?.defaultEffort
  const activeEffort = efforts.find(e => e.id === candidateEffort)
    ?? efforts.find(e => e.id === activeModel?.defaultEffort)
    ?? efforts[0]
  return { activeModelId, activeModel, efforts, activeEffort }
}

export function computePopoverCoords(trigger: HTMLElement): { left: number; top?: number; bottom?: number } {
  const rect = trigger.getBoundingClientRect()
  const doc = trigger.ownerDocument?.documentElement
  const clientWidth = doc?.clientWidth || 1024
  const clientHeight = doc?.clientHeight || 768
  const panelWidth = Math.min(320, Math.max(220, clientWidth - 24))
  const left = Math.max(12, Math.min(rect.right - panelWidth, clientWidth - panelWidth - 12))
  const above = rect.top
  const below = clientHeight - rect.bottom
  return above >= 220 || above >= below
    ? { left, bottom: Math.max(12, clientHeight - rect.top + 8) }
    : { left, top: Math.max(12, rect.bottom + 8) }
}

export function filterAgyModels(models: readonly AgyAdvertisedModel[], query: string): readonly AgyAdvertisedModel[] {
  const q = query.trim().toLowerCase()
  if (!q) return models
  return models.filter(m =>
    m.name.toLowerCase().includes(q)
    || m.id.toLowerCase().includes(q)
    || (m.description?.toLowerCase().includes(q) ?? false))
}

export function nextListNavIndex(key: string, index: number, length: number): number {
  if (length <= 0) return -1
  if (key === 'ArrowDown') return (index + 1) % length
  if (key === 'ArrowUp') return (index - 1 + length) % length
  if (key === 'Home') return 0
  if (key === 'End') return length - 1
  return -1
}
