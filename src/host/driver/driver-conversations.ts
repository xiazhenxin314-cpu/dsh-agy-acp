/** Owns the ACP connection, session binding, sync watermark and MCP tenant for each DSH session. */
import type { McpServer, PromptResponse } from '@agentclientprotocol/sdk'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { parseBridgedModelId } from '../../shared/constants.js'
import type { AcpAgentLink } from '../acp/agent-link.js'
import { getActiveBridgeRuntime, subscribeBridgeRuntime } from '../bridge-host.js'
import { getActiveSubagentsRuntime, subscribeSubagentsRuntime } from '../subagents-host.js'
import { getActiveProviderRuntime } from '../provider-state.js'
import { commitSyncWatermark, openOrReuseAcpSession, syncAcpSessionOptions, unsettledWatermark, type LiveAcpSessionEntry } from './driver-helpers.js'

import type { Context } from '@deepseek-ai/cordis'
import type { AgyProcessPool } from '../acp/process-pool.js'
import type { AcpSessionStore } from '../acp/session-store.js'
import type { AgyAcpPluginConfig } from '../config.js'
import type { McpBridge } from '../mcp/mcp-bridge.js'

export interface ConversationDeps {
  readonly ctx: Context
  readonly pool: AgyProcessPool
  readonly sessionStore: AcpSessionStore
  readonly mcpBridge: McpBridge
  readonly config: AgyAcpPluginConfig
}

export interface ActiveBinding extends LiveAcpSessionEntry { readonly link: AcpAgentLink; readonly native: boolean }

export class DriverConversations {
  private readonly live = new Map<string, ActiveBinding>()
  private readonly tenants = new Map<string, string>()
  private readonly untrusted = new Map<string, string>()
  private readonly unsubscribeBridge: () => void
  private readonly unsubscribeSubagents: () => void

  constructor(private readonly deps: ConversationDeps) {
    const releaseAllTenants = () => {
      // ./bridge and ./subagents share one MCP tenant per Session; whichever
      // deactivates second releases it. Revoking while the peer still serves
      // tools would leave the ACP peer holding a dead bearer (HTTP 401).
      if (getActiveBridgeRuntime() !== null || getActiveSubagentsRuntime() !== null) return
      for (const [sessionId, key] of this.tenants) {
        this.deps.mcpBridge.releaseTenant(key)
        this.tenants.delete(sessionId)
      }
    }
    this.unsubscribeBridge = subscribeBridgeRuntime((active) => { if (!active) releaseAllTenants() })
    this.unsubscribeSubagents = subscribeSubagentsRuntime((active) => {
      this.live.clear()
      if (!active) releaseAllTenants()
    })
  }

  current(agent: Agent): ActiveBinding | undefined {
    const binding = this.live.get(agent.id)
    return binding && !binding.link.closed && binding.replaceGen === agent.session.surface.replaceGeneration ? binding : undefined
  }

  invalidate(sessionId: string): void { this.live.delete(sessionId) }
  isRetiring(sessionId: string): boolean { return this.untrusted.has(sessionId) }

  /** A local request cancellation proves nothing about the ACP peer. Retire its mapping before reuse. */
  retire(sessionId: string, acpSessionId: string): Promise<void> {
    if (this.live.get(sessionId)?.acpSessionId === acpSessionId) this.invalidate(sessionId)
    this.untrusted.set(sessionId, acpSessionId)
    return this.clearRetired(sessionId)
  }

  async clearRetired(sessionId: string): Promise<void> {
    const acpSessionId = this.untrusted.get(sessionId)
    if (acpSessionId === undefined) return
    const { sessionStore } = this.deps
    await sessionStore.serialize(sessionId, async () => {
      if (sessionStore.get(sessionId)?.acpSessionId === acpSessionId) await sessionStore.delete(sessionId)
      if (this.untrusted.get(sessionId) === acpSessionId) this.untrusted.delete(sessionId)
    })
  }

  release(sessionId: string): void {
    this.invalidate(sessionId)
    const key = this.tenants.get(sessionId)
    this.tenants.delete(sessionId)
    if (key) this.deps.mcpBridge.releaseTenant(key)
  }

  dispose(): void {
    this.unsubscribeBridge()
    this.unsubscribeSubagents()
    for (const id of [...this.tenants.keys()]) this.release(id)
    this.live.clear()
    this.untrusted.clear()
  }

