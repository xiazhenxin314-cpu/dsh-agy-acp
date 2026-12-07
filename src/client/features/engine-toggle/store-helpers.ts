/**
 * Pure status-merge and per-family model-selection helpers for EngineStore.
 *
 * @module client/features/engine-toggle/store-helpers
 */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-session-controller/types'
import { AGY_PROVIDER_ID, API_CONFIG_PATH, API_SESSION_ENGINE_PATH, API_SESSION_OPTIONS_PATH, API_STATUS_PATH, type HeroAsciiCellSize, type HeroAsciiColorMode, type HeroAsciiLayout } from '../../../shared/constants.js'
import type {
  AgyConfigSnapshot, AgyRuntimeProjectionView, AgyStatusResponse, ModelRouteRef, SessionOptionsResponse,
} from '../../../shared/contracts.js'
import type { RuntimeFamily } from '../../../shared/family.js'
import { mainSessionId, projectedFamily } from './session.js'

export type EngineError = 'engine.unavailable' | 'engine.noModel' | 'engine.noWorkspace'
  | 'engine.navigationChanged' | 'engine.switchFailed'

export interface EngineSnapshot {
  sessionId?: SessionId
  runtime?: AgyRuntimeProjectionView
  family: RuntimeFamily
  /** Unconfirmed engine request shown above the projection until it agrees. */
  optimistic?: OptimisticSessionView
  status?: AgyStatusResponse
  statusFailed?: boolean
  switching: boolean
  error?: EngineError
  /** Which control owns the current error, so only one of them reports it. */
  errorSource?: 'switch' | 'model'
  sessionCordis?: { readonly sessionId: SessionId; readonly enabled: boolean }
  cordisSaving: boolean
  cordisError: boolean
  configSaving: boolean
  configError: boolean
  agySessionIds: ReadonlySet<string>
  sessionList?: Pick<SessionListState, 'byId' | 'projectionsBySession'>
  imageGenPluginEnabled: boolean
  telemetryPluginEnabled: boolean
  swarmPluginEnabled: boolean
  forwardWorkspaceInstructions: boolean
}

export interface OptimisticSessionEngine {
  readonly sessionId: SessionId
  readonly family: RuntimeFamily
  readonly model?: string
  readonly reasoningEffort?: string
  readonly baseProjectionRef?: unknown
}

/** The public, reference-free form of an optimistic overlay. */
export interface OptimisticSessionView {
  readonly sessionId: SessionId
  readonly family: RuntimeFamily
  readonly model?: string
  readonly reasoningEffort?: string
}

export function statusFlags(status?: AgyStatusResponse) {
  return {
    imageGenPluginEnabled: Boolean(status?.submodules?.imageGenPluginEnabled),
    telemetryPluginEnabled: Boolean(status?.submodules?.telemetryPluginEnabled),
    swarmPluginEnabled: Boolean(status?.submodules?.swarmPluginEnabled),
    forwardWorkspaceInstructions: Boolean(status?.forwardWorkspaceInstructions),
  }
}

export type ExtendedStatusFields = {
  readonly staticVisualMode?: boolean
  readonly heroAsciiEnabled?: boolean
  readonly heroAsciiLayout?: HeroAsciiLayout
  readonly heroAsciiColorMode?: HeroAsciiColorMode
  readonly heroAsciiCellSize?: HeroAsciiCellSize
  readonly heroTitle?: string
  readonly heroBadge?: string
}

