import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { AgyPersistedModelSelection, ModelRouteRef } from '../../shared/contracts.js'
import { familyOfProvider, type RuntimeFamily } from '../../shared/family.js'
import type { AgyRuntimeProjectionState } from './projection.js'
import { getOptionalService } from '../service-lookup.js'

export interface ModelLockCheckInput {
  readonly state: AgyRuntimeProjectionState
  readonly activeSelection: { provider: string; model: string } | undefined
  readonly nextProvider: string
  readonly nextModel: string
  readonly strictSingleModelLock: boolean
}

export interface ModelLockDecision {
  readonly allowed: boolean
  readonly lockedFamily: RuntimeFamily | null
  readonly reason?: string
}

/** Pure decision logic for Gate 1 & Gate 2 (easily unit-tested without DSH runtime). */
export function evaluateModelSwitchGate(input: ModelLockCheckInput): ModelLockDecision {
  const isLocked = input.state.locked || input.state.turnStarted
  if (!isLocked) {
    return { allowed: true, lockedFamily: null }
  }

  const lockedProvider = input.state.lockedProvider ?? input.activeSelection?.provider ?? null
  const lockedModel = input.state.lockedModel ?? input.activeSelection?.model ?? null
  const lockedFamily = input.state.family ?? (lockedProvider ? familyOfProvider(lockedProvider) : null)

  if (!lockedFamily) {
    return { allowed: true, lockedFamily: null }
  }

  const nextFamily = familyOfProvider(input.nextProvider)
  if (nextFamily !== lockedFamily) {
    return {
      allowed: false,
      lockedFamily,
      reason: `Session is locked to "${lockedFamily}" after Turn 1; cross-engine switch to "${nextFamily}" (${input.nextProvider}/${input.nextModel}) is blocked for session safety. Start a new session instead.`,
    }
  }

  if (
    input.strictSingleModelLock
    && lockedProvider
    && lockedModel
    && (input.nextProvider !== lockedProvider || input.nextModel !== lockedModel)
  ) {
    return {
      allowed: false,
      lockedFamily,
      reason: `Session is strictly locked to "${lockedProvider}/${lockedModel}" after Turn 1.`,
    }
  }

  return { allowed: true, lockedFamily }
}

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

/**
 * Gate 1: Wraps `ctx.sessionController.selectModel` so cross-family switches after Turn 1
 * are rejected at the RPC boundary BEFORE `agent.model.select()` or `agentDefaultModel.saveSelection()`.
 */
export function installRpcModelGate(
  ctx: Context,
  projectionHandle: ProjectionHandle<AgyRuntimeProjectionState>,
  getStrictSingleModelLock: () => boolean,
  defaultsTracker: FamilyDefaultTracker,
): () => void {
  const controller = getOptionalService<{
    selectModel: (req: { sessionId: unknown; provider: string; model: string; reasoningEffort?: string }) => Promise<unknown>
  }>(ctx, 'sessionController')

  const agents = getOptionalService<{ get(id: unknown): Agent | undefined }>(ctx, 'agents')

  const offEvent = ctx.on('session/event', (_session, event) => {
    if (event.type === 'model/selection') {
      defaultsTracker.record(event.data)
    } else if (event.type === 'request/header') {
      defaultsTracker.record(event.data.header.config)
    }
  })

  if (!controller || typeof controller.selectModel !== 'function') {
    return () => offEvent()
  }

  const originalSelectModel = controller.selectModel
  const wrappedSelectModel = async function (
    this: unknown,
    request: { sessionId: unknown; provider: string; model: string; reasoningEffort?: string },
  ) {
    const agent = agents?.get(request.sessionId)
    if (agent) {
      const state = projectionHandle.stateOf(agent.session)
      const check = evaluateModelSwitchGate({
        state,
        activeSelection: agent.model.current(),
        nextProvider: request.provider,
        nextModel: request.model,
        strictSingleModelLock: getStrictSingleModelLock(),
      })
      if (!check.allowed) {
        throw new RemoteError(
          'session/model-unavailable',
          check.reason ?? 'Session model family is locked after Turn 1.',
          { provider: request.provider, model: request.model },
        )
      }
    }

    const res = await originalSelectModel.call(this, request)
    defaultsTracker.record(request)
    return res
  }

  controller.selectModel = wrappedSelectModel as typeof controller.selectModel

  return () => {
    offEvent()
    if (controller.selectModel === wrappedSelectModel) {
      controller.selectModel = originalSelectModel
    }
  }
}
