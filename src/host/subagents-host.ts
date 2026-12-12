/**
 * Thin Core <-> `./subagents` runtime hook (`@xiaoxia/dsh-agy-acp/subagents`).
 *
 * Mirrors `host/bridge-host.ts`: when `./subagents` is active, it registers one
 * implementation here so `DriverConversations.prepareMcp()` exposes the DSH
 * subagent MCP tools to AGY ACP and `AcpAgentDriver` receives async Reactive
 * Wakeup notifications without waking DSH's native `ReactLoopAgent`.
 *
 * Supports overlapping hot-reload registrations without severing wakeups or
 * session cleanup for in-flight children owned by a draining runtime.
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
  /** Child's own closing text (settlement wakeups only), used for duplicate-suppression matching. */
  readonly body?: string
  /** Exact execution stop reason (`completed` / `aborted` / `error` / ...) when known. */
  readonly stopReason?: string
  /** True when the child's last action in its final turn was `send_message` to its parent. */
  readonly messagedParentLast?: boolean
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

interface RegisteredSubagentsRuntime {
  readonly runtime: SubagentsHostContract
  readonly unsubWakeup: () => void
}

const registrations = new Map<symbol, RegisteredSubagentsRuntime>()
const runtimeListeners = new Set<SubagentsRuntimeListener>()
const wakeupListeners = new Set<SubagentWakeupListener>()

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
  const token = Symbol('subagents-runtime')
  const unsubWakeup = runtime.subscribeWakeup(forwardWakeup)
  registrations.set(token, { runtime, unsubWakeup })
  notifyRuntime(true)

  let released = false
  return () => {
    if (released) return
    released = true
    const entry = registrations.get(token)
    if (entry) {
      registrations.delete(token)
      try { entry.unsubWakeup() } catch { /* ignore */ }
      if (registrations.size === 0) {
        notifyRuntime(false)
      }
    }
    releaseSubmodule()
  }
}

export function getActiveSubagentsRuntime(): SubagentsHostContract | null {
  let latest: SubagentsHostContract | null = null
  for (const entry of registrations.values()) {
    latest = entry.runtime
  }
  return latest
}

/** Fan out session cleanup across all registered runtimes (including overlapping hot-reload instances). */
export function clearSubagentsSession(sessionOrAgentId: string): void {
  for (const entry of [...registrations.values()]) {
    try { entry.runtime.clearSession(sessionOrAgentId) } catch { /* isolate errors */ }
  }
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