export function mergeConfigIntoStatus(
  status: AgyStatusResponse,
  patch: Partial<AgyConfigSnapshot> & ExtendedStatusFields,
): AgyStatusResponse {
  const prevExt = status as AgyStatusResponse & ExtendedStatusFields
  const accountRemark = patch.accountRemark ?? status.accountRemark
  const hasThemePatch = patch.dshTheme !== undefined
    || patch.activeTheme !== undefined
    || patch.agyTheme !== undefined
    || patch.agyAutoTheme !== undefined
  const themeConfig = hasThemePatch
    ? {
        dshTheme: patch.dshTheme ?? patch.activeTheme ?? status.themeConfig.dshTheme ?? status.themeConfig.activeTheme ?? 'dsh-native',
        agyTheme: patch.agyTheme ?? patch.agyAutoTheme ?? status.themeConfig.agyTheme ?? status.themeConfig.agyAutoTheme ?? 'gemini-optical',
        activeTheme: patch.dshTheme ?? patch.activeTheme ?? status.themeConfig.dshTheme ?? status.themeConfig.activeTheme ?? 'dsh-native',
        agyAutoLink: true,
        agyAutoTheme: patch.agyTheme ?? patch.agyAutoTheme ?? status.themeConfig.agyTheme ?? status.themeConfig.agyAutoTheme ?? 'gemini-optical',
        manualOverride: false,
      }
    : status.themeConfig
  const merged: AgyStatusResponse & ExtendedStatusFields = {
    ...status,
    themeConfig,
    soulMemoryEnabled: patch.soulMemoryEnabled ?? status.soulMemoryEnabled,
    cordisDefaultEnabled: patch.cordisDefaultEnabled ?? status.cordisDefaultEnabled,
    presentEnabled: patch.presentEnabled ?? status.presentEnabled,
    forwardWorkspaceInstructions: patch.forwardWorkspaceInstructions ?? status.forwardWorkspaceInstructions ?? false,
    ...(patch.acpPermissionMode !== undefined || status.acpPermissionMode !== undefined
      ? { acpPermissionMode: patch.acpPermissionMode ?? status.acpPermissionMode }
      : {}),
    ...(patch.turboAutoApprove !== undefined || status.turboAutoApprove !== undefined
      ? { turboAutoApprove: patch.turboAutoApprove ?? status.turboAutoApprove }
      : {}),
    hideHeroPresetInAgy: patch.hideHeroPresetInAgy ?? status.hideHeroPresetInAgy,
    filterSidebarByEngine: patch.filterSidebarByEngine ?? status.filterSidebarByEngine,
    staticVisualMode: patch.staticVisualMode ?? prevExt.staticVisualMode ?? false,
    heroAsciiEnabled: patch.heroAsciiEnabled ?? prevExt.heroAsciiEnabled ?? true,
    heroAsciiLayout: patch.heroAsciiLayout ?? prevExt.heroAsciiLayout ?? 'twins-diagonal',
    heroAsciiColorMode: patch.heroAsciiColorMode ?? prevExt.heroAsciiColorMode ?? 'mono-tint',
    heroAsciiCellSize: patch.heroAsciiCellSize ?? prevExt.heroAsciiCellSize ?? 10,
    heroTitle: patch.heroTitle ?? prevExt.heroTitle ?? '',
    heroBadge: patch.heroBadge ?? prevExt.heroBadge ?? '',
    accountRemark,
    authStatus: status.authStatus ? { ...status.authStatus, remark: accountRemark } : status.authStatus,
  }
  return merged
}

export function safeDirectoryFor(models: Context['modelDirectories'] | undefined, sessionId: SessionId) {
  if (!models) return undefined
  try {
    return models.directoryFor(sessionId)
  } catch {
    return undefined
  }
}

