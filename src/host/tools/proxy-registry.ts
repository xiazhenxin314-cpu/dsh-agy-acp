import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-tools'
import { AGY_PROVIDER_ID } from '../../shared/constants.js'
import type { TurnBridgeManager } from '../acp/turn-bridge.js'
import { getOptionalService } from '../service-lookup.js'
import { createAcpProxyTools } from './proxy-definitions.js'

/**
 * Dynamically mounts/unmounts synthetic ACP proxy tools + `tools.restrict({ allow: [] })`
 * on each `agent.ctx` whenever the session selects `agy-acp` (including blank-session
 * pre-Turn-1 toggling before `ToolStep.capture()` runs).
 */
export function installAcpProxyToolRegistry(ctx: Context, turnBridge: TurnBridgeManager): () => void {
  const proxyTools = createAcpProxyTools(turnBridge)
  const mountedByAgent = new Map<string, () => void>()
  const agentLookup = new Map<string, Agent>()

  const unmountFor = (sessionId: string): void => {
    const dispose = mountedByAgent.get(sessionId)
    if (dispose) {
      mountedByAgent.delete(sessionId)
      dispose()
    }
  }

  const syncForAgent = (agent: Agent, provider: string | undefined): void => {
    const wantsProxy = provider === AGY_PROVIDER_ID
    const isMounted = mountedByAgent.has(agent.id)
    if (wantsProxy === isMounted) return

    if (!wantsProxy) {
      unmountFor(agent.id)
      return
    }

    const toolsService = getOptionalService<Context['tools']>(agent.ctx, 'tools')
    if (!toolsService) return

    const disposers: Array<() => void> = []
    try {
      disposers.push(toolsService.restrict({ allow: [] }))
      for (const tool of proxyTools) {
        disposers.push(toolsService.register(tool))
      }
    } catch (err) {
      for (const d of disposers.reverse()) {
        try {
          d()
        } catch {
          // ignore rollback error
        }
      }
      ctx.logger.warn(`dsh-agy-acp: failed to mount proxy tools for agent "${agent.id}":`, err)
      return
    }

    let removeAgentEffect: (() => void) | undefined
    const cleanup = (): void => {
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
      if (mountedByAgent.get(agent.id) === cleanup) {
        mountedByAgent.delete(agent.id)
      }
    }, 'dsh-agy-acp: proxy tool registration')
  }

  const offCreated = ctx.on('agent/created', ({ agent }) => {
    agentLookup.set(agent.id, agent)
    syncForAgent(agent, agent.model.current()?.provider)
    return undefined
  })

  const offEvent = ctx.on('session/event', (session, event) => {
    if (event.type !== 'model/selection') return
    const agent = agentLookup.get(session.id)
    if (!agent) return
    const sel = event.data as { provider?: string } | undefined
    syncForAgent(agent, sel?.provider)
  })

  const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
    agentLookup.delete(agent.id)
    unmountFor(agent.id)
  })

  // Handle any agents already alive if plugin hot-reloaded.
  const agentsService = (ctx as unknown as { agents?: { list?: () => readonly Agent[] } }).agents
  for (const existing of agentsService?.list?.() ?? []) {
    agentLookup.set(existing.id, existing)
    syncForAgent(existing, existing.model.current()?.provider)
  }

  return () => {
    offCreated()
    offEvent()
    offDisposed()
    for (const sessionId of [...mountedByAgent.keys()]) {
      unmountFor(sessionId)
    }
    agentLookup.clear()
  }
}
