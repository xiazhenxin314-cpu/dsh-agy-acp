/**
 * Client state controller for `@xiaoxia/dsh-agy-acp/subagents`.
 * Reads `GET /api/agy-acp-subagents/status` and persists the default DSH
 * subagent model selection shown in Settings -> Antigravity (Main tab).
 *
 * @module client/features/dsh-subagents/controller
 */
import type { Context } from '@deepseek-ai/cordis'
import { API_SUBAGENTS_CONFIG_PATH, API_SUBAGENTS_STATUS_PATH } from '../../../shared/constants.js'
import type {
  AgyDshCatalogModel,
  AgySubagentDefaultModelRef,
  AgySubagentsStatusResponse,
} from '../../../shared/contracts.js'
import { createState } from '../../state.js'

export interface SubagentsState {
  readonly enabled: boolean
  readonly loading: boolean
  readonly saving: boolean
  readonly saveFailed: boolean
  readonly defaultModel: AgySubagentDefaultModelRef | null
  readonly selectableModels: readonly AgyDshCatalogModel[]
  readonly allowlistSource: AgySubagentsStatusResponse['allowlistSource']
}

const INITIAL_STATE: SubagentsState = {
  enabled: false,
  loading: false,
  saving: false,
  saveFailed: false,
  defaultModel: null,
  selectableModels: [],
  allowlistSource: 'all-dsh-llm',
}

export function createSubagentsController(ctx: Context) {
  const state = createState<SubagentsState>(INITIAL_STATE)
  const lifetime = new AbortController()
  let inflightRefresh: Promise<void> | undefined

  function applyStatus(data: AgySubagentsStatusResponse): void {
    state.set({
      enabled: data.enabled === true,
      loading: false,
      saving: false,
      saveFailed: false,
      defaultModel: data.defaultModel ?? null,
      selectableModels: Array.isArray(data.selectableModels) ? data.selectableModels : [],
      allowlistSource: data.allowlistSource ?? 'all-dsh-llm',
    })
  }

  async function refresh(): Promise<void> {
    if (lifetime.signal.aborted) return
    if (inflightRefresh) return inflightRefresh
    const prev = state.getSnapshot()
    state.set({ ...prev, loading: true })

    inflightRefresh = (async () => {
      try {
        const res = await fetch(API_SUBAGENTS_STATUS_PATH, {
          method: 'GET',
          credentials: 'same-origin',
          signal: lifetime.signal,
        })
        if (!res.ok) {
          state.set({ ...INITIAL_STATE })
          return
        }
        const data = (await res.json()) as AgySubagentsStatusResponse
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

  async function setDefaultModel(next: AgySubagentDefaultModelRef | null): Promise<boolean> {
    if (lifetime.signal.aborted) return false
    const prev = state.getSnapshot()
    if (!prev.enabled) return false
    state.set({ ...prev, saving: true, saveFailed: false, defaultModel: next })
    try {
      const res = await fetch(API_SUBAGENTS_CONFIG_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultModel: next }),
        signal: lifetime.signal,
      })
      if (!res.ok) {
        state.set({ ...prev, saving: false, saveFailed: true })
        return false
      }
      const data = (await res.json()) as AgySubagentsStatusResponse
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

  ctx.effect(() => {
    void refresh()
    return () => lifetime.abort()
  }, 'agy-acp: subagents controller lifecycle')

  return {
    subscribe: state.subscribe,
    getSnapshot: state.getSnapshot,
    refresh,
    setDefaultModel,
  }
}

export type SubagentsController = ReturnType<typeof createSubagentsController>
