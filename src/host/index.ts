import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-llm'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { AGY_PROVIDER_ID } from '../shared/constants.js'
import type { AgyPersistedModelSelection, AgyTelemetryProjectionState } from '../shared/contracts.js'
import { closeAllActiveAcpLinks } from './acp/agent-link.js'
import { AgyAuthManager } from './acp/auth-manager.js'
import { AgyProcessPool } from './acp/process-pool.js'
import { AcpSessionStore } from './acp/session-store.js'
import { TurnBridgeManager } from './acp/turn-bridge.js'
import { AgyAcpLlmAdapter } from './adapter/llm-adapter.js'
import { installAntigravityPreStepFilter } from './adapter/pre-step-filter.js'
import { installAntigravityTrajectoryPromptFilter } from './adapter/trajectory-prompt.js'
import {
  getSessionDesiredAcpMode,
  installAcpCommandBridge,
} from './commands/acp-command-bridge.js'
import { Config, type AgyAcpPluginConfig } from './config.js'
import {
  createAgyRuntimeProjectionDefinition,
  type AgyRuntimeProjectionState,
} from './gate/projection.js'
import { FamilyDefaultTracker, installRpcModelGate } from './gate/rpc-gate.js'
import { installExecutionBackstopGate } from './gate/step-gate.js'
import { McpBridge } from './mcp/mcp-bridge.js'
import { registerAgyWebRoutes } from './routes/api.js'
import { getOptionalService } from './service-lookup.js'
import { clearSubmoduleSessionState } from './submodules/registry.js'
import {
  clearLiveAgyTelemetry,
  createAgyTelemetryProjectionDefinition,
} from './telemetry/projection.js'
import { McpToolCatalog } from './tools/mcp-catalog.js'
import { installAcpProxyToolRegistry } from './tools/proxy-registry.js'
import { AgyBrainReader } from './workbench/brain-reader.js'

export { Config }
export const name = 'agy-acp'
export const inject = ['llm', 'agents', 'sessionProjections'] as const

function parsePersistedSelection(raw: unknown): AgyPersistedModelSelection | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const obj = parsed as Record<string, unknown>
    if (typeof obj.provider !== 'string' || !obj.provider.trim()) return null
    if (typeof obj.model !== 'string' || !obj.model.trim()) return null
    const effort = typeof obj.reasoningEffort === 'string' && obj.reasoningEffort.trim()
      ? obj.reasoningEffort.trim()
      : undefined
    return {
      provider: obj.provider.trim(),
      model: obj.model.trim(),
      ...(effort ? { reasoningEffort: effort } : {}),
    }
  } catch {
    return null
  }
}

