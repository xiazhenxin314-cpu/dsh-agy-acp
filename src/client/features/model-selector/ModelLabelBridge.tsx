/**
 * Safe bridge to DSH's `conversation.input.model.label` single slot.
 *
 * Allows plugins such as `@xiaoxia/dsh-client-ui-model-badges` to decorate
 * Antigravity models inside `AgyModelPicker` without re-declaring the slot
 * (which `SlotCore` forbids) or risking uncaught third-party render errors.
 *
 * @module client/features/model-selector/ModelLabelBridge
 */
import { Component, type ComponentType, type ReactNode } from 'react'
import { AGY_PROVIDER_ID } from '../../../shared/constants.js'
import type { AgyAdvertisedModel } from '../../../shared/contracts.js'

export const MODEL_LABEL_SLOT = 'conversation.input.model.label'

export type ModelLabelPlacement = 'trigger' | 'menu' | 'option'

export interface ModelLabelRenderProps {
  readonly provider: { readonly id: string; readonly name: string }
  readonly model: {
    readonly id: string
    readonly name: string
    readonly description?: string
    readonly reasoning?: {
      readonly efforts: readonly { readonly id: string; readonly name: string }[]
      readonly defaultEffort?: string
    }
  }
  readonly placement: ModelLabelPlacement
  readonly selected: boolean
}

export interface StoredModelLabelEntry {
  readonly component?: unknown
  readonly inject?: unknown
  readonly store?: unknown
  readonly locale?: unknown
}

export interface ModelLabelSlotRegistry {
  entriesOfSlot?: (key: string) => readonly StoredModelLabelEntry[]
  subscribe?: (key: string, fn: () => void) => () => void
}

export type SafeModelLabelComponent = ComponentType<ModelLabelRenderProps>

/** Return the winning `conversation.input.model.label` component only when it needs no host-synthesized seats. */
export function resolveSafeModelLabelComponent(
  slots: ModelLabelSlotRegistry | undefined,
): SafeModelLabelComponent | undefined {
  if (!slots || typeof slots.entriesOfSlot !== 'function') return undefined
  let entries: readonly StoredModelLabelEntry[] | undefined
  try {
    entries = slots.entriesOfSlot(MODEL_LABEL_SLOT)
  } catch {
    return undefined
  }
  const entry = entries?.[0]
  if (!entry || typeof entry.component !== 'function') return undefined
  if (entry.inject || entry.store || entry.locale) return undefined
  return entry.component as SafeModelLabelComponent
}

interface LabelBoundaryProps {
  readonly resetKey: string
  readonly fallback: ReactNode
  readonly children: ReactNode
}

interface LabelBoundaryState {
  readonly failedKey: string | null
}

let cachedBoundary: ComponentType<LabelBoundaryProps> | null | undefined

/** Construct the React ErrorBoundary lazily so minimal module-load stubs without `React.Component` never throw. */
function getLabelBoundary(): ComponentType<LabelBoundaryProps> | null {
  if (cachedBoundary !== undefined) return cachedBoundary
  if (typeof Component !== 'function') {
    cachedBoundary = null
    return null
  }
  class ModelLabelErrorBoundary extends Component<LabelBoundaryProps, LabelBoundaryState> {
    override state: LabelBoundaryState = { failedKey: null }

    static getDerivedStateFromError(): Partial<LabelBoundaryState> {
      return { failedKey: '__error__' }
    }

    override componentDidCatch(): void {
      this.setState({ failedKey: this.props.resetKey })
    }

    override render(): ReactNode {
      if (this.state.failedKey !== null && (this.state.failedKey === '__error__' || this.state.failedKey === this.props.resetKey)) {
        return this.props.fallback
      }
      return this.props.children
    }
  }
  cachedBoundary = ModelLabelErrorBoundary
  return cachedBoundary
}

export interface AgyModelLabelProps {
  readonly model: AgyAdvertisedModel
  readonly placement: ModelLabelPlacement
  readonly selected: boolean
  readonly labelComponent?: SafeModelLabelComponent
}

export function AgyModelLabel({ model, placement, selected, labelComponent: LabelComp }: AgyModelLabelProps) {
  if (!LabelComp) {
    return <span data-provider-id={AGY_PROVIDER_ID} data-model-id={model.id}>{model.name}</span>
  }
  const payload: ModelLabelRenderProps = {
    provider: { id: AGY_PROVIDER_ID, name: 'Antigravity' },
    model: {
      id: model.id,
      name: model.name,
      ...(model.description ? { description: model.description } : {}),
      ...(model.efforts.length > 0
        ? {
            reasoning: {
              efforts: model.efforts.map((e) => ({ id: e.id, name: e.name })),
              ...(model.defaultEffort ? { defaultEffort: model.defaultEffort } : {}),
            },
          }
        : {}),
    },
    placement,
    selected,
  }
  const Boundary = getLabelBoundary()
  return (
    <span data-provider-id={AGY_PROVIDER_ID} data-model-id={model.id}>
      {Boundary ? (
        <Boundary resetKey={`${model.id}:${placement}`} fallback={model.name}>
          <LabelComp {...payload} />
        </Boundary>
      ) : (
        <LabelComp {...payload} />
      )}
    </span>
  )
}
