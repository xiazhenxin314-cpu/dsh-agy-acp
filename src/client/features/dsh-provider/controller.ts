/**
 * Client state controller for `@xiaoxia/dsh-agy-acp/provider`.
 * Reads `GET /api/agy-acp-provider/status` (live DSH `ctx.llm` models + allowlist)
 * and persists allowlist toggles via `POST /api/agy-acp-provider/config`.
 *
 * @module client/features/dsh-provider/controller
 */
import type { Context } from '@deepseek-ai/cordis'
import { API_PROVIDER_CONFIG_PATH, API_PROVIDER_STATUS_PATH } from '../../../shared/constants.js'
import type {
  AgyAdvertisedModel,
  AgyBridgedModelRef,
  AgyDshCatalogModel,
  AgyProviderStatusResponse,
} from '../../../shared/contracts.js'
import { createState } from '../../state.js'

export interface ProviderState {
  /** True only while the `./provider` subpath plugin responds with `enabled: true`. */
  readonly enabled: boolean
  readonly loading: boolean
  readonly saving: boolean
  readonly saveFailed: boolean
  readonly availableDshModels: readonly AgyDshCatalogModel[]
  readonly enabledModels: readonly AgyBridgedModelRef[]
  readonly advertisedBridgedModels: readonly AgyAdvertisedModel[]
}

const INITIAL_STATE: ProviderState = {
  enabled: false,
  loading: false,
  saving: false,
  saveFailed: false,
  availableDshModels: [],
  enabledModels: [],
  advertisedBridgedModels: [],
}

export function createProviderController(ctx: Context) {
  const state = createState<ProviderState>(INITIAL_STATE)
  const lifetime = new AbortController()
  let inflightRefresh: Promise<void> | undefined

  function applyStatus(data: AgyProviderStatusResponse): void {
    state.set({
      enabled: data.enabled === true,
      loading: false,
      saving: false,
      saveFailed: false,
      availableDshModels: Array.isArray(data.availableDshModels) ? data.availableDshModels : [],
      enabledModels: Array.isArray(data.enabledModels) ? data.enabledModels : [],
      advertisedBridgedModels: Array.isArray(data.advertisedBridgedModels) ? data.advertisedBridgedModels : [],
    })
  }

  async function refresh(): Promise<void> {
    if (lifetime.signal.aborted) return
    if (inflightRefresh) return inflightRefresh
    const prev = state.getSnapshot()
    state.set({ ...prev, loading: true })

    inflightRefresh = (async () => {
      try {
        const res = await fetch(API_PROVIDER_STATUS_PATH, {
          method: 'GET',
          credentials: 'same-origin',
          signal: lifetime.signal,
        })
        if (!res.ok) {
          state.set({ ...INITIAL_STATE })
          return
        }
        const data = (await res.json()) as AgyProviderStatusResponse
        if (data?.enabled === true) applyStatus(data)
        else state.set({ ...INITIAL_STATE })
      } catch {
        if (!lifetime.signal.aborted) {
          state.set({ ...state.getSnapshot(), loading: false })
        }
      } finally {
        inflightRefresh = undefined
      }
    })()

    return inflightRefresh
  }

  async function setEnabledModels(next: readonly AgyBridgedModelRef[]): Promise<boolean> {
    if (lifetime.signal.aborted) return false
    const prev = state.getSnapshot()
    if (!prev.enabled) return false
    state.set({ ...prev, saving: true, saveFailed: false, enabledModels: next })
    try {
      const res = await fetch(API_PROVIDER_CONFIG_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabledModels: next }),
        signal: lifetime.signal,
      })
      if (!res.ok) {
        state.set({ ...prev, saving: false, saveFailed: true })
        return false
      }
      const data = (await res.json()) as AgyProviderStatusResponse
      if (data?.enabled === true) applyStatus(data)
      else state.set({ ...prev, saving: false, saveFailed: true })
      return data?.enabled === true
    } catch {
      if (!lifetime.signal.aborted) {
        state.set({ ...prev, saving: false, saveFailed: true })
      }
      return false
    }
  }

  async function toggleModel(provider: string, model: string, enabled: boolean): Promise<boolean> {
    const current = state.getSnapshot().enabledModels
    const filtered = current.filter((item) => !(item.provider === provider && item.model === model))
    const next = enabled ? [...filtered, { provider, model }] : filtered
    return setEnabledModels(next)
  }

  ctx.effect(() => {
    void refresh()
    return () => lifetime.abort()
  }, 'agy-acp: provider controller lifecycle')

  return {
    subscribe: state.subscribe,
    getSnapshot: state.getSnapshot,
    refresh,
    setEnabledModels,
    toggleModel,
  }
}

export type ProviderController = ReturnType<typeof createProviderController>