export function selectionFor(
  status: AgyStatusResponse | undefined,
  currentFamily: RuntimeFamily,
  groups?: readonly ModelProviderGroup[],
): ModelRouteRef | undefined {
  if (currentFamily === 'agy-acp') {
    const remembered = status?.defaultDshSelection ?? undefined
    const dshGroups = (groups ?? []).filter(group => group.id !== AGY_PROVIDER_ID && group.models.length > 0)
    if (dshGroups.length === 0) return remembered
    if (remembered) {
      const group = dshGroups.find(item => item.id === remembered.provider)
      const modelEntry = group?.models.find(item => item.id === remembered.model)
      if (group && modelEntry) {
        const efforts = modelEntry.reasoning?.efforts ?? []
        const effortValid = Boolean(remembered.reasoningEffort && efforts.some(e => e.id === remembered.reasoningEffort))
        const reasoningEffort = efforts.length > 0
          ? (effortValid ? remembered.reasoningEffort : modelEntry.reasoning?.defaultEffort)
          : undefined
        return {
          provider: group.id,
          model: modelEntry.id,
          ...(reasoningEffort ? { reasoningEffort } : {}),
        }
      }
    }
    const fallbackGroup = dshGroups[0]!
    const fallbackModel = fallbackGroup.models[0]!
    const fallbackEffort = fallbackModel.reasoning?.defaultEffort
    return {
      provider: fallbackGroup.id,
      model: fallbackModel.id,
      ...(fallbackEffort ? { reasoningEffort: fallbackEffort } : {}),
    }
  }

  if (!status?.agyInstalled) return undefined
  const liveModels = status.availableAgyModels ?? []
  if (liveModels.length === 0) return undefined
  const remembered = status.defaultAgySelection
  const matched = remembered ? liveModels.find(entry => entry.id === remembered.model) : undefined
  if (matched) {
    const effortValid = Boolean(
      remembered?.reasoningEffort && matched.efforts.some(effort => effort.id === remembered.reasoningEffort),
    )
    const reasoningEffort = effortValid ? remembered?.reasoningEffort : matched.defaultEffort
    return {
      provider: AGY_PROVIDER_ID,
      model: matched.id,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    }
  }
  const fallback = liveModels[0]!
  return {
    provider: AGY_PROVIDER_ID,
    model: fallback.id,
    ...(fallback.defaultEffort ? { reasoningEffort: fallback.defaultEffort } : {}),
  }
}

export function withDefaultAgySelection(
  status: AgyStatusResponse | undefined,
  model: string,
  reasoningEffort?: string,
): AgyStatusResponse | undefined {
  if (!status) return status
  const defaultAgySelection: ModelRouteRef = {
    provider: AGY_PROVIDER_ID,
    model,
    ...(reasoningEffort ? { reasoningEffort } : {}),
  }
  return { ...status, defaultAgySelection }
}

export function applyOptimisticRuntime(
  rawRuntime: AgyRuntimeProjectionView | undefined,
  modelSnap: Parameters<typeof projectedFamily>[1],
  dirProvider: string | undefined,
  sessionId: SessionId,
  optimistic: OptimisticSessionEngine | undefined,
): {
  runtime: AgyRuntimeProjectionView | undefined
  family: RuntimeFamily
  clearOptimistic: boolean
} {
  if (!optimistic || optimistic.sessionId !== sessionId) {
    return {
      runtime: rawRuntime,
      family: projectedFamily(rawRuntime, modelSnap, dirProvider),
      clearOptimistic: false,
    }
  }
  const projectionChanged = rawRuntime !== optimistic.baseProjectionRef
  if (projectionChanged && rawRuntime?.locked && (rawRuntime.family !== optimistic.family || rawRuntime.strictSingleModelLock)) {
    return {
      runtime: rawRuntime,
      family: projectedFamily(rawRuntime, modelSnap, dirProvider),
      clearOptimistic: true,
    }
  }
  if (
    projectionChanged
    && rawRuntime?.family === optimistic.family
    && (!optimistic.model || rawRuntime.lockedModel === optimistic.model)
    && (!optimistic.reasoningEffort || rawRuntime.reasoningEffort === optimistic.reasoningEffort)
  ) {
    return {
      runtime: rawRuntime,
      family: projectedFamily(rawRuntime, modelSnap, dirProvider),
      clearOptimistic: true,
    }
  }
  const isAgy = optimistic.family === AGY_PROVIDER_ID
  const nextRuntime: AgyRuntimeProjectionView = rawRuntime
    ? {
        ...rawRuntime,
        family: optimistic.family,
        lockedProvider: isAgy ? AGY_PROVIDER_ID : rawRuntime.lockedProvider,
        lockedModel: isAgy ? (optimistic.model ?? rawRuntime.lockedModel) : rawRuntime.lockedModel,
        ...(isAgy && optimistic.reasoningEffort !== undefined ? { reasoningEffort: optimistic.reasoningEffort } : {}),
      }
    : {
        locked: false,
        family: optimistic.family,
        lockedProvider: isAgy ? AGY_PROVIDER_ID : null,
        lockedModel: isAgy ? (optimistic.model ?? null) : null,
        ...(isAgy && optimistic.reasoningEffort !== undefined ? { reasoningEffort: optimistic.reasoningEffort } : {}),
        strictSingleModelLock: false,
        cordisEnabled: false,
      }
  return {
    runtime: nextRuntime,
    family: optimistic.family,
    clearOptimistic: false,
  }
}

