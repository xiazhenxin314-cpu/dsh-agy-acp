/**
 * Per-family memory of the last selected model. Pure and durable-strategy free:
 * the host owns persistence through the `persistSelection` callback.
 * @module host/gate/family-defaults
 */

import type { AgyPersistedModelSelection, ModelRouteRef } from '../../shared/contracts.js'
import { familyOfProvider } from '../../shared/family.js'

export interface FamilyDefaultTrackerOptions {
  readonly initialDsh?: AgyPersistedModelSelection | null
  readonly initialAgy?: AgyPersistedModelSelection | null
  readonly persistSelection?: (family: 'dsh' | 'agy', selection: AgyPersistedModelSelection) => void
}

function normalizeRouteRef(
  selection: { provider: string; model: string; reasoningEffort?: unknown } | null | undefined,
): ModelRouteRef | null {
  if (!selection || typeof selection.provider !== 'string' || typeof selection.model !== 'string') {
    return null
  }
  const provider = selection.provider.trim()
  const model = selection.model.trim()
  if (!provider || !model) return null
  const effort =
    selection.reasoningEffort !== undefined && selection.reasoningEffort !== null
      ? String(selection.reasoningEffort).trim()
      : ''
  return {
    provider,
    model,
    ...(effort ? { reasoningEffort: effort } : {}),
  }
}

function sameRouteRef(a: ModelRouteRef | null, b: ModelRouteRef): boolean {
  if (!a) return false
  return (
    a.provider === b.provider
    && a.model === b.model
    && (a.reasoningEffort ?? undefined) === (b.reasoningEffort ?? undefined)
  )
}

export class FamilyDefaultTracker {
  private lastDsh: ModelRouteRef | null = null
  private lastAgy: ModelRouteRef | null = null
  private readonly persistSelection?: (family: 'dsh' | 'agy', selection: AgyPersistedModelSelection) => void

  constructor(options: FamilyDefaultTrackerOptions = {}) {
    this.persistSelection = options.persistSelection
    const initialDsh = normalizeRouteRef(options.initialDsh)
    const initialAgy = normalizeRouteRef(options.initialAgy)
    if (initialDsh) this.lastDsh = initialDsh
    if (initialAgy) this.lastAgy = initialAgy
  }

  record(selection: { provider: string; model: string; reasoningEffort?: unknown } | undefined): void {
    const ref = normalizeRouteRef(selection)
    if (!ref) return
    if (familyOfProvider(ref.provider) === 'agy-acp') {
      if (sameRouteRef(this.lastAgy, ref)) return
      this.lastAgy = ref
      try {
        this.persistSelection?.('agy', ref)
      } catch {
        // Isolate persistence failures so model selection never throws.
      }
    } else {
      if (sameRouteRef(this.lastDsh, ref)) return
      this.lastDsh = ref
      try {
        this.persistSelection?.('dsh', ref)
      } catch {
        // Isolate persistence failures so model selection never throws.
      }
    }
  }

  getDshDefault(): ModelRouteRef | null {
    return this.lastDsh
  }

  getAgyDefault(): ModelRouteRef | null {
    return this.lastAgy
  }
}
