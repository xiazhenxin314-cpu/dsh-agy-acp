/**
 * Pure selection, grouping, search, and popover-coordinate helpers for AgyModelPicker.
 *
 * @module client/features/model-selector/helpers
 */
import { parseBridgedModelId } from '../../../shared/constants.js'
import type { AgyAdvertisedModel } from '../../../shared/contracts.js'

export interface AgyModelGroup {
  readonly id: string
  readonly label: string
  readonly models: readonly AgyAdvertisedModel[]
}

const GROUP_ORDER: ReadonlyArray<{ readonly id: string; readonly label: string }> = [
  { id: 'gemini', label: 'Gemini' },
  { id: 'orchestrator', label: 'Orchestrator' },
  { id: 'claude', label: 'Claude' },
  { id: 'antigravity', label: 'Antigravity' },
]

export function classifyAgyModelGroup(model: AgyAdvertisedModel): string {
  const id = model.id.toLowerCase()
  const name = model.name.toLowerCase()
  if (id.includes('orchestrator') || name.includes('orchestrator')) return 'orchestrator'
  if (id.startsWith('gemini') || name.startsWith('gemini')) return 'gemini'
  if (id.startsWith('claude') || name.startsWith('claude')) return 'claude'
  return 'antigravity'
}

export function groupAgyModels(models: readonly AgyAdvertisedModel[]): readonly AgyModelGroup[] {
  const agyBuckets = new Map<string, AgyAdvertisedModel[]>()
  const dshBuckets = new Map<string, { label: string; models: AgyAdvertisedModel[] }>()

  for (const model of models) {
    const bridged = parseBridgedModelId(model.id)
    if (model.source === 'dsh' || bridged) {
      const label = model.providerName?.trim() || bridged?.provider || 'DSH'
      const key = `dsh:${label.toLowerCase()}`
      let bucket = dshBuckets.get(key)
      if (!bucket) {
        bucket = { label, models: [] }
        dshBuckets.set(key, bucket)
      }
      bucket.models.push(model)
      continue
    }
    const groupId = classifyAgyModelGroup(model)
    let list = agyBuckets.get(groupId)
    if (!list) {
      list = []
      agyBuckets.set(groupId, list)
    }
    list.push(model)
  }

  const out: AgyModelGroup[] = []
  for (const spec of GROUP_ORDER) {
    const list = agyBuckets.get(spec.id)
    if (list && list.length > 0) {
      out.push({ id: spec.id, label: spec.label, models: list })
    }
  }
  const sortedDsh = [...dshBuckets.entries()].sort(([, a], [, b]) => a.label.localeCompare(b.label))
  for (const [id, bucket] of sortedDsh) {
    out.push({ id, label: bucket.label, models: bucket.models })
  }
  return out
}

export function resolveNextEffort(model: AgyAdvertisedModel, currentEffortId?: string): string | undefined {
  if (model.efforts.length === 0) return undefined
  if (model.defaultEffort && model.efforts.some((e) => e.id === model.defaultEffort)) return model.defaultEffort
  if (currentEffortId && model.efforts.some((e) => e.id === currentEffortId)) return currentEffortId
  return model.efforts[0]?.id
}

/** Resolve the advertised model + thinking effort of one engine view. */
export function resolveActiveModelAndEffort(
  models: readonly AgyAdvertisedModel[],
  modelId: string | undefined,
  reasoningEffort: string | undefined,
) {
  const activeModel = models.find((m) => m.id === modelId) ?? models[0]
  const efforts = activeModel?.efforts ?? []
  const activeEffort = efforts.find((e) => e.id === reasoningEffort)
    ?? efforts.find((e) => e.id === activeModel?.defaultEffort)
    ?? efforts[0]
  return { activeModel, efforts, activeEffort }
}

export function computePopoverCoords(trigger: HTMLElement): { left: number; top?: number; bottom?: number } {
  const rect = trigger.getBoundingClientRect()
  const doc = trigger.ownerDocument?.documentElement
  const clientWidth = doc?.clientWidth || 1024
  const clientHeight = doc?.clientHeight || 768
  const panelWidth = Math.min(240, Math.max(200, clientWidth - 24))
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
  return models.filter((m) =>
    m.name.toLowerCase().includes(q)
    || m.id.toLowerCase().includes(q)
    || (m.providerName?.toLowerCase().includes(q) ?? false)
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
