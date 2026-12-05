/** Single owner of status, main-session projections, session Cordis toggles, config writes, and engine switches. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { AGY_PROJECTION_KEY, AGY_PROVIDER_ID, API_SESSION_ENGINE_PATH } from '../../../shared/constants.js'
export { API_SESSION_ENGINE_PATH }
import type {
  AgyAuthStatus, AgyConfigSnapshot, AgyRuntimeProjectionView, AgyStatusResponse, UpdateAgyConfigRequest,
} from '../../../shared/contracts.js'
import type { RuntimeFamily } from '../../../shared/family.js'
import { createState } from '../../state.js'
import { mainSessionId, mainSessionRetention, type projectedFamily } from './session.js'
import {
  buildSessionSyncPatch,
  clearDocumentRootAttributes,
  fetchCordisOption,
  fetchStatusPayload,
  mergeConfigIntoStatus,
  postConfigBatch,
  postCordisOption,
  postSessionEngine,
  resolveLockedTargetSession,
  safeDirectoryFor,
  selectionFor,
  statusFlags,
  syncDocumentRootAttributes,
  withDefaultAgySelection,
  type EngineSnapshot,
  type ExtendedStatusFields,
  type OptimisticSessionEngine,
} from './store-helpers.js'
export type { EngineSnapshot }

export function createEngineStore(ctx: Context) {
  const state = createState<EngineSnapshot>({
    family: 'dsh',
    switching: false,
    cordisSaving: false,
    cordisError: false,
    configSaving: false,
    configError: false,
    agySessionIds: new Set<string>(),
    imageGenPluginEnabled: false,
    telemetryPluginEnabled: false,
    swarmPluginEnabled: false,
    forwardWorkspaceInstructions: false,
  })
  const lifetime = new AbortController()
  let sessions: Context['sessions'] | undefined
  let models: Context['modelDirectories'] | undefined
  let workspace: Pick<Context, 'uiWorkspace' | 'workspaces'> | undefined
  let statusRequest: Promise<AgyStatusResponse | undefined> | undefined
  let rebindDirectory: (() => void) | undefined
  let rawProjectionSnapshot: unknown
  let optimisticSession: OptimisticSessionEngine | undefined
  let modelSelectSeq = 0
  let committedStatus: AgyStatusResponse | undefined
  let inFlightConfigPatch: Partial<AgyConfigSnapshot> & ExtendedStatusFields = {}
  let pendingConfigPatch: Partial<AgyConfigSnapshot> & ExtendedStatusFields = {}
  let pendingWaiters: Array<(ok: boolean) => void> = []
  let configFlush: Promise<void> | undefined
  const patch = (next: Partial<EngineSnapshot>) => {
    const prev = state.getSnapshot()
    let changed = false
    for (const key of Object.keys(next) as Array<keyof EngineSnapshot>) {
      if (!Object.is(prev[key], next[key])) { changed = true; break }
    }
    if (changed) state.set({ ...prev, ...next })
  }
  const applyOptimisticConfigStatus = (base: AgyStatusResponse): AgyStatusResponse => {
    const combined = { ...inFlightConfigPatch, ...pendingConfigPatch }
    return Object.keys(combined).length > 0 ? mergeConfigIntoStatus(base, combined) : base
  }

  ctx.effect(() => {
    const root = typeof document === 'undefined' ? undefined : document.documentElement
    const syncRoot = () => {
      const snap = state.getSnapshot()
      syncDocumentRootAttributes(root, snap.family, snap.status)
    }
    const unsubscribe = state.subscribe(syncRoot)
    syncRoot()
    void refreshStatus()
    return () => {
      unsubscribe()
      clearDocumentRootAttributes(root)
      lifetime.abort()
    }
  }, 'agy-acp: status request and root dataset sync')

  function refreshStatus() {
    return statusRequest ??= loadStatus().finally(() => { statusRequest = undefined })
  }

  function applyStatusMutation(
    transform: (base: AgyStatusResponse) => AgyStatusResponse,
    extra?: Partial<EngineSnapshot>,
  ) {
    const base = committedStatus ?? state.getSnapshot().status
    if (!base) {
      if (extra) patch(extra)
      return false
    }
    committedStatus = transform(base)
    const resolved = applyOptimisticConfigStatus(committedStatus)
    patch({ status: resolved, ...statusFlags(resolved), ...extra })
    return true
  }

  async function loadStatus() {
    try {
      const status = await fetchStatusPayload(lifetime.signal)
      if (!lifetime.signal.aborted) {
        const mergedIds = new Set<string>(state.getSnapshot().agySessionIds)
        for (const id of status.agySessionIds ?? []) mergedIds.add(id)
        committedStatus = status
        const resolvedStatus = applyOptimisticConfigStatus(status)
        patch({ status: resolvedStatus, statusFailed: false, agySessionIds: mergedIds, ...statusFlags(resolvedStatus) })
      }
      return status
    } catch {
      if (!lifetime.signal.aborted) patch({ statusFailed: true })
    }
  }

  function patchAuthStatus(authStatus: AgyAuthStatus) {
    if (!lifetime.signal.aborted) {
      applyStatusMutation(base => ({ ...base, accountRemark: authStatus.remark ?? base.accountRemark, authStatus }))
    }
  }

  async function fetchSessionCordis(sessionId: SessionId): Promise<boolean | undefined> {
    if (lifetime.signal.aborted) return undefined
    try {
      const enabled = await fetchCordisOption(lifetime.signal, sessionId)
      if (lifetime.signal.aborted || state.getSnapshot().sessionId !== sessionId || state.getSnapshot().cordisSaving) return undefined
      if (enabled !== undefined) {
        patch({ sessionCordis: { sessionId, enabled }, cordisError: false })
        return enabled
      }
    } catch {
      // Quietly keep projection / default fallback during initial load or offline tests.
    }
    return undefined
  }

  async function updateSessionCordis(sessionId: SessionId, cordisEnabled: boolean): Promise<boolean> {
    const snap = state.getSnapshot()
    if (lifetime.signal.aborted || snap.cordisSaving || snap.sessionId !== sessionId || snap.runtime?.locked) return false
    const previous = snap.sessionCordis?.sessionId === sessionId ? snap.sessionCordis : undefined
    patch({ sessionCordis: { sessionId, enabled: cordisEnabled }, cordisSaving: true, cordisError: false })
    try {
      const savedEnabled = await postCordisOption(lifetime.signal, sessionId, cordisEnabled)
      if (!lifetime.signal.aborted && state.getSnapshot().sessionId === sessionId) {
        patch({ sessionCordis: { sessionId, enabled: savedEnabled }, cordisSaving: false, cordisError: false })
      }
      return true
    } catch {
      if (!lifetime.signal.aborted && state.getSnapshot().sessionId === sessionId) {
        patch({ sessionCordis: previous, cordisSaving: false, cordisError: true })
      }
      return false
    }
  }

  async function flushConfigQueue(): Promise<void> {
    const commitBatch = (base: AgyStatusResponse | undefined, configError: boolean) => {
      const hasMore = Object.keys(pendingConfigPatch).length > 0
      const resolved = base ? applyOptimisticConfigStatus(base) : undefined
      patch({ ...(resolved ? { status: resolved, ...statusFlags(resolved) } : {}), configSaving: hasMore, configError })
    }
    while (!lifetime.signal.aborted && Object.keys(pendingConfigPatch).length > 0) {
      const batch = pendingConfigPatch
      const batchWaiters = pendingWaiters
      pendingConfigPatch = {}
      pendingWaiters = []
      inFlightConfigPatch = batch
      const fallbackBase = committedStatus ?? state.getSnapshot().status
      try {
        const saved = await postConfigBatch(lifetime.signal, batch)
        inFlightConfigPatch = {}
        if (!lifetime.signal.aborted) {
          const base = committedStatus ?? fallbackBase
          if (base) committedStatus = mergeConfigIntoStatus(base, saved)
          commitBatch(committedStatus, false)
          const activeSession = state.getSnapshot().sessionId
          if (batch.cordisDefaultEnabled !== undefined && activeSession && !state.getSnapshot().runtime?.locked) {
            void fetchSessionCordis(activeSession)
          }
        }
        for (const resolve of batchWaiters) resolve(true)
      } catch {
        inFlightConfigPatch = {}
        if (!lifetime.signal.aborted) commitBatch(committedStatus ?? fallbackBase, true)
        for (const resolve of batchWaiters) resolve(false)
      }
    }
    for (const resolve of pendingWaiters) resolve(false)
    pendingWaiters = []
    if (!lifetime.signal.aborted && state.getSnapshot().configSaving) patch({ configSaving: false })
  }

  async function updateConfig(changes: UpdateAgyConfigRequest & ExtendedStatusFields): Promise<boolean> {
    const snap = state.getSnapshot()
    const base = committedStatus ?? snap.status
    if (!base || lifetime.signal.aborted) return false
    committedStatus = base
    pendingConfigPatch = { ...pendingConfigPatch, ...changes }
    const resolvedStatus = applyOptimisticConfigStatus(committedStatus)
    patch({
      status: resolvedStatus,
      ...statusFlags(resolvedStatus),
      configSaving: true,
      configError: false,
    })
    return new Promise<boolean>((resolve) => {
      pendingWaiters.push(resolve)
      if (!configFlush) {
        configFlush = flushConfigQueue().finally(() => { configFlush = undefined })
      }
    })
  }

  // Session-root slots receive useProjection. The global theme and sidebar also need
  // the same reactive projection when no session-slot component happens to be mounted.
  ctx.inject(['sessions'], scope => {
    scope.effect(() => {
      const service = sessions = scope.sessions
      let unwatch: (() => void) | undefined
      let unwatchDir: (() => void) | undefined
      let binding: ReturnType<typeof service.binding>
      let syncCurrent: (() => void) | undefined
      const clearDir = () => {
        unwatchDir?.()
        unwatchDir = undefined
      }
      const refresh = () => {
        const id = mainSessionRetention(service.list.getSnapshot())
        // Hold the current theme until uiWorkspace releases the old main-view retain.
        if (id === null) return
        const next = id ? service.binding(id) : undefined
        if (binding === next) return
        unwatch?.()
        clearDir()
        binding = next
        syncCurrent = undefined
        if (!next) {
          rawProjectionSnapshot = undefined
          optimisticSession = undefined
          patch({ sessionId: undefined, runtime: undefined, family: 'dsh', optimisticSessionId: undefined, sessionCordis: undefined, cordisSaving: false, cordisError: false })
          return
        }
        const projection = next.session.projections.faceOf(AGY_PROJECTION_KEY)
        const model = next.session.projections.faceOf('modelSelection')
        let lastProjectedCordis: boolean | undefined
        let currentDir: ReturnType<NonNullable<Context['modelDirectories']>['directoryFor']> | undefined
        const bindDir = () => {
          clearDir()
          currentDir = safeDirectoryFor(models, next.sessionId)
          const dirStore = currentDir?.store
          if (!dirStore) return
          if (typeof dirStore.subscribe === 'function') {
            unwatchDir = dirStore.subscribe(() => sync())
          }
          if (dirStore.getSnapshot?.().status === 'idle' && typeof currentDir?.load === 'function') {
            void currentDir.load().catch(() => {})
          }
        }
        const sync = () => {
          const rawRuntime = projection.getSnapshot() as AgyRuntimeProjectionView | undefined
          rawProjectionSnapshot = rawRuntime
          const prev = state.getSnapshot()
          if (optimisticSession && optimisticSession.sessionId !== next.sessionId) optimisticSession = undefined
          const { nextPatch, clearOptimistic, cordisEnabled } = buildSessionSyncPatch({
            sessionId: next.sessionId,
            rawRuntime,
            modelSnap: model.getSnapshot() as Parameters<typeof projectedFamily>[1],
            dirProvider: currentDir?.store?.getSnapshot?.().current?.provider,
            optimistic: optimisticSession,
            prevSessionId: prev.sessionId,
            prevAgySessionIds: prev.agySessionIds,
            prevCordisSaving: prev.cordisSaving,
            lastProjectedCordis,
          })
          if (clearOptimistic) optimisticSession = undefined
          lastProjectedCordis = cordisEnabled
          patch(nextPatch)
        }
        syncCurrent = () => { bindDir(); sync() }
        bindDir()
        const offProjection = projection.subscribe(sync)
        const offModel = model.subscribe(sync)
        unwatch = () => { offProjection(); offModel(); clearDir() }
        if (!state.getSnapshot().switching) patch({ error: undefined })
        sync()
      }
      rebindDirectory = () => { syncCurrent?.() }
      const unlist = service.list.subscribe(refresh)
      refresh()
      return () => {
        unlist()
        unwatch?.()
        clearDir()
        rebindDirectory = undefined
        sessions = undefined
        patch({ sessionId: undefined, runtime: undefined, family: 'dsh', sessionCordis: undefined, cordisSaving: false, cordisError: false })
      }
    }, 'agy-acp: main Session projection')
  })
  ctx.inject(['modelDirectories'], scope => {
    scope.effect(() => {
      models = scope.modelDirectories
      rebindDirectory?.()
      return () => {
        models = undefined
        rebindDirectory?.()
      }
    }, 'agy-acp: model selector')
  })
  ctx.inject(['uiWorkspace', 'workspaces'], scope => {
    scope.effect(() => {
      workspace = { uiWorkspace: scope.uiWorkspace, workspaces: scope.workspaces }
      return () => { workspace = undefined }
    }, 'agy-acp: Workspace navigation')
  })
  function setOptimisticEngine(sessionId: SessionId, family: RuntimeFamily, model?: string, reasoningEffort?: string) {
    optimisticSession = {
      sessionId,
      family,
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      baseProjectionRef: state.getSnapshot().sessionId === sessionId ? rawProjectionSnapshot : undefined,
    }
    rebindDirectory?.()
  }

  async function switchEngine(sessionId: SessionId) {
    const snap = state.getSnapshot()
    const { runtime, status } = snap
    if (snap.switching || snap.sessionId !== sessionId || lifetime.signal.aborted) return
    if (!runtime || !sessions) { patch({ error: 'engine.unavailable' }); return }
    patch({ switching: true, error: undefined })
    try {
      const service = sessions
      const currentDir = safeDirectoryFor(models, sessionId)
      const [latestStatus] = await Promise.all([
        refreshStatus(),
        snap.family === AGY_PROVIDER_ID && currentDir?.store?.getSnapshot?.().groups?.length === 0 && typeof currentDir.load === 'function'
          ? currentDir.load().catch(() => undefined)
          : Promise.resolve(undefined),
      ])
      if (lifetime.signal.aborted || sessions !== service) return
      const current = state.getSnapshot()
      if (mainSessionId(service.list.getSnapshot()) !== sessionId
        || current.family !== snap.family || current.runtime?.locked !== runtime.locked) {
        patch({ error: 'engine.navigationChanged' })
        return
      }
      const targetEngine: RuntimeFamily = snap.family === AGY_PROVIDER_ID ? 'dsh' : AGY_PROVIDER_ID
      const selection = selectionFor(latestStatus ?? current.status ?? status, snap.family, currentDir?.store?.getSnapshot?.().groups)
      if (targetEngine === AGY_PROVIDER_ID && !selection) { patch({ error: 'engine.noModel' }); return }
      let target = sessionId
      if (runtime.locked) {
        const nav = await resolveLockedTargetSession(workspace, service, sessionId, lifetime.signal)
        if (sessions !== service) return
        if (!nav.ok) { if (nav.error) patch({ error: nav.error }); return }
        target = nav.target
      }
      const payload = targetEngine === AGY_PROVIDER_ID
        ? { sessionId: target, engine: targetEngine, model: selection!.model, ...(selection!.reasoningEffort ? { reasoningEffort: selection!.reasoningEffort } : {}) }
        : { sessionId: target, engine: targetEngine }
      const ok = await postSessionEngine(lifetime.signal, payload)
      if (!ok || lifetime.signal.aborted) {
        if (!lifetime.signal.aborted) patch({ error: 'engine.switchFailed' })
        return
      }
      if (targetEngine === AGY_PROVIDER_ID) {
        applyStatusMutation(base => withDefaultAgySelection(base, selection!.model, selection!.reasoningEffort)!)
        setOptimisticEngine(target, AGY_PROVIDER_ID, selection!.model, selection!.reasoningEffort)
        return
      }
      setOptimisticEngine(target, 'dsh')
      if (selection) {
        if (!models) { patch({ error: 'engine.unavailable' }); return }
        const result = await models.directoryFor(target).select(selection)
        if (!result.ok && !lifetime.signal.aborted) patch({ error: 'engine.switchFailed' })
      }
    } catch {
      if (!lifetime.signal.aborted) patch({ error: 'engine.switchFailed' })
    } finally {
      if (!lifetime.signal.aborted) patch({ switching: false })
    }
  }

  async function selectAgyModel(sessionId: SessionId, model: string, reasoningEffort?: string): Promise<boolean> {
    const trimmedModel = model.trim()
    const trimmedEffort = typeof reasoningEffort === 'string' && reasoningEffort.trim() ? reasoningEffort.trim() : undefined
    const snap = state.getSnapshot()
    if (!trimmedModel || lifetime.signal.aborted) return false
    if (snap.sessionId === sessionId && snap.runtime?.locked && snap.runtime.strictSingleModelLock) return false
    const seq = ++modelSelectSeq
    const prevCommitted = committedStatus
    const prevStatus = snap.status
    const prevOptimistic = optimisticSession
    applyStatusMutation(base => withDefaultAgySelection(base, trimmedModel, trimmedEffort)!, { error: undefined })
    if (snap.sessionId === sessionId) setOptimisticEngine(sessionId, AGY_PROVIDER_ID, trimmedModel, trimmedEffort)
    try {
      const ok = await postSessionEngine(lifetime.signal, {
        sessionId, engine: AGY_PROVIDER_ID, model: trimmedModel,
        ...(trimmedEffort ? { reasoningEffort: trimmedEffort } : {}),
      })
      if (!ok) throw new Error('session-engine rejected')
      if (!committedStatus && !lifetime.signal.aborted) void refreshStatus()
      return true
    } catch {
      if (!lifetime.signal.aborted && seq === modelSelectSeq) {
        committedStatus = prevCommitted
        const restored = prevCommitted ? applyOptimisticConfigStatus(prevCommitted) : prevStatus
        optimisticSession = prevOptimistic
        patch({ status: restored, ...(restored ? statusFlags(restored) : {}), error: 'engine.switchFailed' })
        rebindDirectory?.()
      }
      return false
    }
  }

  function patchThemeConfig(themeConfig: AgyStatusResponse['themeConfig']) {
    if (!lifetime.signal.aborted) applyStatusMutation(base => ({ ...base, themeConfig }))
  }

  return {
    getSnapshot: state.getSnapshot, subscribe: state.subscribe,
    refreshStatus, patchAuthStatus, patchThemeConfig, fetchSessionCordis, updateSessionCordis, updateConfig, switchEngine, selectAgyModel,
  }
}

export type EngineStore = ReturnType<typeof createEngineStore>