export function apply(ctx: Context, config: AgyAcpPluginConfig): void {
  const sessionStore = new AcpSessionStore(ctx)
  const turnBridge = new TurnBridgeManager()
  const brainReader = new AgyBrainReader(sessionStore)

  let persistQueue: Promise<void> = Promise.resolve()
  const defaultsTracker = new FamilyDefaultTracker({
    initialDsh: parsePersistedSelection(config.lastDshSelection?.get?.()),
    initialAgy: parsePersistedSelection(config.lastAgySelection?.get?.()),
    persistSelection: (family, selection) => {
      const json = JSON.stringify(selection)
      const configKey = family === 'agy' ? 'lastAgySelection' : 'lastDshSelection'
      if (family === 'agy') config.lastAgySelection?.set?.(json)
      else config.lastDshSelection?.set?.(json)

      const editor = getOptionalService<{
        edit(entry: unknown, fn: (c: Record<string, unknown>) => Record<string, unknown>): Promise<void>
      }>(ctx, 'configEditor')
      const entry = ctx.fiber?.entry
      if (editor && entry !== undefined) {
        persistQueue = persistQueue
          .then(() => editor.edit(entry, (current) => ({ ...current, [configKey]: json })))
          .catch(() => {})
      }
    },
  })

  const mcpBridge = new McpBridge({
    log: (msg) => ctx.logger.debug(msg),
  })
  const mcpCatalog = new McpToolCatalog(ctx, config)

  const pool = new AgyProcessPool(
    ctx,
    () => config.agyBin,
    () => {
      ctx.emit('llm/models-updated', AGY_PROVIDER_ID)
    },
  )

  const authManager = new AgyAuthManager({
    getAgyBin: () => config.agyBin,
    getRemark: () => config.accountRemark?.get?.() ?? '',
    getPersistedEmail: () => config.accountEmail?.get?.() ?? '',
    persistEmail: (email) => {
      config.accountEmail?.set?.(email)
      const editor = getOptionalService<{
        edit(entry: unknown, fn: (c: Record<string, unknown>) => Record<string, unknown>): Promise<void>
      }>(ctx, 'configEditor')
      const entry = ctx.fiber?.entry
      if (editor && entry !== undefined) {
        void editor.edit(entry, (current) => ({ ...current, accountEmail: email })).catch(() => {})
      }
    },
    pool,
    logger: ctx.logger,
    recyclePool: async () => {
      await closeAllActiveAcpLinks()
      ctx.emit('llm/models-updated', AGY_PROVIDER_ID)
    },
  })

  // Warm binary probe & model discovery asynchronously without blocking Fiber activation.
  void pool.probeBinary().then((info) => {
    if (info.installed) {
      return pool.discoverModels(process.cwd()).catch(() => {})
    }
    return undefined
  })

  const gateDisposers: Array<() => void> = []
  const observedAgySessions = new Set<string>()
  let disposed = false
  let projectionHandle: ProjectionHandle<AgyRuntimeProjectionState> | undefined
  let telemetryProjectionHandle: ProjectionHandle<AgyTelemetryProjectionState> | undefined

  const listAgySessionIds = (): string[] => {
    const ids = new Set<string>(sessionStore.listSessionIds())
    for (const id of observedAgySessions) ids.add(id)
    return [...ids]
  }

  const isSessionLocked = (sessionId: string): boolean => {
    if (!projectionHandle) return false
    const agentsSvc = getOptionalService<{ get?(id: unknown): Agent | undefined }>(ctx, 'agents')
    const agent = agentsSvc?.get?.(sessionId)
    if (!agent) return false
    const state = projectionHandle.stateOf(agent.session)
    return Boolean(state.locked || state.turnStarted)
  }

  const adapter = new AgyAcpLlmAdapter(ctx, pool, sessionStore, turnBridge, {
    mcpBridge,
    mcpCatalog,
    config,
    brainReader,
  })
  ctx.effect(() => ctx.llm.registerAdapter([AGY_PROVIDER_ID], adapter), 'dsh-agy-acp: llm adapter')
  ctx.effect(() => installAcpProxyToolRegistry(ctx, turnBridge, isSessionLocked), 'dsh-agy-acp: proxy tool registry')
  ctx.effect(
    () => installAntigravityTrajectoryPromptFilter(ctx, config, mcpCatalog),
    'dsh-agy-acp: trajectory prompt filter',
  )
  ctx.effect(
    () => installAntigravityPreStepFilter(ctx, config),
    'dsh-agy-acp: pre-step decontamination filter',
  )
  ctx.effect(
    () => installAcpCommandBridge({
      ctx,
      config,
      pool,
      sessionStore,
      getRuntimeProjectionHandle: () => projectionHandle,
      observedAgySessions,
    }),
    'dsh-agy-acp: acp slash command & skill bridge',
  )

  const injectOptional = (service: string, mount: (scopedCtx: Context) => void): void => {
    const scope = (ctx.inject as unknown as (deps: string[], fn: (c: Context) => void) => { dispose?: () => void })(
      [service],
      (scopedCtx) => {
        if (!disposed) mount(scopedCtx)
      },
    )
    if (scope?.dispose) {
      gateDisposers.push(() => void scope.dispose?.())
    }
  }

  injectOptional('agentDefaultModel', (scopedCtx) => {
    const defaultModelSvc = getOptionalService<{
      currentSelection(): { provider: string; model: string; reasoningEffort?: unknown }
    }>(scopedCtx, 'agentDefaultModel')
    defaultsTracker.record(defaultModelSvc?.currentSelection())
  })
  injectOptional('storageDomain', (scopedCtx) => {
    void sessionStore.init(scopedCtx)
  })
  injectOptional('webServer', (scopedCtx) => {
    scopedCtx.effect(
      () => registerAgyWebRoutes({
        ctx: scopedCtx,
        config,
        pool,
        defaultsTracker,
        authManager,
        sessionStore,
        brainReader,
        getTelemetryProjectionHandle: () => telemetryProjectionHandle,
        getDesiredModeForSession: (sessionId) => {
          const agentsSvc = getOptionalService<{ get?(id: unknown): Agent | undefined }>(ctx, 'agents')
          return getSessionDesiredAcpMode(sessionId, agentsSvc?.get?.(sessionId), config)
        },
        isSessionLocked,
        listAgySessionIds,
      }),
      'dsh-agy-acp: web routes',
    )
  })

  // Clean up any active ACP turn when DSH turn stops, errors, or agent disposes.
  ctx.on('agent/turn-stopping', ({ agent }) => turnBridge.cancelSession(agent.id))
  ctx.on('agent/error', ({ agent }) => {
    void turnBridge.cancelSession(agent.id)
  })
  ctx.on('agent/disposed', ({ agent }) => {
    void turnBridge.cancelSession(agent.id)
    adapter.releaseSession(agent.id)
    clearSubmoduleSessionState(agent.id)
    clearLiveAgyTelemetry(agent.id)
    brainReader.clearSession(agent.id)
  })

  // Register Turn-1 projection + Gate 1 (even if sessionController mounts late) & Gate 2.
  const projectionDef = createAgyRuntimeProjectionDefinition(
    () => config.strictSingleModelLock,
    () => config.cordisDefaultEnabled?.get?.() ?? false,
    (sessionId) => {
      observedAgySessions.add(sessionId)
    },
  )

  const telemetryProjectionDef = createAgyTelemetryProjectionDefinition()

  ctx.effect(() => () => {
    disposed = true
    for (const d of gateDisposers.splice(0).reverse()) {
      try {
        d()
      } catch {
        // ignore gate teardown error
      }
    }
    if (projectionHandle) {
      const h = projectionHandle
      projectionHandle = undefined
      void h.dispose()
    }
    if (telemetryProjectionHandle) {
      const th = telemetryProjectionHandle
      telemetryProjectionHandle = undefined
      void th.dispose()
    }
    adapter.dispose()
    void mcpBridge.close()
    void authManager.dispose()
    void pool.dispose()
    void sessionStore.close()
  }, 'dsh-agy-acp: gates, pool and store teardown')

  void ctx.sessionProjections.register(projectionDef).then((handle) => {
    if (disposed) {
      void handle.dispose()
      return
    }
    projectionHandle = handle
    gateDisposers.push(installExecutionBackstopGate(ctx, handle, () => config.strictSingleModelLock))
    const injectScope = ctx.inject(['sessionController', 'agents'], (scopedCtx) => {
      if (disposed) return
      scopedCtx.effect(
        () => installRpcModelGate(scopedCtx, handle, () => config.strictSingleModelLock, defaultsTracker),
        'dsh-agy-acp: gate 1 rpc',
      )
    })
    gateDisposers.push(() => {
      void injectScope.dispose()
    })
  })

  void ctx.sessionProjections.register(telemetryProjectionDef).then((handle) => {
    if (disposed) {
      void handle.dispose()
      return
    }
    telemetryProjectionHandle = handle
  })
}
