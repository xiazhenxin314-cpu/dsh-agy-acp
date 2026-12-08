import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-workspace'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type { AgyPersistedModelSelection, AgyTelemetryProjectionState } from '../shared/contracts.js'
import { closeAllActiveAcpLinks } from './acp/agent-link.js'
import { AgyAuthManager } from './acp/auth-manager.js'
import { AgyProcessPool } from './acp/process-pool.js'
import { AcpSessionStore } from './acp/session-store.js'
import {
  getSessionDesiredAcpMode,
  installAcpCommandBridge,
} from './commands/acp-command-bridge.js'
import { createAgyCommandDiscovery } from './commands/agy-command-discovery.js'
import { Config, type AgyAcpPluginConfig } from './config.js'
import { AcpAgentDriver } from './driver/acp-agent-driver.js'
import { installAcpAgentDriver } from './driver/session-controller.js'
import { changeEngine, sessionExists, stateWithTurn } from './gate/engine-control.js'
import {
  createAgyRuntimeProjectionDefinition,
  type AgyRuntimeProjectionState,
} from './gate/projection.js'
import { FamilyDefaultTracker } from './gate/family-defaults.js'
import { McpBridge } from './mcp/mcp-bridge.js'
import { registerAgyBinResolver } from './provider-state.js'
import { registerAgyWebRoutes } from './routes/api.js'
import { getOptionalService } from './service-lookup.js'
import { clearSubmoduleSessionState } from './submodules/registry.js'
import {
  clearLiveAgyTelemetry,
  createAgyTelemetryProjectionDefinition,
} from './telemetry/projection.js'
import { McpToolCatalog } from './tools/mcp-catalog.js'
import { AgyBrainReader } from './workbench/brain-reader.js'

export { Config }
export const name = 'agy-acp'
/**
 * Intentionally omits `'llm'`: Antigravity ACP runs as an independent ACP Client
 * via `AcpAgentDriver` and NEVER registers as a raw DSH `ctx.llm` model provider.
 */
export const inject = ['agents', 'sessionProjections', 'storageDomain', 'sessionController', 'workspaceRegistry', 'workingDirectory', 'systemPrompt'] as const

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