  async open(agent: Agent, cwd: string,
    selection: { modelId?: string; reasoningEffort?: string },
    systemPromptAppend: string | undefined, signal: AbortSignal,
  ) {
    const { ctx, config, sessionStore, mcpBridge } = this.deps
    const id = String(agent.id)
    const replaceGen = agent.session.surface.replaceGeneration
    const bridged = parseBridgedModelId(selection.modelId)
    const link = await this.ensureLink(bridged, selection.reasoningEffort, signal)
    signal.throwIfAborted()
    const prior = this.live.get(id)
    let saved = sessionStore.get(id)
    const opened = await openOrReuseAcpSession({
      link, sessionId: id, cwd, currentReplaceGen: replaceGen, saved, liveSession: prior,
      allowNativeDiskLoad: bridged === null, systemPromptAppend, ctx, mcpBridge, signal,
      prepareMcp: () => this.prepareMcp(agent),
      commitTenant: (key) => {
        const previous = this.tenants.get(id)
        if (previous) mcpBridge.releaseTenant(previous)
        if (key) this.tenants.set(id, key)
        else this.tenants.delete(id)
      },
    })
    const { acpSessionId } = opened
    const binding = { acpSessionId, cwd, lastSurfaceReplaceGeneration: replaceGen, linkIdentity: link.identity }
    if (opened.isFreshAcpSession || saved?.acpSessionId !== acpSessionId || saved?.linkIdentity !== link.identity) {
      const initialCount = unsettledWatermark(saved, opened.isFreshAcpSession)
      try {
        saved = await commitSyncWatermark(sessionStore, id, saved, initialCount, binding)
      } catch (error) {
        if (opened.isFreshAcpSession) await link.closeSession?.(acpSessionId).catch(() => {})
        throw error
      }
    }
    signal.throwIfAborted()
    const options = await syncAcpSessionOptions(ctx, link, acpSessionId, id, agent, config, selection,
      signal, opened.reusedLive ? prior : undefined)
    signal.throwIfAborted()
    this.live.set(id, { acpSessionId, link, linkIdentity: link.identity, cwd, replaceGen, native: bridged === null, ...options })
    return {
      link, acpSessionId, native: bridged === null, isFresh: opened.isFreshAcpSession,
      syncedCount: opened.isFreshAcpSession ? 0 : (saved?.syncedMessageCount ?? 0),
      settle: async (response: PromptResponse, aborted: boolean, nextSyncedCount: number) => {
        if (!aborted && (response.stopReason === 'end_turn' || response.stopReason === 'max_tokens')) {
          await commitSyncWatermark(sessionStore, id, saved, nextSyncedCount, {
            ...binding, ...selection, reasoningEffort: selection.reasoningEffort,
          })
        }
      },
    }
  }

  private ensureLink(bridged: ReturnType<typeof parseBridgedModelId>, effort: string | undefined, signal: AbortSignal) {
    if (!bridged) return this.deps.pool.ensureLink(signal)
    const runtime = getActiveProviderRuntime()
    if (!runtime) throw new Error('dsh-agy-acp: DSH model bridge (./provider) is disabled.')
    return runtime.ensureBridgedLink(bridged, effort, signal)
  }

  private async prepareMcp(agent: Agent): Promise<{ mcpServers?: McpServer[]; tenantKey?: string }> {
    const listCombinedTools = () => {
      const liveBridge = getActiveBridgeRuntime()
      const liveSubagents = getActiveSubagentsRuntime()
      const bridgeTools = liveBridge ? [...liveBridge.describeTools(agent, agent.id)] : []
      const subagentTools = liveSubagents ? [...liveSubagents.describeTools(agent, agent.id)] : []
      if (subagentTools.length === 0) return bridgeTools
      const seen = new Set(subagentTools.map((t) => t.name))
      return [...bridgeTools.filter((t) => !seen.has(t.name)), ...subagentTools]
    }
    if (listCombinedTools().length === 0) return {}
    const { mcpBridge } = this.deps
    await mcpBridge.start()
    const reg = mcpBridge.registerTenant({
      listTools: listCombinedTools,
      callTool: async (name, args, signal) => {
        const liveSubagents = getActiveSubagentsRuntime()
        if (liveSubagents?.ownsTool(name)) {
          return liveSubagents.callTool(agent.id, agent, name, args, signal)
        }
        const liveBridge = getActiveBridgeRuntime()
        if (!liveBridge) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'dsh-agy-acp/bridge is currently inactive.' }],
          }
        }
        return liveBridge.callTool(agent.id, agent, name, args, signal)
      },
    })
    return { tenantKey: reg.tenantKey, mcpServers: [{ type: 'http', name: 'dsh', url: reg.url, headers: [...reg.headers] }] }
  }
}
