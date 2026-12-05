import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-session-projection'
import { AGY_PROVIDER_ID } from '../shared/constants.js'
import { AgyProcessPool } from './acp/process-pool.js'
import { AcpSessionStore } from './acp/session-store.js'
import { TurnBridgeManager } from './acp/turn-bridge.js'
import { AgyAcpLlmAdapter } from './adapter/llm-adapter.js'
import { Config, type AgyAcpPluginConfig } from './config.js'
import { createAgyRuntimeProjectionDefinition } from './gate/projection.js'
import { FamilyDefaultTracker, installRpcModelGate } from './gate/rpc-gate.js'
import { installExecutionBackstopGate } from './gate/step-gate.js'
import { registerAgyWebRoutes } from './routes/api.js'
import { getOptionalService } from './service-lookup.js'
import { installAcpProxyToolRegistry } from './tools/proxy-registry.js'

export { Config }
export const name = 'agy-acp'
export const inject = ['llm', 'agents', 'sessionProjections'] as const

export function apply(ctx: Context, config: AgyAcpPluginConfig): void {
  const sessionStore = new AcpSessionStore(ctx)
  const turnBridge = new TurnBridgeManager()
  const defaultsTracker = new FamilyDefaultTracker()

  const pool = new AgyProcessPool(
    ctx,
    () => config.agyBin,
    () => {
      ctx.emit('llm/models-updated', AGY_PROVIDER_ID)
    },
  )

  // Warm binary probe & model discovery asynchronously without blocking Fiber activation.
  void pool.probeBinary().then((info) => {
    if (info.installed) {
      return pool.discoverModels(process.cwd()).catch(() => {})
    }
    return undefined
  })

  const adapter = new AgyAcpLlmAdapter(ctx, pool, sessionStore, turnBridge)
  ctx.effect(() => ctx.llm.registerAdapter([AGY_PROVIDER_ID], adapter), 'dsh-agy-acp: llm adapter')
  ctx.effect(() => installAcpProxyToolRegistry(ctx, turnBridge), 'dsh-agy-acp: proxy tool registry')

  const gateDisposers: Array<() => void> = []
  let disposed = false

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
    scopedCtx.effect(() => registerAgyWebRoutes({ ctx: scopedCtx, config, pool, defaultsTracker }), 'dsh-agy-acp: web routes')
  })

  // Clean up any active ACP turn when DSH turn stops, errors, or agent disposes.
  ctx.on('agent/turn-stopping', ({ agent }) => turnBridge.cancelSession(agent.id))
  ctx.on('agent/error', ({ agent }) => {
    void turnBridge.cancelSession(agent.id)
  })
  ctx.on('agent/disposed', ({ agent }) => {
    void turnBridge.cancelSession(agent.id)
  })

  // Register Turn-1 projection + Gate 1 (even if sessionController mounts late) & Gate 2.
  const projectionDef = createAgyRuntimeProjectionDefinition(() => config.strictSingleModelLock)
  let projectionHandle: Awaited<ReturnType<typeof ctx.sessionProjections.register>> | undefined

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
}
