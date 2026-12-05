/** Single owner of status, main-session projections, session Cordis toggles, config writes, and engine switches. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import {
  AGY_PROJECTION_KEY, AGY_PROVIDER_ID, API_CONFIG_PATH, API_SESSION_OPTIONS_PATH, API_STATUS_PATH,
} from '../../../shared/constants.js'
import type {
  AgyAuthStatus, AgyConfigSnapshot, AgyRuntimeProjectionView, AgyStatusResponse,
  ModelRouteRef, SessionOptionsResponse, UpdateAgyConfigRequest,
} from '../../../shared/contracts.js'
import type { RuntimeFamily } from '../../../shared/family.js'
import { createState } from '../../state.js'
import { mainSessionId, mainSessionRetention, projectedFamily } from './session.js'

type EngineError = 'engine.unavailable' | 'engine.noModel' | 'engine.noWorkspace'
  | 'engine.navigationChanged' | 'engine.switchFailed'

export interface EngineSnapshot {
  sessionId?: SessionId
  runtime?: AgyRuntimeProjectionView
  family: RuntimeFamily
  status?: AgyStatusResponse
  statusFailed?: boolean
  switching: boolean
  error?: EngineError
  sessionCordis?: { readonly sessionId: SessionId; readonly enabled: boolean }
  cordisSaving: boolean
  cordisError: boolean
  configSaving: boolean
  configError: boolean
  agySessionIds: ReadonlySet<string>
}

type ExtendedStatusFields = {
  readonly staticVisualMode?: boolean
  readonly heroTitle?: string
  readonly heroBadge?: string
}

function mergeConfigIntoStatus(
  status: AgyStatusResponse,
  patch: Partial<AgyConfigSnapshot> & ExtendedStatusFields,
): AgyStatusResponse {
  const prevExt = status as AgyStatusResponse & ExtendedStatusFields
  const accountRemark = patch.accountRemark ?? status.accountRemark
  const dshTheme = patch.dshTheme ?? patch.activeTheme ?? status.themeConfig.dshTheme ?? status.themeConfig.activeTheme ?? 'dsh-native'
  const agyTheme = patch.agyTheme ?? patch.agyAutoTheme ?? status.themeConfig.agyTheme ?? status.themeConfig.agyAutoTheme ?? 'gemini-optical'
  const merged: AgyStatusResponse & ExtendedStatusFields = {
    ...status,
    themeConfig: {
      dshTheme,
      agyTheme,
      activeTheme: dshTheme,
      agyAutoLink: true,
      agyAutoTheme: agyTheme,
      manualOverride: false,
    },
    soulMemoryEnabled: patch.soulMemoryEnabled ?? status.soulMemoryEnabled,
    cordisDefaultEnabled: patch.cordisDefaultEnabled ?? status.cordisDefaultEnabled,
    presentEnabled: patch.presentEnabled ?? status.presentEnabled,
    hideHeroPresetInAgy: patch.hideHeroPresetInAgy ?? status.hideHeroPresetInAgy,
    filterSidebarByEngine: patch.filterSidebarByEngine ?? status.filterSidebarByEngine,
    staticVisualMode: patch.staticVisualMode ?? prevExt.staticVisualMode ?? false,
    heroTitle: patch.heroTitle ?? prevExt.heroTitle ?? '',
    heroBadge: patch.heroBadge ?? prevExt.heroBadge ?? '',
    accountRemark,
    authStatus: status.authStatus ? { ...status.authStatus, remark: accountRemark } : status.authStatus,
  }
  return merged
}

export function createEngineStore(ctx: Context) {
  const state = createState<EngineSnapshot>({
    family: 'dsh',
    switching: false,
    cordisSaving: false,
    cordisError: false,
    configSaving: false,
    configError: false,
    agySessionIds: new Set<string>(),
  })
  const lifetime = new AbortController()
  let sessions: Context['sessions'] | undefined
  let models: Context['modelDirectories'] | undefined
  let workspace: Pick<Context, 'uiWorkspace' | 'workspaces'> | undefined
  let statusRequest: Promise<AgyStatusResponse | undefined> | undefined
  let rebindDirectory: (() => void) | undefined
  let committedStatus: AgyStatusResponse | undefined
  let inFlightConfigPatch: Partial<AgyConfigSnapshot> & ExtendedStatusFields = {}
  let pendingConfigPatch: Partial<AgyConfigSnapshot> & ExtendedStatusFields = {}
  let pendingWaiters: Array<(ok: boolean) => void> = []
  let configFlush: Promise<void> | undefined
  const patch = (next: Partial<EngineSnapshot>) => state.set({ ...state.getSnapshot(), ...next })
  const applyOptimisticConfigStatus = (base: AgyStatusResponse): AgyStatusResponse => {
    const combined = { ...inFlightConfigPatch, ...pendingConfigPatch }
    return Object.keys(combined).length > 0 ? mergeConfigIntoStatus(base, combined) : base
  }

  ctx.effect(() => {
    const root = typeof document === 'undefined' ? undefined : document.documentElement
    const syncRoot = () => {
      if (!root) return
      const snap = state.getSnapshot()
      root.setAttribute('data-agy-engine', snap.family)
      root.setAttribute('data-agy-hide-preset', String(snap.status?.hideHeroPresetInAgy ?? true))
      root.setAttribute('data-agy-filter-sidebar', String(snap.status?.filterSidebarByEngine ?? true))
      root.setAttribute('data-agy-static', String(Boolean((snap.status as ExtendedStatusFields | undefined)?.staticVisualMode)))
    }
    const unsubscribe = state.subscribe(syncRoot)
    syncRoot()
    void refreshStatus()
    return () => {
      unsubscribe()
      root?.removeAttribute('data-agy-engine')
      root?.removeAttribute('data-agy-hide-preset')
      root?.removeAttribute('data-agy-filter-sidebar')
      root?.removeAttribute('data-agy-static')
      lifetime.abort()
    }
  }, 'agy-acp: status request and root dataset sync')

  function refreshStatus() {
    return statusRequest ??= loadStatus().finally(() => { statusRequest = undefined })
  }

  async function loadStatus() {
    try {
      const response = await fetch(API_STATUS_PATH, { signal: lifetime.signal, credentials: 'same-origin' })
      if (!response.ok) throw new Error(`AGY status HTTP ${response.status}`)
      const status = await response.json() as AgyStatusResponse
      if (!lifetime.signal.aborted) {
        const mergedIds = new Set<string>(state.getSnapshot().agySessionIds)
        for (const id of status.agySessionIds ?? []) mergedIds.add(id)
        committedStatus = status
        patch({ status: applyOptimisticConfigStatus(status), statusFailed: false, agySessionIds: mergedIds })
      }
      return status
    } catch {
      if (!lifetime.signal.aborted) patch({ statusFailed: true })
    }
  }

  function patchAuthStatus(authStatus: AgyAuthStatus) {
    const base = committedStatus ?? state.getSnapshot().status
    if (!base || lifetime.signal.aborted) return
    committedStatus = { ...base, accountRemark: authStatus.remark ?? base.accountRemark, authStatus }
    patch({ status: applyOptimisticConfigStatus(committedStatus) })
  }

  async function fetchSessionCordis(sessionId: SessionId): Promise<boolean | undefined> {
    if (lifetime.signal.aborted) return undefined
    try {
      const response = await fetch(`${API_SESSION_OPTIONS_PATH}?sessionId=${encodeURIComponent(sessionId)}`, {
        signal: lifetime.signal, credentials: 'same-origin',
      })
      if (!response.ok) return undefined
      const data = await response.json() as SessionOptionsResponse
      if (lifetime.signal.aborted || state.getSnapshot().sessionId !== sessionId || state.getSnapshot().cordisSaving) return undefined
      if (typeof data.cordisEnabled === 'boolean') {
        patch({ sessionCordis: { sessionId, enabled: data.cordisEnabled }, cordisError: false })
        return data.cordisEnabled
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
      const response = await fetch(API_SESSION_OPTIONS_PATH, {
        method: 'POST', credentials: 'same-origin', signal: lifetime.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, cordisEnabled }),
      })
      if (!response.ok) throw new Error(`AGY session options HTTP ${response.status}`)
      const saved = await response.json() as SessionOptionsResponse
      if (!lifetime.signal.aborted && state.getSnapshot().sessionId === sessionId) {
        patch({
          sessionCordis: { sessionId, enabled: typeof saved.cordisEnabled === 'boolean' ? saved.cordisEnabled : cordisEnabled },
          cordisSaving: false, cordisError: false,
        })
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
    while (!lifetime.signal.aborted && Object.keys(pendingConfigPatch).length > 0) {
      const batch = pendingConfigPatch
      const batchWaiters = pendingWaiters
      pendingConfigPatch = {}
      pendingWaiters = []
      inFlightConfigPatch = batch
      const fallbackBase = committedStatus ?? state.getSnapshot().status
      try {
        const response = await fetch(API_CONFIG_PATH, {
          method: 'POST', credentials: 'same-origin', signal: lifetime.signal,
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(batch),
        })
        if (!response.ok) throw new Error(`AGY config HTTP ${response.status}`)
        const saved = await response.json() as Partial<AgyConfigSnapshot> & ExtendedStatusFields
        inFlightConfigPatch = {}
        if (!lifetime.signal.aborted) {
          const base = committedStatus ?? fallbackBase
          if (base) committedStatus = mergeConfigIntoStatus(base, saved)
          const hasMore = Object.keys(pendingConfigPatch).length > 0
          patch({
            ...(committedStatus ? { status: applyOptimisticConfigStatus(committedStatus) } : {}),
            configSaving: hasMore,
            configError: false,
          })
          const activeSession = state.getSnapshot().sessionId
          if (batch.cordisDefaultEnabled !== undefined && activeSession && !state.getSnapshot().runtime?.locked) {
            void fetchSessionCordis(activeSession)
          }
        }
        for (const resolve of batchWaiters) resolve(true)
      } catch {
        inFlightConfigPatch = {}
        if (!lifetime.signal.aborted) {
          const hasMore = Object.keys(pendingConfigPatch).length > 0
          const base = committedStatus ?? fallbackBase
          patch({
            ...(base ? { status: applyOptimisticConfigStatus(base) } : {}),
            configSaving: hasMore,
            configError: true,
          })
        }
        for (const resolve of batchWaiters) resolve(false)
      }
    }
    for (const resolve of pendingWaiters) resolve(false)
    pendingWaiters = []
    if (!lifetime.signal.aborted && state.getSnapshot().configSaving) {
      patch({ configSaving: false })
    }
  }

  async function updateConfig(changes: UpdateAgyConfigRequest & ExtendedStatusFields): Promise<boolean> {
    const snap = state.getSnapshot()
    const base = committedStatus ?? snap.status
    if (!base || lifetime.signal.aborted) return false
    committedStatus = base
    pendingConfigPatch = { ...pendingConfigPatch, ...changes }
    patch({
      status: applyOptimisticConfigStatus(committedStatus),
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
          patch({ sessionId: undefined, runtime: undefined, family: 'dsh', sessionCordis: undefined, cordisSaving: false, cordisError: false })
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
          const runtime = projection.getSnapshot() as AgyRuntimeProjectionView | undefined
          const modelSnap = model.getSnapshot() as Parameters<typeof projectedFamily>[1]
          const dirProvider = currentDir?.store?.getSnapshot?.().current?.provider
          const prev = state.getSnapshot()
          const nextFamily = projectedFamily(runtime, modelSnap, dirProvider)
          const nextPatch: Partial<EngineSnapshot> = {
            sessionId: next.sessionId,
            runtime,
            family: nextFamily,
          }
          if (runtime?.locked && runtime.family === 'agy-acp' && !prev.agySessionIds.has(String(next.sessionId))) {
            const updatedIds = new Set<string>(prev.agySessionIds)
            updatedIds.add(String(next.sessionId))
            nextPatch.agySessionIds = updatedIds
          }
          if (prev.sessionId !== next.sessionId) {
            nextPatch.sessionCordis = undefined
            nextPatch.cordisSaving = false
            nextPatch.cordisError = false
          } else if (runtime && lastProjectedCordis !== undefined && runtime.cordisEnabled !== lastProjectedCordis && !prev.cordisSaving) {
            nextPatch.sessionCordis = { sessionId: next.sessionId, enabled: runtime.cordisEnabled }
          }
          lastProjectedCordis = runtime?.cordisEnabled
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

  return {
    getSnapshot: state.getSnapshot, subscribe: state.subscribe,
    refreshStatus, patchAuthStatus, fetchSessionCordis, updateSessionCordis, updateConfig, switchEngine,
  }
}

export type EngineStore = ReturnType<typeof createEngineStore>

function safeDirectoryFor(models: Context['modelDirectories'] | undefined, sessionId: SessionId) {
  if (!models) return undefined
  try {
    return models.directoryFor(sessionId)
  } catch {
    return undefined
  }
}

function selectionFor(status: AgyStatusResponse | undefined, currentFamily: RuntimeFamily): ModelRouteRef | undefined {
  if (currentFamily === 'agy-acp') return status?.defaultDshSelection ?? undefined
  if (!status?.agyInstalled) return undefined
  const advertised = status.availableAgyModels[0]
  return status.defaultAgySelection ?? (advertised && {
    provider: AGY_PROVIDER_ID, model: advertised.id, reasoningEffort: advertised.defaultEffort,
  })
}
