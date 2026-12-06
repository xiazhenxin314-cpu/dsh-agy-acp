import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z as zod } from 'zod'
import { AGY_PROJECTION_KEY } from '../../shared/constants.js'
import type { AgyRuntimeProjectionView } from '../../shared/contracts.js'
import { familyOfProvider, type RuntimeFamily } from '../../shared/family.js'
import { isSessionCordisEnabled } from '../submodules/registry.js'
import { readEngineHint } from './engine-state.js'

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
 * UI-only fold over DSH SessionEvents (typed engine hints plus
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
    stateVersion: 5,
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
      const next = readEngineHint(event)
      if (next) {
        if (state.locked && state.family !== null && state.family !== next.family) return state
        const locked = next.turnStarted || state.locked
        const provider = next.provider ?? next.family
        const model = next.model ?? null
        const effort = next.reasoningEffort ?? null
        return {
          ...state, family: next.family, locked, turnStarted: next.turnStarted || state.turnStarted,
          lockedProvider: locked ? provider : null, lockedModel: locked ? model : null,
          lockedReasoningEffort: locked ? effort : null, pendingProvider: provider, pendingModel: model, pendingReasoningEffort: effort,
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