/** Authoritative outcome of one `/session-engine` POST. */
export interface SessionEngineReply {
  readonly ok: boolean
  readonly status: number
  readonly model?: string
  readonly reasoningEffort?: string
}

interface SessionEngineReplyBody {
  readonly model?: unknown
  readonly reasoningEffort?: unknown
}

export async function postSessionEngine(
  signal: AbortSignal,
  payload: {
    readonly sessionId: SessionId
    readonly engine: RuntimeFamily
    readonly provider?: string
    readonly model?: string
    readonly reasoningEffort?: string
  },
): Promise<SessionEngineReply> {
  const response = await fetch(API_SESSION_ENGINE_PATH, {
    method: 'POST',
    credentials: 'same-origin',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId: payload.sessionId,
      engine: payload.engine,
      ...(payload.provider ? { provider: payload.provider } : {}),
      ...(payload.model ? { model: payload.model } : {}),
      ...(payload.reasoningEffort ? { reasoningEffort: payload.reasoningEffort } : {}),
    }),
  })
  if (!response.ok) return { ok: false, status: response.status }
  // The host answers the committed selection; never assume the request values.
  const body = await response.json().catch(() => undefined) as SessionEngineReplyBody | undefined
  return {
    ok: true,
    status: response.status,
    ...(typeof body?.model === 'string' && body.model ? { model: body.model } : {}),
    ...(typeof body?.reasoningEffort === 'string' && body.reasoningEffort ? { reasoningEffort: body.reasoningEffort } : {}),
  }
}

export async function fetchStatusPayload(signal: AbortSignal): Promise<AgyStatusResponse> {
  const response = await fetch(API_STATUS_PATH, { signal, credentials: 'same-origin' })
  if (!response.ok) throw new Error(`AGY status HTTP ${response.status}`)
  return response.json() as Promise<AgyStatusResponse>
}

export async function fetchCordisOption(signal: AbortSignal, sessionId: SessionId): Promise<boolean | undefined> {
  const response = await fetch(`${API_SESSION_OPTIONS_PATH}?sessionId=${encodeURIComponent(sessionId)}`, {
    signal, credentials: 'same-origin',
  })
  if (!response.ok) return undefined
  const data = await response.json() as SessionOptionsResponse
  return typeof data.cordisEnabled === 'boolean' ? data.cordisEnabled : undefined
}

export async function postCordisOption(signal: AbortSignal, sessionId: SessionId, cordisEnabled: boolean): Promise<boolean> {
  const response = await fetch(API_SESSION_OPTIONS_PATH, {
    method: 'POST', credentials: 'same-origin', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, cordisEnabled }),
  })
  if (!response.ok) throw new Error(`AGY session options HTTP ${response.status}`)
  const saved = await response.json() as SessionOptionsResponse
  return typeof saved.cordisEnabled === 'boolean' ? saved.cordisEnabled : cordisEnabled
}

export function syncDocumentRootAttributes(
  root: HTMLElement | undefined,
  family: RuntimeFamily,
  status: AgyStatusResponse | undefined,
): void {
  if (!root) return
  const setAttr = (name: string, value: string) => {
    if (root.getAttribute(name) !== value) root.setAttribute(name, value)
  }
  setAttr('data-agy-engine', family)
  setAttr('data-agy-hide-preset', String(status?.hideHeroPresetInAgy ?? true))
  setAttr('data-agy-filter-sidebar', String(status?.filterSidebarByEngine ?? false))
  setAttr('data-agy-static', String(Boolean((status as ExtendedStatusFields | undefined)?.staticVisualMode)))
}

