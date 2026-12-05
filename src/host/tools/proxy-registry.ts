import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { AGY_PROVIDER_ID } from '../../shared/constants.js'
import type { TurnBridgeManager } from '../acp/turn-bridge.js'
import { getOptionalService } from '../service-lookup.js'
import {
  clearCapturedAgentTools,
  setCapturedAgentTools,
  snapshotAllowedTools,
  type ToolsServiceLike,
} from './mcp-catalog.js'
import { createAcpProxyTools } from './proxy-definitions.js'

/**
 * Dynamically mounts/unmounts synthetic ACP proxy tools + `NativeToolRegistry` +
 * `tools.restrict({ allow: [] })` on each `agent.ctx` whenever the session selects
 * `agy-acp` (including blank-session pre-Turn-1 toggling before `ToolStep.capture()` runs).
 *
 * Installing `NativeToolRegistry('agy-acp')` via `setRoot` overrides any parent PTC
 * `PtcToolRegistry` so:
 * 1. `ToolStep.capture()` sees ONLY `acp_*` proxy tools (zero `run_code`),
 * 2. `tools:ptc-only` / `tools:sdk` prompt sections automatically stop injecting, and
 * 3. `snapshotAllowedTools()` discovers real `memory_*`, `cordis_*`, `present`, and
 *    `dsh-image-gen` tools BEFORE `restrict({ allow: [] })`, even on PTC profiles.
 */
