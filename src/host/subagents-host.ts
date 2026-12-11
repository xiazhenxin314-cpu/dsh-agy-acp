/**
 * Thin Core <-> `./subagents` runtime hook (`@xiaoxia/dsh-agy-acp/subagents`).
 *
 * Mirrors `host/bridge-host.ts`: when `./subagents` is active, it registers one
 * implementation here so `DriverConversations.prepareMcp()` exposes the DSH
 * subagent MCP tools to AGY ACP and `AcpAgentDriver` receives async Reactive
 * Wakeup notifications without waking DSH's native `ReactLoopAgent`.
 *
 * @module host/subagents-host
 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { McpBridgeCallResult, McpBridgeToolDescriptor } from './mcp/mcp-bridge.js'
import { registerSubmoduleActivation } from './submodules/registry.js'

export interface SubagentWakeupEvent {
  readonly parentSessionId: string
  readonly childId: string
  readonly childName: string
  readonly kind: 'subagent-settled' | 'agent-message'
  readonly text: string
}

export type SubagentWakeupListener = (event: SubagentWakeupEvent) => void

export interface SubagentsHostContract {
  describeTools(agent: Agent, sessionId: string): readonly McpBridgeToolDescriptor[]
  ownsTool(name: string): boolean
  callTool(
    sessionId: string,
    agent: Agent,
    name: string,
    args: unknown,
    signal: AbortSignal,
  ): Promise<McpBridgeCallResult>
  clearSession(sessionOrAgentId: string): void
  subscribeWakeup(listener: SubagentWakeupListener): () => void
}

type SubagentsRuntimeListener = (active: boolean) => void

let activeSubagents: SubagentsHostContract | null = null
const runtimeListeners = new Set<SubagentsRuntimeListener>()
const wakeupListeners = new Set<SubagentWakeupListener>()
let activeWakeupForwardUnsub: (() => void) | undefined

function notifyRuntime(active: boolean): void {
  for (const listener of [...runtimeListeners]) {
    if (!runtimeListeners.has(listener)) continue
    try { listener(active) } catch { /* isolate subscriber errors */ }
  }
}

function forwardWakeup(event: SubagentWakeupEvent): void {
  for (const listener of [...wakeupListeners]) {
    if (!wakeupListeners.has(listener)) continue
    try { listener(event) } catch { /* isolate subscriber errors */ }
  }
}

export function registerSubagentsRuntime(runtime: SubagentsHostContract): () => void {
  const releaseSubmodule = registerSubmoduleActivation('subagents')
  activeWakeupForwardUnsub?.()
  activeSubagents = runtime
  activeWakeupForwardUnsub = runtime.subscribeWakeup(forwardWakeup)
  notifyRuntime(true)

  let released = false
  return () => {
    if (released) return
    released = true
    if (activeSubagents === runtime) {
      activeWakeupForwardUnsub?.()
      activeWakeupForwardUnsub = undefined
      activeSubagents = null
      notifyRuntime(false)
    }
    releaseSubmodule()
  }
}

export function getActiveSubagentsRuntime(): SubagentsHostContract | null {
  return activeSubagents
}

export function subscribeSubagentsRuntime(listener: SubagentsRuntimeListener): () => void {
  runtimeListeners.add(listener)
  let unsubscribed = false
  return () => {
    if (unsubscribed) return
    unsubscribed = true
    runtimeListeners.delete(listener)
  }
}

export function subscribeSubagentWakeups(listener: SubagentWakeupListener): () => void {
  wakeupListeners.add(listener)
  let unsubscribed = false
  return () => {
    if (unsubscribed) return
    unsubscribed = true
    wakeupListeners.delete(listener)
  }
}
