import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z as zod } from 'zod'
import { AGY_ENGINE_EVENT_TYPE, AGY_PROJECTION_KEY, AGY_PROVIDER_ID } from '../../shared/constants.js'
import type { AgyRuntimeProjectionView } from '../../shared/contracts.js'
import { familyOfProvider, type RuntimeFamily } from '../../shared/family.js'
import { isSessionCordisEnabled } from '../submodules/registry.js'

export interface AgyRuntimeProjectionState {
  readonly sessionId?: string
  readonly locked: boolean
  readonly turnStarted: boolean
  readonly family: RuntimeFamily | null
  readonly lockedProvider: string | null
  readonly lockedModel: string | null
  readonly lockedReasoningEffort: string | null
  readonly pendingProvider: string | null
  readonly pendingModel: string | null
  readonly pendingReasoningEffort: string | null
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    [AGY_PROJECTION_KEY]: AgyRuntimeProjectionView
  }
}

const familySchema = zod.union([zod.literal('dsh'), zod.literal('agy-acp')]).nullable()

const stateSchema: zod.ZodType<AgyRuntimeProjectionState> = zod.object({
  sessionId: zod.string().optional(),
  locked: zod.boolean(),
  turnStarted: zod.boolean(),
  family: familySchema,
  lockedProvider: zod.string().nullable(),
  lockedModel: zod.string().nullable(),
  lockedReasoningEffort: zod.string().nullable(),
  pendingProvider: zod.string().nullable(),
  pendingModel: zod.string().nullable(),
  pendingReasoningEffort: zod.string().nullable(),
})

const viewSchema: zod.ZodType<AgyRuntimeProjectionView> = zod.object({
  locked: zod.boolean(),
  family: familySchema,
  lockedProvider: zod.string().nullable(),
  lockedModel: zod.string().nullable(),
  reasoningEffort: zod.string().nullable().optional(),
  strictSingleModelLock: zod.boolean(),
  cordisEnabled: zod.boolean(),
})

function normalizeEffort(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null
}

/**
 * Pure fold over DSH SessionEvents (`agy-acp/engine` ignorable plugin event +
 * `model/selection`, `turn/start`, `request/header`, `user/message`).
 * Once Turn 1 begins, `locked` becomes `true` and `family` permanently binds
 * to `'dsh'` or `'agy-acp'` for the lifetime of the session.
 */
