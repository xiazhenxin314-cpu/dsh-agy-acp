/** Single owner of status, main-session projections, and engine changes. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { AGY_PROJECTION_KEY, AGY_PROVIDER_ID, API_STATUS_PATH } from '../../../shared/constants.js'
import type { AgyRuntimeProjectionView, AgyStatusResponse, ModelRouteRef } from '../../../shared/contracts.js'
import type { RuntimeFamily } from '../../../shared/family.js'
import { createState } from '../../state.js'
import { mainSessionId, mainSessionRetention, projectedFamily } from './session.js'

type EngineError = 'engine.unavailable' | 'engine.noModel' | 'engine.noWorkspace'
  | 'engine.navigationChanged' | 'engine.switchFailed'

interface EngineSnapshot {
  sessionId?: SessionId
  runtime?: AgyRuntimeProjectionView
  family: RuntimeFamily
  status?: AgyStatusResponse
  statusFailed?: boolean
  switching: boolean
  error?: EngineError
}

export function createEngineStore(ctx: Context) {
  const state = createState<EngineSnapshot>({ family: 'dsh', switching: false })
  const lifetime = new AbortController()
  let sessions: Context['sessions'] | undefined
  let models: Context['modelDirectories'] | undefined
  let workspace: Pick<Context, 'uiWorkspace' | 'workspaces'> | undefined
  let statusRequest: Promise<AgyStatusResponse | undefined> | undefined
  const patch = (next: Partial<EngineSnapshot>) => state.set({ ...state.getSnapshot(), ...next })

  ctx.effect(() => {
    void refreshStatus()
    return () => lifetime.abort()
  }, 'agy-acp: status request')

  function refreshStatus() {
    return statusRequest ??= loadStatus().finally(() => { statusRequest = undefined })
  }

  async function loadStatus() {
    try {
      const response = await fetch(API_STATUS_PATH, { signal: lifetime.signal, credentials: 'same-origin' })
      if (!response.ok) throw new Error(`AGY status HTTP ${response.status}`)
      const status = await response.json() as AgyStatusResponse
      if (!lifetime.signal.aborted) patch({ status, statusFailed: false })
      return status
    } catch {
      if (!lifetime.signal.aborted) patch({ statusFailed: true })
    }
  }

  // Session-root slots receive useProjection. The global theme and sidebar also need
  // the same reactive projection when no session-slot component happens to be mounted.
  ctx.inject(['sessions'], scope => {
    scope.effect(() => {
      const service = sessions = scope.sessions
      let unwatch: (() => void) | undefined
      let binding: ReturnType<typeof service.binding>
      const refresh = () => {
        const id = mainSessionRetention(service.list.getSnapshot())
        // Hold the current theme until uiWorkspace releases the old main-view retain.
        if (id === null) return
        const next = id ? service.binding(id) : undefined
        if (binding === next) return
        unwatch?.()
        binding = next
        if (!next) {
          patch({ sessionId: undefined, runtime: undefined, family: 'dsh' })
          return
        }
        const projection = next.session.projections.faceOf(AGY_PROJECTION_KEY)
        const model = next.session.projections.faceOf('modelSelection')
        const sync = () => {
          const runtime = projection.getSnapshot() as AgyRuntimeProjectionView | undefined
          patch({ sessionId: next.sessionId, runtime, family: projectedFamily(runtime, model.getSnapshot() as Parameters<typeof projectedFamily>[1]) })
        }
        const offProjection = projection.subscribe(sync)
        const offModel = model.subscribe(sync)
        unwatch = () => { offProjection(); offModel() }
        if (!state.getSnapshot().switching) patch({ error: undefined })
        sync()
      }
      const unlist = service.list.subscribe(refresh)
      refresh()
      return () => {
        unlist()
        unwatch?.()
        sessions = undefined
        patch({ sessionId: undefined, runtime: undefined, family: 'dsh' })
      }
    }, 'agy-acp: main Session projection')
  })
  ctx.inject(['modelDirectories'], scope => {
    scope.effect(() => {
      models = scope.modelDirectories
      return () => { models = undefined }
    }, 'agy-acp: model selector')
  })
  ctx.inject(['uiWorkspace', 'workspaces'], scope => {
    scope.effect(() => {
      workspace = { uiWorkspace: scope.uiWorkspace, workspaces: scope.workspaces }
      return () => { workspace = undefined }
    }, 'agy-acp: Workspace navigation')
  })
  async function switchEngine(sessionId: SessionId) {
    const snap = state.getSnapshot()
    const { runtime, status } = snap
    if (snap.switching || snap.sessionId !== sessionId || lifetime.signal.aborted) return
    if (!runtime || !sessions || !models) { patch({ error: 'engine.unavailable' }); return }
    patch({ switching: true, error: undefined })
    try {
      const service = sessions
      // Initial status can predate catalog discovery or the user's first model selection.
      const selection = selectionFor(status, snap.family) ?? selectionFor(await refreshStatus(), snap.family)
      if (lifetime.signal.aborted || sessions !== service) return
      const current = state.getSnapshot()
      if (mainSessionId(service.list.getSnapshot()) !== sessionId
        || current.family !== snap.family || current.runtime?.locked !== runtime.locked) {
        patch({ error: 'engine.navigationChanged' })
        return
      }
      if (!selection) { patch({ error: 'engine.noModel' }); return }
      let target = sessionId
      if (runtime.locked) {
        const workspaceId = workspace?.workspaces.list.getSnapshot().items
          .find(item => item.sessionIds.includes(sessionId))?.workspaceId
        if (!workspace || !workspaceId) { patch({ error: 'engine.noWorkspace' }); return }
        // startSession returns void. In alpha.3 both methods join the same in-flight
        // blank creation for this Workspace when called in the same synchronous turn.
        workspace.uiWorkspace.startSession(workspaceId)
        target = await workspace.uiWorkspace.connectWorkspace(workspaceId)
        if (lifetime.signal.aborted || sessions !== service) return
        const list = service.list.getSnapshot()
        if (target === sessionId || mainSessionId(list) !== target || !list.byId[target]?.blank) {
          patch({ error: 'engine.navigationChanged' })
          return
        }
      }
      if (!models) { patch({ error: 'engine.unavailable' }); return }
      const result = await models.directoryFor(target).select(selection)
      if (!result.ok && !lifetime.signal.aborted) patch({ error: 'engine.switchFailed' })
    } catch {
      if (!lifetime.signal.aborted) patch({ error: 'engine.switchFailed' })
    } finally {
      if (!lifetime.signal.aborted) patch({ switching: false })
    }
  }

  return { getSnapshot: state.getSnapshot, subscribe: state.subscribe, switchEngine }
}

export type EngineStore = ReturnType<typeof createEngineStore>

function selectionFor(status: AgyStatusResponse | undefined, currentFamily: RuntimeFamily): ModelRouteRef | undefined {
  if (currentFamily === 'agy-acp') return status?.defaultDshSelection ?? undefined
  if (!status?.agyInstalled) return undefined
  const advertised = status.availableAgyModels[0]
  return status.defaultAgySelection ?? (advertised && {
    provider: AGY_PROVIDER_ID, model: advertised.id, reasoningEffort: advertised.defaultEffort,
  })
}
