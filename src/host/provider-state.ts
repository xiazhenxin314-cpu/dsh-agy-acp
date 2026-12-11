/**
 * Process-wide activation bridge shared by `@xiaoxia/dsh-agy-acp/provider` and
 * `AcpAgentDriver`, mirroring `host/theme-state.ts`.
 *
 * @module host/provider-state
 */
import type { AcpAgentLink } from './acp/agent-link.js'
import type { AgyBridgedModelRef } from '../shared/contracts.js'

export interface ActiveProviderRuntime {
  ensureBridgedLink(
    target: AgyBridgedModelRef,
    reasoningEffort: string | undefined,
    signal?: AbortSignal,
  ): Promise<AcpAgentLink>
  isModelAllowlisted(target: AgyBridgedModelRef): boolean
  listAllowlistedModels?(): readonly AgyBridgedModelRef[]
}

const activeRegistrations = new Map<symbol, ActiveProviderRuntime>()
let activeRuntime: ActiveProviderRuntime | undefined

function syncActiveRuntime(): void {
  activeRuntime = undefined
  for (const runtime of activeRegistrations.values()) {
    activeRuntime = runtime
  }
}

export function registerProviderActivation(runtime: ActiveProviderRuntime): () => void {
  const token = Symbol('provider-activation')
  activeRegistrations.set(token, runtime)
  syncActiveRuntime()
  let released = false
  return () => {
    if (released) return
    released = true
    activeRegistrations.delete(token)
    syncActiveRuntime()
  }
}

export function isProviderPluginEnabled(): boolean {
  return activeRegistrations.size > 0
}

export function getActiveProviderRuntime(): ActiveProviderRuntime | undefined {
  return activeRuntime
}

const binResolvers = new Map<symbol, () => string>()

export function registerAgyBinResolver(resolve: () => string): () => void {
  const token = Symbol('agy-bin-resolver')
  binResolvers.set(token, resolve)
  let released = false
  return () => {
    if (released) return
    released = true
    binResolvers.delete(token)
  }
}

export function resolveAgyBin(): string {
  let latest: (() => string) | undefined
  for (const fn of binResolvers.values()) latest = fn
  const configured = latest?.().trim()
  if (configured) return configured
  return process.env.AGY_BIN || 'agy'
}
