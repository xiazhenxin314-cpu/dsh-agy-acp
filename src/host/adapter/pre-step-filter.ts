/**
 * Surgical `agent/pre-step` filter for `agy-acp` sessions.
 *
 * Strips ONLY DSH-exclusive skill-catalog/skill-invocation injections (which conflict
 * with Antigravity's native `~/.gemini/config/skills`) and optionally workspace
 * `agent-instructions` when `forwardWorkspaceInstructions` is explicitly set to `false`.
 *
 * Deliberately does NOT call `systemPrompt.suppressRuntimeContext()` and does NOT strip
 * `time-context`, `agent-instructions` (enabled by default), or user-defined
 * post-user-prompt `<system-reminder>` messages, so they remain preserved in both
 * DSH Trajectory and the prompt forwarded to `agy acp`.
 *
 * @module host/adapter/pre-step-filter
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { AGY_PROVIDER_ID } from '../../shared/constants.js'
import type { AgyAcpPluginConfig } from '../config.js'
import { getOptionalService } from '../service-lookup.js'

const STRIP_DSH_SKILL_SOURCE_KINDS = new Set([
  'skill-catalog',
  'skill-invocation',
])

function readSourceKind(message: UserMessage): string | undefined {
  const src = (message as unknown as { source?: { kind?: unknown } }).source
  return typeof src?.kind === 'string' ? src.kind : undefined
}

export function shouldKeepPreStepMessage(
  message: UserMessage,
  forwardWorkspaceInstructions: boolean,
): boolean {
  const kind = readSourceKind(message)
  if (!kind) return true
  if (STRIP_DSH_SKILL_SOURCE_KINDS.has(kind)) return false
  if (kind === 'agent-instructions' && !forwardWorkspaceInstructions) return false
  return true
}

export function installAntigravityPreStepFilter(
  ctx: Context,
  config: AgyAcpPluginConfig,
): () => void {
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

  const hookAgent = (agent: Agent): void => {
    if (hookCleanups.has(agent.id)) return

    const offPreStep = agent.ctx.on(
      'agent/pre-step',
      async ({ modelSelection }, next): Promise<PreStepDecision> => {
        const decision = await next()
        if (decision.kind !== 'enter') return decision

        const activeProvider = modelSelection?.provider ?? resolveProvider(agent)
        if (activeProvider !== AGY_PROVIDER_ID) return decision

        const forwardWorkspaceInstructions = config.forwardWorkspaceInstructions?.get?.() ?? true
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
      try {
        offPreStep()
      } catch {
        // ignore if agent.ctx already tore down
      }
    })
  }

  const unhookAgent = (agentId: string): void => {
    const cleanup = hookCleanups.get(agentId)
    if (!cleanup) return
    hookCleanups.delete(agentId)
    cleanup()
  }

  const offCreated = ctx.on('agent/created', ({ agent }) => {
    hookAgent(agent)
    return undefined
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
    offDisposed()
    for (const agentId of [...hookCleanups.keys()]) {
      unhookAgent(agentId)
    }
  }
}
