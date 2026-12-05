import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { evaluateModelSwitchGate } from './rpc-gate.js'
import type { AgyRuntimeProjectionState } from './projection.js'

/**
 * Gate 2: Execution backstop on both `agent/pre-step` (per-agent) and `llm/stream`
 * (waterfall), blocking any cross-family call after Turn 1 even if triggered via
 * internal host code rather than `sessionController.selectModel`.
 */
export function installExecutionBackstopGate(
  ctx: Context,
  projectionHandle: ProjectionHandle<AgyRuntimeProjectionState>,
  getStrictSingleModelLock: () => boolean,
): () => void {
  const agentLookup = new Map<string, Agent>()
  const perAgentDisposers = new Map<string, () => void>()

  const attachAgent = (agent: Agent): void => {
    agentLookup.set(agent.id, agent)
    if (perAgentDisposers.has(agent.id)) return

    const offPreStep = agent.ctx.on(
      'agent/pre-step',
      async ({ modelSelection }, next): Promise<PreStepDecision> => {
        const state = projectionHandle.stateOf(agent.session)
        const check = evaluateModelSwitchGate({
          state,
          activeSelection: agent.model.current(),
          nextProvider: modelSelection.provider,
          nextModel: modelSelection.model,
          strictSingleModelLock: getStrictSingleModelLock(),
        })
        if (!check.allowed) {
          ctx.logger.warn(`dsh-agy-acp: Gate 2 blocked pre-step for session "${agent.id}": ${check.reason}`)
          return { kind: 'reject' }
        }
        return next()
      },
      { prepend: true },
    )

    perAgentDisposers.set(agent.id, offPreStep)
    agent.ctx.effect(() => () => {
      perAgentDisposers.delete(agent.id)
    }, 'dsh-agy-acp: Gate 2 pre-step')
  }

  const offCreated = ctx.on('agent/created', ({ agent }) => {
    attachAgent(agent)
    return undefined
  })

  const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
    agentLookup.delete(agent.id)
    const dispose = perAgentDisposers.get(agent.id)
    if (dispose) {
      perAgentDisposers.delete(agent.id)
      dispose()
    }
  })

  const agentsService = (ctx as unknown as { agents?: { list?: () => readonly Agent[] } }).agents
  for (const existing of agentsService?.list?.() ?? []) {
    attachAgent(existing)
  }

  // Waterfall guard on `llm/stream` as last line of defense.
  const offLlmStream = (ctx as unknown as {
    on(
      event: 'llm/stream',
      listener: (options: { provider: string; model: string; sessionId?: unknown; purpose?: string }, next: () => AsyncIterable<unknown>) => AsyncIterable<unknown>,
      opts?: { prepend?: boolean },
    ): () => void
  }).on(
    'llm/stream',
    (options, next) => {
      if (options.purpose === undefined && options.sessionId) {
        const agent = agentLookup.get(String(options.sessionId))
        if (agent) {
          const state = projectionHandle.stateOf(agent.session)
          const check = evaluateModelSwitchGate({
            state,
            activeSelection: agent.model.current(),
            nextProvider: options.provider,
            nextModel: options.model,
            strictSingleModelLock: getStrictSingleModelLock(),
          })
          if (!check.allowed) {
            throw LlmError.fromFailure({
              code: 'SESSION_FAMILY_LOCKED',
              message: check.reason ?? 'Session runtime family is locked after Turn 1.',
            })
          }
        }
      }
      return next()
    },
    { prepend: true },
  )

  return () => {
    offCreated()
    offDisposed()
    offLlmStream()
    for (const dispose of perAgentDisposers.values()) {
      try {
        dispose()
      } catch {
        // ignore if agent.ctx already torn down
      }
    }
    perAgentDisposers.clear()
    agentLookup.clear()
  }
}