export function installAcpProxyToolRegistry(
  ctx: Context,
  turnBridge: TurnBridgeManager,
  isSessionLocked?: (sessionId: string) => boolean,
): () => void {
  const proxyTools = createAcpProxyTools(turnBridge, ctx)
  const mountedByAgent = new Map<string, () => void>()
  const fallbackRootsByAgent = new Map<string, () => void>()
  const hadRootOverrideByAgent = new Set<string>()
  const agentLookup = new Map<string, Agent>()
  let syncDepth = 0

  const isAgentUnlocked = (agent: Agent): boolean => {
    if (isSessionLocked?.(agent.id)) return false
    const agentsSvc = getOptionalService<{
      turnBoundaryOf?: (session: Agent['session']) => { openTurnStartSeq?: unknown; lastTurn?: number } | undefined
    }>(ctx, 'agents')
    if (typeof agentsSvc?.turnBoundaryOf === 'function') {
      const boundary = agentsSvc.turnBoundaryOf(agent.session)
      if (boundary && (boundary.openTurnStartSeq !== null || (boundary.lastTurn ?? 0) > 0)) {
        return false
      }
    }
    return true
  }

  const clearFallbackRoot = (sessionId: string): void => {
    const disposeFallback = fallbackRootsByAgent.get(sessionId)
    if (!disposeFallback) return
    fallbackRootsByAgent.delete(sessionId)
    syncDepth += 1
    try {
      disposeFallback()
    } catch {
      // ignore if agent.ctx already tore down
    } finally {
      syncDepth -= 1
    }
  }

  const restoreFallbackRoot = (sessionId: string): void => {
    if (!hadRootOverrideByAgent.has(sessionId)) return
    const agent = agentLookup.get(sessionId)
    if (!agent) return
    const toolsService = getOptionalService<Context['tools'] & ToolsServiceLike>(agent.ctx, 'tools')
    if (!toolsService || typeof toolsService.setRoot !== 'function') return
    clearFallbackRoot(sessionId)
    syncDepth += 1
    try {
      const disposeFallback = toolsService.setRoot(new NativeToolRegistry('dsh-restored'))
      fallbackRootsByAgent.set(sessionId, disposeFallback)
    } catch {
      // ignore if agent.ctx is tearing down or already owns another root
    } finally {
      syncDepth -= 1
    }
  }

  const unmountFor = (sessionId: string, restoreFallback = false): void => {
    clearCapturedAgentTools(sessionId)
    const dispose = mountedByAgent.get(sessionId)
    if (dispose) {
      mountedByAgent.delete(sessionId)
      syncDepth += 1
      try {
        dispose()
      } finally {
        syncDepth -= 1
      }
    }
    if (restoreFallback) {
      restoreFallbackRoot(sessionId)
    } else {
      clearFallbackRoot(sessionId)
    }
  }

  const syncForAgent = (agent: Agent, provider: string | undefined): void => {
    const wantsProxy = provider === AGY_PROVIDER_ID
    const isMounted = mountedByAgent.has(agent.id)
    if (wantsProxy === isMounted) return

    if (!wantsProxy) {
      unmountFor(agent.id, true)
      return
    }

    const toolsService = getOptionalService<Context['tools'] & ToolsServiceLike>(agent.ctx, 'tools')
    if (!toolsService) return

    clearFallbackRoot(agent.id)

    const disposers: Array<() => void> = []
    syncDepth += 1
    try {
      if (typeof toolsService.setRoot === 'function') {
        disposers.push(toolsService.setRoot(new NativeToolRegistry('agy-acp')))
        hadRootOverrideByAgent.add(agent.id)
      }
      const rootTools = getOptionalService<ToolsServiceLike>(ctx, 'tools')
      const captured = snapshotAllowedTools(toolsService, rootTools, agent)
      setCapturedAgentTools(agent.id, captured)

      disposers.push(toolsService.restrict({ allow: [] }))
      for (const tool of proxyTools) {
        disposers.push(toolsService.register(tool))
      }
    } catch (err) {
      clearCapturedAgentTools(agent.id)
      for (const d of disposers.reverse()) {
        try {
          d()
        } catch {
          // ignore rollback error
        }
      }
      restoreFallbackRoot(agent.id)
      ctx.logger.warn(`dsh-agy-acp: failed to mount proxy tools for agent "${agent.id}":`, err)
      return
    } finally {
      syncDepth -= 1
    }

    let removeAgentEffect: (() => void) | undefined
    const cleanup = (): void => {
      clearCapturedAgentTools(agent.id)
      try {
        removeAgentEffect?.()
      } catch {
        // ignore if agent.ctx already tore down
      }
      for (const d of disposers.reverse()) {
        try {
          d()
        } catch {
          // ignore disposal error if agent.ctx already tore down
        }
      }
    }
    mountedByAgent.set(agent.id, cleanup)
    removeAgentEffect = agent.ctx.effect(() => () => {
      clearCapturedAgentTools(agent.id)
      if (mountedByAgent.get(agent.id) === cleanup) {
        mountedByAgent.delete(agent.id)
      }
    }, 'dsh-agy-acp: proxy tool registration')
  }

  const resolveInitialProvider = (agent: Agent): string | undefined => {
    const explicit = agent.model.current()?.provider
    if (explicit) return explicit
    const defaultModelSvc = getOptionalService<{
      currentSelection?: () => { provider?: string } | undefined
    }>(ctx, 'agentDefaultModel')
    return defaultModelSvc?.currentSelection?.()?.provider
  }

  const offCreated = ctx.on('agent/created', ({ agent }) => {
    agentLookup.set(agent.id, agent)
    syncForAgent(agent, resolveInitialProvider(agent))
    return undefined
  })

  const offEvent = ctx.on('session/event', (session, event) => {
    if (event.type !== 'model/selection') return
    const agent = agentLookup.get(session.id)
    if (!agent) return
    const sel = event.data as { provider?: string } | undefined
    syncForAgent(agent, sel?.provider)
  })

  const offToolsChange = (ctx as unknown as {
    on(event: 'tools/change', listener: () => void): () => void
  }).on('tools/change', () => {
    if (syncDepth > 0) return
    syncDepth += 1
    try {
      for (const agent of agentLookup.values()) {
        if (!mountedByAgent.has(agent.id)) continue
        if (resolveInitialProvider(agent) !== AGY_PROVIDER_ID) continue
        if (!isAgentUnlocked(agent)) continue
        unmountFor(agent.id, false)
        syncForAgent(agent, AGY_PROVIDER_ID)
      }
    } finally {
      syncDepth -= 1
    }
  })

  const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
    agentLookup.delete(agent.id)
    hadRootOverrideByAgent.delete(agent.id)
    unmountFor(agent.id, false)
  })

  // Handle any agents already alive if plugin hot-reloaded.
  const agentsService = getOptionalService<{ list?: () => readonly Agent[] }>(ctx, 'agents')
  for (const existing of agentsService?.list?.() ?? []) {
    agentLookup.set(existing.id, existing)
    syncForAgent(existing, resolveInitialProvider(existing))
  }

  return () => {
    offCreated()
    offEvent()
    offToolsChange()
    offDisposed()
    for (const sessionId of [...mountedByAgent.keys()]) {
      unmountFor(sessionId, false)
    }
    for (const sessionId of [...fallbackRootsByAgent.keys()]) {
      clearFallbackRoot(sessionId)
    }
    hadRootOverrideByAgent.clear()
    agentLookup.clear()
  }
}