export async function apply(ctx: Context, config: AgyAcpPluginConfig): Promise<void> {
  const sessionStore = new AcpSessionStore(ctx)
  await sessionStore.init()
  ctx.effect(() => () => sessionStore.close(), 'dsh-agy-acp: durable session state')
  for (const agent of ctx.agents.list()) {
    await sessionStore.hydrateEngine(agent.session).catch(() => {
      ctx.logger.warn('dsh-agy-acp: existing session engine state was not hydrated')
    })
  }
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

  const pool = new AgyProcessPool(ctx, () => config.agyBin, () => {})
  ctx.effect(() => registerAgyBinResolver(() => config.agyBin), 'dsh-agy-acp: shared agyBin resolver')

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
    },
  })

  const disposers: Array<() => void | Promise<void>> = []
  const observedAgySessions = new Set<string>()
  let disposed = false

  const getDesiredModeForSession = (sessionId: string) => {
    const agentsSvc = getOptionalService<{ get?(id: unknown): Agent | undefined }>(ctx, 'agents')
    return getSessionDesiredAcpMode(sessionId, agentsSvc?.get?.(sessionId), config)
  }
  const commandDiscovery = createAgyCommandDiscovery({
    ctx,
    config,
    pool,
    sessionStore,
    observedAgySessions,
    getDesiredModeForSession,
  })

  // Warm binary probe, model discovery & auth cache asynchronously without blocking Fiber activation.
  void pool.probeBinary().then((info) => {
    if (disposed) return undefined
    if (info.installed) {
      void authManager.getStatus().catch(() => {})
      return pool.discoverModels(process.cwd()).then(
        () => commandDiscovery.captureBaseline(process.cwd()),
        () => undefined,
      )
    }
    return undefined
  })
  let projectionHandle: ProjectionHandle<AgyRuntimeProjectionState> | undefined
  let telemetryProjectionHandle: ProjectionHandle<AgyTelemetryProjectionState> | undefined

  const listAgySessionIds = (): string[] => sessionStore.listAgyEngineIds()

  const isSessionLocked = (sessionId: string): boolean => {
    const agentsSvc = getOptionalService<{ get?(id: unknown): Agent | undefined }>(ctx, 'agents')
    const agent = agentsSvc?.get?.(sessionId)
    if (!agent) return true
    try { return stateWithTurn(ctx, sessionStore, agent).turnStarted } catch { return true }
  }

  const driver = new AcpAgentDriver({
    ctx,
    pool,
    sessionStore,
    mcpBridge,
    mcpCatalog,
    config,
    brainReader,
    defaultsTracker,
    assertCanRun: (agent) => {
      if (agent.session.header.origin === 'subagent' || ctx.workspaceRegistry.archivedSessionIds.includes(agent.id)) {
        throw new Error('This session is not eligible for a standalone ACP turn.')
      }
    },
  })
  for (const agent of ctx.agents.list()) driver.watchAgent(agent)
  ctx.on('agent/created', async ({ agent }) => {
    driver.watchAgent(agent)
    await sessionStore.hydrateEngine(agent.session).catch(() => {
      ctx.logger.warn('dsh-agy-acp: a newly created session engine state was not hydrated')
    })
  })
  // Backstop for native wakeups (including wakes that were already queued when we mounted).
  ctx.on('agent/pre-step', async ({ agent, modelSelection }, next) => {
    try {
      const route = stateWithTurn(ctx, sessionStore, agent)
      if (route.family !== 'dsh' || modelSelection.provider === 'agy-acp' || sessionStore.isChanging(agent.id)) {
        return { kind: 'reject' }
      }
      const previous = sessionStore.readEngine(agent.id)
      if (config.strictSingleModelLock && previous?.turnStarted && (
        previous.provider !== modelSelection.provider || previous.model !== modelSelection.model
        || previous.reasoningEffort !== modelSelection.reasoningEffort
      )) return { kind: 'reject' }
      if (!previous?.turnStarted || previous.provider !== modelSelection.provider || previous.model !== modelSelection.model
        || previous.reasoningEffort !== modelSelection.reasoningEffort) {
        await sessionStore.saveEngine(agent.session, { family: 'dsh', turnStarted: true, ...modelSelection })
      }
    } catch { return { kind: 'reject' } }
    return next()
  }, { prepend: true })
  ctx.effect(() => installAcpAgentDriver(ctx, driver, sessionStore, config.strictSingleModelLock), 'dsh-agy-acp: standalone session controller')

  ctx.effect(
    () => installAcpCommandBridge({
      ctx,
      config,
      pool,
      sessionStore,
      admitAcpMessage: (agent, message, signal) => driver.admitMessage(agent, message, signal),
      observedAgySessions,
    }),
    'dsh-agy-acp: acp slash command & skill bridge',
  )

  const injectOptional = (service: string, mount: (scopedCtx: Context) => void): void => {
  const scope = (ctx.inject as unknown as (
    deps: string[], fn: (c: Context) => void,
  ) => { dispose?: () => void | Promise<void> })(
    [service],
    (scopedCtx) => {
      if (!disposed) mount(scopedCtx)
    },
  )
  if (scope?.dispose) {
    // Return the promise: the teardown awaits every disposer instead of resolving immediately.
    disposers.push(() => scope.dispose?.())
  }
  }

  injectOptional('agentDefaultModel', (scopedCtx) => {
    const defaultModelSvc = getOptionalService<{
      currentSelection(): { provider: string; model: string; reasoningEffort?: unknown }
    }>(scopedCtx, 'agentDefaultModel')
    defaultsTracker.record(defaultModelSvc?.currentSelection())
  })
  injectOptional('webServer', (scopedCtx) => {
    scopedCtx.effect(
      () => registerAgyWebRoutes({
        ctx: scopedCtx,
        getConfigEntry: () => ctx.fiber?.entry,
        config,
        pool,
        defaultsTracker,
        authManager,
        sessionStore,
        brainReader,
        authorizeSession: (sessionId) => sessionExists(ctx, sessionId),
        changeSessionEngine: (sessionId, input) => changeEngine(ctx, sessionStore, sessionId, input, config.strictSingleModelLock, {
          pool, defaults: defaultsTracker, isActive: (agent) => driver.isActive(agent),
        }),
        getTelemetryProjectionHandle: () => telemetryProjectionHandle,
        getDesiredModeForSession,
        getCommandsSnapshot: (sessionId, signal) => commandDiscovery.getCommandsSnapshot(sessionId, signal),
        isSessionLocked,
        listAgySessionIds,
      }),
      'dsh-agy-acp: web routes',
    )
  })

  // Clean up any active ACP turn when DSH turn stops, errors, or agent disposes.
  ctx.on('agent/turn-stopping', ({ agent }) => {
    void driver.cancelSession(agent.id)
  })
  ctx.on('agent/error', ({ agent }) => {
    void driver.cancelSession(agent.id)
  })
  ctx.on('agent/disposed', ({ agent }) => {
    driver.releaseSession(agent)
    clearSubmoduleSessionState(agent.id)
    clearLiveAgyTelemetry(agent.id)
    brainReader.clearSession(agent.id)
  })

  const projectionDef = createAgyRuntimeProjectionDefinition(
    () => config.strictSingleModelLock,
    () => config.cordisDefaultEnabled?.get?.() ?? false,
    (sessionId) => {
      observedAgySessions.add(sessionId)
    },
  )

  const telemetryProjectionDef = createAgyTelemetryProjectionDefinition()

  ctx.effect(() => async () => {
    disposed = true
    for (const d of disposers.splice(0).reverse()) {
      try {
        await d()
      } catch {
        // ignore gate teardown error
      }
    }
    const handles = [projectionHandle, telemetryProjectionHandle]
    projectionHandle = undefined
    telemetryProjectionHandle = undefined
    // Order matters: turns stop before their tenants, link, and login child go away.
    await driver.dispose()
    await authManager.dispose()
    await pool.dispose()
    await mcpBridge.close()
    await Promise.all(handles.map((h) => h?.dispose()))
  }, 'dsh-agy-acp: driver, pool and store teardown')

  void ctx.sessionProjections.register(projectionDef).then((handle) => {
    if (disposed) {
      void handle.dispose()
      return
    }
    projectionHandle = handle
  }).catch((error) => {
    ctx.logger.warn(`dsh-agy-acp: runtime projection registration failed: ${String(error)}`)
  })

  void ctx.sessionProjections.register(telemetryProjectionDef).then((handle) => {
    if (disposed) {
      void handle.dispose()
      return
    }
    telemetryProjectionHandle = handle
  }).catch((error) => {
    ctx.logger.warn(`dsh-agy-acp: telemetry projection registration failed: ${String(error)}`)
  })
}