export function clearDocumentRootAttributes(root: HTMLElement | undefined): void {
  if (!root) return
  root.removeAttribute('data-agy-engine')
  root.removeAttribute('data-agy-hide-preset')
  root.removeAttribute('data-agy-filter-sidebar')
  root.removeAttribute('data-agy-static')
}

export async function postConfigBatch(signal: AbortSignal, batch: Record<string, unknown>) {
  const response = await fetch(API_CONFIG_PATH, {
    method: 'POST', credentials: 'same-origin', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(batch),
  })
  if (!response.ok) throw new Error(`AGY config HTTP ${response.status}`)
  return response.json() as Promise<Partial<AgyConfigSnapshot> & ExtendedStatusFields>
}

export async function resolveLockedTargetSession(
  workspace: Pick<Context, 'uiWorkspace' | 'workspaces'> | undefined,
  service: Context['sessions'],
  sessionId: SessionId,
  signal: AbortSignal,
): Promise<{ ok: true; target: SessionId } | { ok: false; error?: 'engine.noWorkspace' | 'engine.navigationChanged' }> {
  if (!workspace) return { ok: false, error: 'engine.noWorkspace' }
  const items = workspace.workspaces.list.getSnapshot().items
  const workspaceId = items.find(item => item.sessionIds.includes(sessionId))?.workspaceId ?? items[0]?.workspaceId
  if (!workspaceId) return { ok: false, error: 'engine.noWorkspace' }
  // startSession returns void. In alpha.3 both methods join the same in-flight
  // blank creation for this Workspace when called in the same synchronous turn.
  workspace.uiWorkspace.startSession(workspaceId)
  const target = await workspace.uiWorkspace.connectWorkspace(workspaceId)
  if (signal.aborted) return { ok: false }
  const list = service.list.getSnapshot()
  if (target === sessionId || mainSessionId(list) !== target || !list.byId[target]?.blank) {
    return { ok: false, error: 'engine.navigationChanged' }
  }
  return { ok: true, target }
}

export function buildSessionSyncPatch(params: {
  sessionId: SessionId
  rawRuntime: AgyRuntimeProjectionView | undefined
  modelSnap: Parameters<typeof projectedFamily>[1]
  dirProvider: string | undefined
  optimistic: OptimisticSessionEngine | undefined
  prevSessionId: SessionId | undefined
  prevCordisSaving: boolean
  lastProjectedCordis: boolean | undefined
}) {
  const resolved = applyOptimisticRuntime(
    params.rawRuntime,
    params.modelSnap,
    params.dirProvider,
    params.sessionId,
    params.optimistic,
  )
  const runtime = resolved.runtime
  // The overlay describes the optimistic session passed in, and store.ts drops
  // it as soon as the binding changes: no cross-session overlay is implied.
  const pending = params.optimistic && !resolved.clearOptimistic ? params.optimistic : undefined
  const nextPatch: {
    sessionId: SessionId
    runtime: AgyRuntimeProjectionView | undefined
    family: RuntimeFamily
    optimistic: OptimisticSessionView | undefined
    sessionCordis?: { readonly sessionId: SessionId; readonly enabled: boolean }
    cordisSaving?: boolean
    cordisError?: boolean
  } = {
    sessionId: params.sessionId,
    runtime,
    family: resolved.family,
    optimistic: pending
      ? {
          sessionId: pending.sessionId,
          family: pending.family,
          ...(pending.model ? { model: pending.model } : {}),
          ...(pending.reasoningEffort ? { reasoningEffort: pending.reasoningEffort } : {}),
        }
      : undefined,
  }
  if (params.prevSessionId !== params.sessionId) {
    nextPatch.sessionCordis = undefined
    nextPatch.cordisSaving = false
    nextPatch.cordisError = false
  } else if (runtime && params.lastProjectedCordis !== undefined && runtime.cordisEnabled !== params.lastProjectedCordis && !params.prevCordisSaving) {
    nextPatch.sessionCordis = { sessionId: params.sessionId, enabled: runtime.cordisEnabled }
  }
  return { nextPatch, clearOptimistic: resolved.clearOptimistic, cordisEnabled: runtime?.cordisEnabled }
}