export function createAgyRuntimeProjectionDefinition(
  getStrictSingleModelLock: () => boolean,
  getCordisDefault: () => boolean = () => false,
  onAgySessionObserved?: (sessionId: string) => void,
): Required<ProjectionDefinition<typeof AGY_PROJECTION_KEY, AgyRuntimeProjectionState>> {
  return {
    key: AGY_PROJECTION_KEY,
    stateVersion: 4,
    stateSchema,
    init: (header?: { readonly id?: unknown }) => ({
      ...(header?.id !== undefined ? { sessionId: String(header.id) } : {}),
      locked: false,
      turnStarted: false,
      family: null,
      lockedProvider: null,
      lockedModel: null,
      lockedReasoningEffort: null,
      pendingProvider: null,
      pendingModel: null,
      pendingReasoningEffort: null,
    }),
    apply: (state, event) => {
      const evType = (event as { type: string }).type
      if (evType === AGY_ENGINE_EVENT_TYPE) {
        const payload = (event as { data?: { engine?: unknown; model?: unknown; reasoningEffort?: unknown } }).data
        const engine = payload?.engine === AGY_PROVIDER_ID ? AGY_PROVIDER_ID : 'dsh'
        const model = typeof payload?.model === 'string' && payload.model.trim() ? payload.model.trim() : null
        const effort = normalizeEffort(payload?.reasoningEffort)

        if (state.locked) {
          const effectiveFamily = state.family ?? (state.lockedProvider ? familyOfProvider(state.lockedProvider) : null)
          if (getStrictSingleModelLock() || effectiveFamily !== 'agy-acp' || engine !== AGY_PROVIDER_ID) {
            return state
          }
          const nextModel = model ?? state.lockedModel ?? state.pendingModel
          const prevEffort = state.lockedReasoningEffort ?? state.pendingReasoningEffort ?? null
          const nextEffort = payload && 'reasoningEffort' in payload
            ? effort
            : (model !== null && model !== (state.lockedModel ?? state.pendingModel) ? null : prevEffort)
          if (
            state.lockedModel === nextModel
            && state.pendingModel === nextModel
            && (state.lockedReasoningEffort ?? null) === nextEffort
            && (state.pendingReasoningEffort ?? null) === nextEffort
          ) {
            return state
          }
          return {
            ...state,
            lockedModel: nextModel,
            pendingModel: nextModel,
            lockedReasoningEffort: nextEffort,
            pendingReasoningEffort: nextEffort,
          }
        }

        const nextFamily: RuntimeFamily = engine === AGY_PROVIDER_ID ? 'agy-acp' : 'dsh'
        if (
          state.family === nextFamily
          && state.pendingProvider === engine
          && state.pendingModel === model
          && (state.pendingReasoningEffort ?? null) === effort
        ) {
          return state
        }
        return {
          ...state,
          family: nextFamily,
          pendingProvider: engine,
          pendingModel: model,
          pendingReasoningEffort: effort,
        }
      }

      if (event.type === 'model/selection') {
        if (state.locked) return state
        const provider = event.data.provider
        const model = event.data.model
        const effort = normalizeEffort(event.data.reasoningEffort)
        if (
          state.pendingProvider === provider
          && state.pendingModel === model
          && (state.pendingReasoningEffort ?? null) === effort
        ) {
          return state
        }
        return {
          ...state,
          pendingProvider: provider,
          pendingModel: model,
          pendingReasoningEffort: effort,
        }
      }

      if (event.type === 'turn/start') {
        if (state.turnStarted && state.locked) return state
        const family = state.family ?? (state.pendingProvider ? familyOfProvider(state.pendingProvider) : null)
        return {
          ...state,
          turnStarted: true,
          locked: true,
          family,
          lockedProvider: state.lockedProvider ?? state.pendingProvider,
          lockedModel: state.lockedModel ?? state.pendingModel,
          lockedReasoningEffort: state.lockedReasoningEffort ?? state.pendingReasoningEffort ?? null,
        }
      }

      if (event.type === 'user/message' && event.data.source.kind === 'user') {
        if (state.locked) return state
        const family = state.family ?? (state.pendingProvider ? familyOfProvider(state.pendingProvider) : null)
        return {
          ...state,
          locked: true,
          family,
          lockedProvider: state.lockedProvider ?? state.pendingProvider,
          lockedModel: state.lockedModel ?? state.pendingModel,
          lockedReasoningEffort: state.lockedReasoningEffort ?? state.pendingReasoningEffort ?? null,
        }
      }

      if (event.type === 'request/header') {
        const cfg = event.data.header.config
        if (state.locked && state.family !== null && state.lockedProvider !== null && state.lockedModel !== null) {
          return state
        }
        const cfgEffort = normalizeEffort(cfg.reasoningEffort)
        return {
          ...state,
          locked: true,
          turnStarted: true,
          family: state.family ?? familyOfProvider(cfg.provider),
          lockedProvider: state.lockedProvider ?? cfg.provider,
          lockedModel: state.lockedModel ?? cfg.model,
          lockedReasoningEffort: state.lockedReasoningEffort ?? cfgEffort ?? state.pendingReasoningEffort ?? null,
        }
      }

      return state
    },
    wire: {
      viewSchema,
      view: (state) => {
        const family = state.family ?? (state.pendingProvider ? familyOfProvider(state.pendingProvider) : null)
        if ((state.locked || state.turnStarted) && family === 'agy-acp' && state.sessionId) {
          onAgySessionObserved?.(state.sessionId)
        }
        const reasoningEffort = state.lockedReasoningEffort ?? state.pendingReasoningEffort ?? null
        return {
          locked: state.locked || state.turnStarted,
          family,
          lockedProvider: state.lockedProvider ?? state.pendingProvider,
          lockedModel: state.lockedModel ?? state.pendingModel,
          ...(reasoningEffort !== null ? { reasoningEffort } : {}),
          strictSingleModelLock: getStrictSingleModelLock(),
          cordisEnabled: isSessionCordisEnabled(state.sessionId, getCordisDefault()),
        }
      },
    },
  }
}
