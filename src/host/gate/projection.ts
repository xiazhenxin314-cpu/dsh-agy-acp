import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z as zod } from 'zod'
import { AGY_PROJECTION_KEY } from '../../shared/constants.js'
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
  readonly pendingProvider: string | null
  readonly pendingModel: string | null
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
  pendingProvider: zod.string().nullable(),
  pendingModel: zod.string().nullable(),
})

const viewSchema: zod.ZodType<AgyRuntimeProjectionView> = zod.object({
  locked: zod.boolean(),
  family: familySchema,
  lockedProvider: zod.string().nullable(),
  lockedModel: zod.string().nullable(),
  strictSingleModelLock: zod.boolean(),
  cordisEnabled: zod.boolean(),
})

/**
 * Pure fold over official DSH SessionEvents (`model/selection`, `turn/start`, `request/header`,
 * `user/message`). Once Turn 1 begins or commits a request header, `locked` becomes `true`
 * and `family` permanently binds to `'dsh'` or `'agy-acp'` for the lifetime of the session.
 */
export function createAgyRuntimeProjectionDefinition(
  getStrictSingleModelLock: () => boolean,
  getCordisDefault: () => boolean = () => false,
  onAgySessionObserved?: (sessionId: string) => void,
): Required<ProjectionDefinition<typeof AGY_PROJECTION_KEY, AgyRuntimeProjectionState>> {
  return {
    key: AGY_PROJECTION_KEY,
    stateVersion: 2,
    stateSchema,
    init: (header?: { readonly id?: unknown }) => ({
      ...(header?.id !== undefined ? { sessionId: String(header.id) } : {}),
      locked: false,
      turnStarted: false,
      family: null,
      lockedProvider: null,
      lockedModel: null,
      pendingProvider: null,
      pendingModel: null,
    }),
    apply: (state, event) => {
      if (event.type === 'model/selection') {
        if (state.locked) return state
        const provider = event.data.provider
        const model = event.data.model
        if (state.pendingProvider === provider && state.pendingModel === model) return state
        return {
          ...state,
          pendingProvider: provider,
          pendingModel: model,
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
        }
      }

      if (event.type === 'request/header') {
        const cfg = event.data.header.config
        if (state.locked && state.family !== null && state.lockedProvider !== null && state.lockedModel !== null) {
          return state
        }
        return {
          ...state,
          locked: true,
          turnStarted: true,
          family: state.family ?? familyOfProvider(cfg.provider),
          lockedProvider: state.lockedProvider ?? cfg.provider,
          lockedModel: state.lockedModel ?? cfg.model,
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
        return {
          locked: state.locked || state.turnStarted,
          family,
          lockedProvider: state.lockedProvider ?? state.pendingProvider,
          lockedModel: state.lockedModel ?? state.pendingModel,
          strictSingleModelLock: getStrictSingleModelLock(),
          cordisEnabled: isSessionCordisEnabled(state.sessionId, getCordisDefault()),
        }
      },
    },
  }
}
