/** Single owner of status, main-session projections, session Cordis toggles, config writes, and engine switches. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { AGY_PROJECTION_KEY, AGY_PROVIDER_ID, API_SESSION_ENGINE_PATH } from '../../../shared/constants.js'
export { API_SESSION_ENGINE_PATH }
import type {
  AgyAuthStatus, AgyConfigSnapshot, AgyRuntimeProjectionView, AgyStatusResponse, ModelRouteRef,
  UpdateAgyConfigRequest,
} from '../../../shared/contracts.js'
import type { RuntimeFamily } from '../../../shared/family.js'
import { createState } from '../../state.js'
import { createMutationQueue } from './mutation-queue.js'
import { mainSessionId, mainSessionRetention, type projectedFamily } from './session.js'
import {
  applySelectionToStatus, buildRollbackPatch, buildSessionSyncPatch, clearDocumentRootAttributes,
  createInitialEngineSnapshot,
  fetchCordisOption, fetchStatusPayload, mergeConfigIntoStatus, postConfigBatch, postCordisOption,
  postSessionEngine, reconcileOptimisticAfterReply, resolveLockedTargetSession, safeDirectoryFor,
  selectionFor, statusFlags, syncDocumentRootAttributes, withDefaultAgySelection,
  type EngineSnapshot, type OptimisticSessionEngine, type OverlaySnapshot, type SessionEngineReply,
} from './store-helpers.js'
import { handoffResetPatch } from './handoff.js'
import { engineSessionView } from './view.js'
import { createBlankEngineCarry, type BlankEngineCarry } from './blank-engine-carry.js'
import { createStorePromptGate } from './prompt-gate.js'
export type { EngineSnapshot }

export function createEngineStore(ctx: Context) {
  const state = createState<EngineSnapshot>(createInitialEngineSnapshot())
  const lifetime = new AbortController()
  let sessions: Context['sessions'] | undefined
  let models: Context['modelDirectories'] | undefined
  let workspace: Pick<Context, 'uiWorkspace' | 'workspaces'> | undefined
  let statusRequest: Promise<AgyStatusResponse | undefined> | undefined
  let rebindDirectory: (() => void) | undefined
  let rawProjectionSnapshot: unknown
  let optimisticSession: OptimisticSessionEngine | undefined
  // One POST at a time per session: switchEngine and selectAgyModel share it.
  const mutations = createMutationQueue()
  let activeCarry: BlankEngineCarry | undefined
  const promptGate = createStorePromptGate(() => activeCarry, mutations, lifetime.signal)
  // One in-flight switch per session: a second click is a no-op, never a mirrored POST.
  const switchesInFlight = new Set<SessionId>()
  let committedStatus: AgyStatusResponse | undefined
  let inFlightConfigPatch: Partial<AgyConfigSnapshot> = {}
  let pendingConfigPatch: Partial<AgyConfigSnapshot> = {}
  let pendingWaiters: Array<(ok: boolean) => void> = []
  let configFlush: Promise<void> | undefined
  const patch = (next: Partial<EngineSnapshot>) => {
    const prev = state.getSnapshot()
    const changed = Object.keys(next).some((key) => !Object.is(prev[key as keyof EngineSnapshot], next[key as keyof EngineSnapshot]))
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
        // Every status snapshot is the whole durable truth: sessions that were
        // deleted or reclassified must leave the set, so replace instead of merge.
        const prevCordisDefault = state.getSnapshot().status?.cordisDefaultEnabled
        const agySessionIds = new Set<string>(status.agySessionIds ?? [])
        committedStatus = status
        const resolvedStatus = applyOptimisticConfigStatus(status)
        patch({ status: resolvedStatus, statusFailed: false, agySessionIds, ...statusFlags(resolvedStatus) })
        rebindDirectory?.()
        const snap = state.getSnapshot()
        if (prevCordisDefault !== undefined && prevCordisDefault !== resolvedStatus.cordisDefaultEnabled && snap.sessionId && !snap.runtime?.locked && snap.family === 'agy-acp' && resolvedStatus.submodules?.bridgePluginEnabled) void fetchSessionCordis(snap.sessionId)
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

  async function updateConfig(changes: UpdateAgyConfigRequest): Promise<boolean> {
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
      const carry = activeCarry = createBlankEngineCarry(
        (sessionId) => switchEngine(sessionId).catch(() => {}),
        () => { rebindDirectory?.() },
        promptGate.notify,
      )
      let unwatch: (() => void) | undefined
      let unwatchDir: (() => void) | undefined
      let binding: ReturnType<typeof service.binding> | undefined
      let syncCurrent: (() => void) | undefined
      const clearDir = () => {
        unwatchDir?.()
        unwatchDir = undefined
      }
      const refresh = () => {
        const list = service.list.getSnapshot()
        patch({ sessionList: list })
        const id = mainSessionRetention(list)
        // Hold the current theme until uiWorkspace releases the old main-view retain.
        // Between two sessions nothing owns the composer chrome, so the previous
        // session's family must not keep hiding or showing the next one's seat.
        if (id === null) {
          carry.clear(); unwatch?.(); unwatch = undefined; clearDir(); binding = undefined
          syncCurrent = undefined; rawProjectionSnapshot = undefined; optimisticSession = undefined
          patch(handoffResetPatch()); return
        }
        const next = id ? service.binding(id) : undefined
        if (binding === next) return
        unwatch?.()
        clearDir()
        binding = next
        syncCurrent = undefined
        if (!next) {
          rawProjectionSnapshot = undefined
          optimisticSession = undefined
          patch({ ...handoffResetPatch(), handoff: false })
          return
        }
        carry.remember(state.getSnapshot(), next.sessionId, list.byId[next.sessionId]?.blank === true, switchesInFlight.size)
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
            prevCordisSaving: prev.cordisSaving,
            lastProjectedCordis,
          })
          if (clearOptimistic) optimisticSession = undefined
          lastProjectedCordis = cordisEnabled
          patch(nextPatch)
          carry.decide(next.sessionId, rawRuntime, prev, switchesInFlight.size, nextPatch.family)
        }
        syncCurrent = () => { bindDir(); sync() }
        bindDir()
        const offProjection = projection.subscribe(sync)
        const offModel = model.subscribe(sync)
        unwatch = () => { offProjection(); offModel(); clearDir() }
        if (!state.getSnapshot().switching) patch({ error: undefined, errorSource: undefined })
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
        if (activeCarry === carry) activeCarry = undefined; carry.dispose()
        patch({ sessionList: undefined, sessionId: undefined, runtime: undefined, family: 'dsh', optimistic: undefined, sessionCordis: undefined, cordisSaving: false, cordisError: false })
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

  const captureOverlay = (sessionId: SessionId): OverlaySnapshot => {
    const snap = state.getSnapshot()
    return {
      sessionId, optimistic: optimisticSession,
      defaultAgySelection: (committedStatus ?? snap.status)?.defaultAgySelection,
      hadAgySessionId: snap.agySessionIds.has(String(sessionId)),
    }
  }

  /** Show the requested engine at once and remember everything a rollback needs. */
  function beginOverlay(
    sessionId: SessionId, family: RuntimeFamily, model?: string, reasoningEffort?: string,
  ): OverlaySnapshot {
    const previous = captureOverlay(sessionId)
    setOptimisticEngine(sessionId, family, model, reasoningEffort)
    patch({ switching: true, error: undefined, errorSource: undefined })
    return previous
  }

  /** Restore only this session's overlay delta without clobbering concurrent status writes. */
  function rollbackOverlay(previous: OverlaySnapshot, source: 'switch' | 'model') {
    optimisticSession = previous.optimistic
    const extra = buildRollbackPatch(previous, state.getSnapshot().agySessionIds, source)
    if (source === 'model') {
      applyStatusMutation(base => ({ ...base, defaultAgySelection: previous.defaultAgySelection ?? null }), extra)
    } else {
      patch(extra)
    }
    rebindDirectory?.()
  }

  /** Persist the host-confirmed selection so the view never trusts the request. */
  function commitSelection(sessionId: SessionId, family: RuntimeFamily, reply: SessionEngineReply, requested: ModelRouteRef) {
    const rawRuntime = state.getSnapshot().sessionId === sessionId
      ? (rawProjectionSnapshot as AgyRuntimeProjectionView | undefined)
      : undefined
    const { model, reasoningEffort, nextOptimistic } = reconcileOptimisticAfterReply(
      optimisticSession, sessionId, family, reply, requested, rawRuntime,
    )
    optimisticSession = nextOptimistic
    applyStatusMutation(base => applySelectionToStatus(base, family, requested, model, reasoningEffort))
    rebindDirectory?.()
  }

  function switchEngine(sessionId: SessionId) {
    // A double click must not queue a mirrored switch behind the first one.
    if (switchesInFlight.has(sessionId)) return Promise.resolve()
    switchesInFlight.add(sessionId)
    return mutations.run(sessionId, () => performSwitch(sessionId)).finally(() => { switchesInFlight.delete(sessionId) })
  }
  function setOptimisticEngine(sessionId: SessionId, family: RuntimeFamily, model?: string, reasoningEffort?: string) {
    optimisticSession = {
      sessionId,
      family,
      awaitingReply: true,
      ...(model ? { model } : {}),
      ...(family === AGY_PROVIDER_ID ? { reasoningEffort: reasoningEffort ?? null } : {}),
      baseProjectionRef: state.getSnapshot().sessionId === sessionId ? rawProjectionSnapshot : undefined,
    }
    rebindDirectory?.()
  }

  async function performSwitch(sessionId: SessionId): Promise<void> {
    const snap = state.getSnapshot()
    if (snap.switching || snap.sessionId !== sessionId || lifetime.signal.aborted) return
    const { runtime } = snap
    if (!runtime || !sessions) { patch({ error: 'engine.unavailable', errorSource: 'switch' }); return }
    const service = sessions
    const currentDir = safeDirectoryFor(models, sessionId)
    const [latestStatus] = await Promise.all([
      refreshStatus(),
      snap.family === AGY_PROVIDER_ID && !currentDir?.store?.getSnapshot?.().groups?.length && typeof currentDir?.load === 'function'
        ? currentDir.load().catch(() => undefined)
        : Promise.resolve(undefined),
    ])
    if (lifetime.signal.aborted || sessions !== service) return
    const current = state.getSnapshot()
    if (mainSessionId(service.list.getSnapshot()) !== sessionId
      || current.family !== snap.family || current.runtime?.locked !== runtime.locked) {
      patch({ error: 'engine.navigationChanged', errorSource: 'switch' })
      return
    }
    const targetEngine: RuntimeFamily = snap.family === AGY_PROVIDER_ID ? 'dsh' : AGY_PROVIDER_ID
    const selection = selectionFor(latestStatus ?? current.status, snap.family, currentDir?.store?.getSnapshot?.().groups)
    if (!selection) { patch({ error: 'engine.noModel', errorSource: 'switch' }); return }
    let target = sessionId
    if (runtime.locked) {
      // A workspace that vanishes mid-switch is a failed switch, never a silent no-op.
      const nav = await resolveLockedTargetSession(workspace, service, sessionId, lifetime.signal)
        .catch(() => undefined)
      if (!nav) {
        if (!lifetime.signal.aborted) patch({ error: 'engine.switchFailed', errorSource: 'switch' })
        return
      }
      if (sessions !== service) return
      if (!nav.ok) { if (nav.error) patch({ error: nav.error, errorSource: 'switch' }); return }
      target = nav.target
    }
    // An AGY overlay carries model + effort; a DSH overlay carries the family only,
    // because the native projection keeps no locked model to confirm it against.
    const agy = targetEngine === AGY_PROVIDER_ID
    let previous = captureOverlay(target)
    try {
      previous = beginOverlay(target, targetEngine,
        agy ? selection.model : undefined, agy ? selection.reasoningEffort : undefined)
      // One atomic host transition: provider + model + effort travel together and
      // the DSH leg never runs a second directory.select afterwards.
      const reply = await postSessionEngine(lifetime.signal, {
        sessionId: target, engine: targetEngine, provider: selection.provider, model: selection.model,
        ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
      })
      if (lifetime.signal.aborted) return
      if (!reply.ok) { rollbackOverlay(previous, 'switch'); return }
      commitSelection(target, targetEngine, reply, selection)
      void refreshStatus()
    } catch {
      if (!lifetime.signal.aborted) rollbackOverlay(previous, 'switch')
    } finally {
      if (!lifetime.signal.aborted) patch({ switching: false })
    }
  }

  function selectAgyModel(sessionId: SessionId, model: string, reasoningEffort?: string) {
    return mutations.run(sessionId, () => performSelectAgyModel(sessionId, model, reasoningEffort))
  }

  async function performSelectAgyModel(
    sessionId: SessionId, model: string, reasoningEffort?: string,
  ): Promise<boolean> {
    const trimmedModel = model.trim()
    const trimmedEffort = typeof reasoningEffort === 'string' && reasoningEffort.trim() ? reasoningEffort.trim() : undefined
    const snap = state.getSnapshot()
    if (!trimmedModel || lifetime.signal.aborted || snap.switching) return false
    if (snap.sessionId === sessionId && snap.runtime?.locked && snap.runtime.strictSingleModelLock) return false
    const requested: ModelRouteRef = { provider: AGY_PROVIDER_ID, model: trimmedModel,
      ...(trimmedEffort ? { reasoningEffort: trimmedEffort } : {}) }
    let previous = captureOverlay(sessionId)
    try {
      // The picker must agree with the overlay immediately, before the POST lands.
      previous = beginOverlay(sessionId, AGY_PROVIDER_ID, trimmedModel, trimmedEffort)
      applyStatusMutation(
        base => withDefaultAgySelection(base, trimmedModel, trimmedEffort)!,
        { error: undefined, errorSource: undefined },
      )
      const reply = await postSessionEngine(lifetime.signal, { sessionId, engine: AGY_PROVIDER_ID, ...requested })
      if (lifetime.signal.aborted) return false
      if (!reply.ok) { rollbackOverlay(previous, 'model'); return false }
      commitSelection(sessionId, AGY_PROVIDER_ID, reply, requested)
      void refreshStatus()
      return true
    } catch {
      if (!lifetime.signal.aborted) rollbackOverlay(previous, 'model')
      return false
    } finally {
      if (!lifetime.signal.aborted) patch({ switching: false })
    }
  }

  return {
    getSnapshot: state.getSnapshot, subscribe: state.subscribe,
    viewOf: (sessionId?: SessionId) => engineSessionView(state.getSnapshot(), sessionId),
    refreshStatus, patchAuthStatus, fetchSessionCordis, updateSessionCordis, updateConfig, switchEngine, selectAgyModel, awaitSessionReady: promptGate.awaitSessionReady,
  }
}

export type EngineStore = ReturnType<typeof createEngineStore>
