/**
 * Thin Core <-> `./bridge` runtime hook (`@xiaoxia/dsh-agy-acp/bridge`).
 *
 * Core stays completely agnostic to specific third-party plugins (`soul-memory`,
 * `image-gen`, `present`, etc.). When `./bridge` is active, it registers one
 * implementation here; when disabled, Core runs pure AGY ACP with zero bridged
 * tools and zero third-party context overhead.
 *
 * @module host/bridge-host
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AssembledSection } from '@deepseek-ai/dsh-system-prompt'
import type { McpBridgeCallResult, McpBridgeToolDescriptor } from './mcp/mcp-bridge.js'
import { registerSubmoduleActivation } from './submodules/registry.js'

export interface BridgeContextAssemblyResult {
  readonly sections: readonly AssembledSection[]
  readonly exemptRuntimePrefixes: readonly string[]
  readonly exemptCompactionMarkers: readonly string[]
}

export interface BridgeHostContract {
  describeTools(agent: Agent, sessionId: string): readonly McpBridgeToolDescriptor[]
  callTool(
    sessionId: string,
    agent: Agent,
    name: string,
    args: unknown,
    signal: AbortSignal,
  ): Promise<McpBridgeCallResult>
  assembleContext(
    ctx: Context,
    agent: Agent,
    rawSections: readonly AssembledSection[],
    forwardedTools: readonly McpBridgeToolDescriptor[],
  ): Promise<BridgeContextAssemblyResult>
  getExemptRuntimePrefixes(sessionId?: string): readonly string[]
  getExemptCompactionMarkers(sessionId?: string): readonly string[]
  getUnwrapToolNames(): ReadonlySet<string>
  getCordisDefaultEnabled(): boolean
  isSessionCordisEnabled(sessionId: string | undefined | null): boolean
  setSessionCordisEnabled(sessionId: string, enabled: boolean): void
  clearSession(sessionOrAgentId: string): void
}

type BridgeRuntimeListener = (active: boolean) => void

let activeBridge: BridgeHostContract | null = null
const listeners = new Set<BridgeRuntimeListener>()

function notify(active: boolean): void {
  for (const listener of [...listeners]) {
    if (!listeners.has(listener)) continue
    try { listener(active) } catch { /* isolate subscriber errors */ }
  }
}

export function registerBridgeRuntime(runtime: BridgeHostContract): () => void {
  const releaseSubmodule = registerSubmoduleActivation('bridge')
  activeBridge = runtime
  notify(true)

  let released = false
  return () => {
    if (released) return
    released = true
    if (activeBridge === runtime) {
      activeBridge = null
      notify(false)
    }
    releaseSubmodule()
  }
}

export function getActiveBridgeRuntime(): BridgeHostContract | null {
  return activeBridge
}

export function isBridgeRuntimeActive(): boolean {
  return activeBridge !== null
}

export function subscribeBridgeRuntime(listener: BridgeRuntimeListener): () => void {
  listeners.add(listener)
  let unsubscribed = false
  return () => {
    if (unsubscribed) return
    unsubscribed = true
    listeners.delete(listener)
  }
}
