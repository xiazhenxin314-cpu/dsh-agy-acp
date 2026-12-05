/**
 * `<system-reminder>` decontamination for `agy-acp` sessions.
 *
 * Suppresses unbridged optional `systemPrompt.context` entries (such as
 * `dsh-image-gen:image-defaults`, `dsh-image-gen:canvas`, `sandboxPolicy`,
 * `approvalPolicy`) via `agent.ctx.systemPrompt.suppressRuntimeContext()`,
 * and strips DSH-only `<system-reminder>` user messages (`skill-catalog`,
 * `skill-invocation`, `time-context`, and `agent-instructions` unless
 * `forwardWorkspaceInstructions` is enabled) at `agent/pre-step` so
 * DSH Trajectory and the prompt sent to `agy acp` stay 100% consistent.
 *
 * @module host/adapter/pre-step-filter
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { AGY_PROVIDER_ID } from '../../shared/constants.js'
import type { AgyAcpPluginConfig } from '../config.js'
import { getOptionalService } from '../service-lookup.js'

const ALWAYS_STRIP_SOURCE_KINDS = new Set([
  'skill-catalog',
  'skill-invocation',
  'time-context',
])

function readSourceKind(message: UserMessage): string | undefined {
  const src = (message as unknown as { source?: { kind?: unknown } }).source
  return typeof src?.kind === 'string' ? src.kind : undefined
}

function shouldKeepPreStepMessage(
  message: UserMessage,
  forwardWorkspaceInstructions: boolean,
): boolean {
  const kind = readSourceKind(message)
  if (!kind) return true
  if (ALWAYS_STRIP_SOURCE_KINDS.has(kind)) return false
  if (kind === 'agent-instructions' && !forwardWorkspaceInstructions) return false
  return true
}

export function installAntigravityPreStepFilter(
  ctx: Context,
  config: AgyAcpPluginConfig,
): () => void {
  const agentLookup = new Map<string, Agent>()
  const suppressedByAgent = new Map<string, () => void>()
  const hookCleanups = new Map<string, () => void>()

  const resolveDefaultProvider = (): string | undefined => {
    const defaultModelSvc = getOptionalService<{
      currentSelection?: () => { provider?: string } | undefined
    }>(ctx, 'agentDefaultModel')
    return defaultModelSvc?.currentSelection?.()?.provider
  }

  const resolveProvider = (agent: Agent): string | undefined => {
    return agent.model.current()?.provider ?? resolveDefaultProvider()
  }

  const clearSuppression = (agentId: string): void => {
    const dispose = suppressedByAgent.get(agentId)
    if (!dispose) return
    suppressedByAgent.delete(agentId)
    try {
      dispose()
    } catch {
      // ignore if agent.ctx already tore down
    }
  }

  const syncSuppression = (agent: Agent, provider: string | undefined): void => {
    const wantsSuppress = provider === AGY_PROVIDER_ID
    const isSuppressed = suppressedByAgent.has(agent.id)
    if (wantsSuppress === isSuppressed) return

    if (!wantsSuppress) {
      clearSuppression(agent.id)
      return
    }

    const systemPromptSvc = getOptionalService<{
      suppressRuntimeContext?: () => () => void
    }>(agent.ctx, 'systemPrompt')
    if (typeof systemPromptSvc?.suppressRuntimeContext !== 'function') return

    try {
      const disposer = systemPromptSvc.suppressRuntimeContext()
      if (typeof disposer === 'function') {
        suppressedByAgent.set(agent.id, disposer)
      }
    } catch (err) {
      ctx.logger.warn(`dsh-agy-acp: failed to suppress runtime context for agent "${agent.id}":`, err)
    }
  }

  const hookAgent = (agent: Agent): void => {
    if (hookCleanups.has(agent.id)) return
    agentLookup.set(agent.id, agent)
    syncSuppression(agent, resolveProvider(agent))

    const offPreStep = agent.ctx.on(
      'agent/pre-step',
      async ({ modelSelection }, next): Promise<PreStepDecision> => {
        const decision = await next()
        if (decision.kind !== 'enter') return decision

        const activeProvider = modelSelection?.provider ?? resolveProvider(agent)
        if (activeProvider !== AGY_PROVIDER_ID) return decision

        const forwardWorkspaceInstructions = config.forwardWorkspaceInstructions?.get?.() === true
        const filtered = decision.messages.filter((msg) =>
          shouldKeepPreStepMessage(msg, forwardWorkspaceInstructions),
        )
        if (filtered.length === decision.messages.length) return decision
        return {
          ...decision,
          messages: filtered,
        }
      },
      { prepend: true },
    )

    hookCleanups.set(agent.id, () => {
      clearSuppression(agent.id)
      try {
        offPreStep()
      } catch {
        // ignore if agent.ctx already tore down
      }
    })
  }

  const unhookAgent = (agentId: string): void => {
    agentLookup.delete(agentId)
    const cleanup = hookCleanups.get(agentId)
    if (cleanup) {
      hookCleanups.delete(agentId)
      cleanup()
    } else {
      clearSuppression(agentId)
    }
  }

  const offCreated = ctx.on('agent/created', ({ agent }) => {
    hookAgent(agent)
    return undefined
  })

  const offEvent = ctx.on('session/event', (session, event) => {
    if (event.type !== 'model/selection') return
    const agent = agentLookup.get(session.id)
    if (!agent) return
    const sel = event.data as { provider?: string } | undefined
    syncSuppression(agent, sel?.provider)
  })

  const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
    unhookAgent(agent.id)
  })

  // Handle agents already alive during plugin hot-reload.
  const agentsService = getOptionalService<{ list?: () => readonly Agent[] }>(ctx, 'agents')
  for (const existing of agentsService?.list?.() ?? []) {
    hookAgent(existing)
  }

  return () => {
    offCreated()
    offEvent()
    offDisposed()
    for (const agentId of [...hookCleanups.keys()]) {
      unhookAgent(agentId)
    }
    for (const agentId of [...suppressedByAgent.keys()]) {
      clearSuppression(agentId)
    }
    agentLookup.clear()
  }
}
