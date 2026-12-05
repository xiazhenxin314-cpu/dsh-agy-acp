/**
 * Whitelisted DSH tool catalog and execution adapter for AGY ACP MCP bridges.
 * Holds pre-restrict per-agent tool snapshots, filters by active subpath plugins
 * & config toggles, excludes `run_code`, and dispatches tool executions cleanly.
 *
 * @module host/tools/mcp-catalog
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ContentBlock, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition, ToolExecutionToken, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  CORDIS_MCP_TOOL_NAMES,
  EXCLUDED_MCP_TOOL_NAMES,
  MEMORY_MCP_TOOL_NAMES,
  PRESENT_MCP_TOOL_NAMES,
} from '../../shared/constants.js'
import type { AgyAcpPluginConfig } from '../config.js'
import type { McpBridgeCallResult, McpBridgeContent, McpBridgeToolDescriptor } from '../mcp/mcp-bridge.js'
import { getOptionalService } from '../service-lookup.js'
import {
  isMemoryPluginEnabled,
  isPresentPluginEnabled,
  isSessionCordisEnabled,
} from '../submodules/registry.js'

export const ALLOWED_MCP_TOOL_NAMES: readonly string[] = [
  ...MEMORY_MCP_TOOL_NAMES,
  ...CORDIS_MCP_TOOL_NAMES,
  ...PRESENT_MCP_TOOL_NAMES,
]

const MEMORY_TOOL_SET = new Set<string>(MEMORY_MCP_TOOL_NAMES)
const CORDIS_TOOL_SET = new Set<string>(CORDIS_MCP_TOOL_NAMES)
const PRESENT_TOOL_SET = new Set<string>(PRESENT_MCP_TOOL_NAMES)
const ALLOWED_TOOL_SET = new Set<string>(ALLOWED_MCP_TOOL_NAMES)
const EXCLUDED_TOOL_SET = new Set<string>(EXCLUDED_MCP_TOOL_NAMES)

const capturedAgentTools = new Map<string, ReadonlyMap<string, ToolDefinition>>()

export function isAllowedMcpToolName(name: string): boolean {
  return ALLOWED_TOOL_SET.has(name) && !EXCLUDED_TOOL_SET.has(name)
}

export function setCapturedAgentTools(agentId: string, tools: ReadonlyMap<string, ToolDefinition>): void {
  if (!agentId) return
  const filtered = new Map<string, ToolDefinition>()
  for (const [name, def] of tools) {
    if (isAllowedMcpToolName(name) && isAllowedMcpToolName(def.name)) {
      filtered.set(name, def)
    }
  }
  if (filtered.size === 0) {
    capturedAgentTools.delete(agentId)
    return
  }
  capturedAgentTools.set(agentId, filtered)
}

export function getCapturedAgentTools(agentId: string | undefined): ReadonlyMap<string, ToolDefinition> | undefined {
  return agentId ? capturedAgentTools.get(agentId) : undefined
}

export function clearCapturedAgentTools(agentId: string): void {
  capturedAgentTools.delete(agentId)
}

export function clearAllCapturedAgentTools(): void {
  capturedAgentTools.clear()
}

function toInputSchema(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { type: 'object', properties: {} }
  }
  const cloned = structuredClone(raw) as Record<string, unknown>
  if (cloned.type === undefined) {
    cloned.type = 'object'
  }
  if (cloned.properties === undefined && cloned.type === 'object') {
    cloned.properties = {}
  }
  return cloned
}

function toMcpDescriptor(tool: ToolDefinition): McpBridgeToolDescriptor {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: toInputSchema(tool.parameters),
  }
}

function renderBlocksToMcpContent(blocks: readonly ContentBlock[]): McpBridgeContent[] {
  const out: McpBridgeContent[] = []
  for (const block of blocks) {
    if (block.type === 'text') {
      out.push({ type: 'text', text: block.text })
    } else if (block.type === 'image') {
      const img = block as unknown as { data?: unknown; mimeType?: unknown }
      if (typeof img.data === 'string' && typeof img.mimeType === 'string') {
        out.push({ type: 'image', data: img.data, mimeType: img.mimeType })
      } else {
        out.push({ type: 'text', text: JSON.stringify(block) })
      }
    } else {
      out.push({ type: 'text', text: JSON.stringify(block) })
    }
  }
  return out
}

function formatToolResult(tool: ToolDefinition, args: Record<string, unknown>, value: unknown): McpBridgeCallResult {
  if (typeof tool.output?.render === 'function') {
    try {
      const rendered = tool.output.render(args, value as JsonValue)
      if (Array.isArray(rendered) && rendered.length > 0) {
        return { content: renderBlocksToMcpContent(rendered) }
      }
    } catch {
      // Fallback to JSON stringification when custom renderer fails.
    }
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null, null, 2)
  return { content: [{ type: 'text', text }] }
}

function maybeRecordPresentedDeliverables(agent: Agent | undefined, callId: ToolCallId, result: unknown): void {
  if (!agent?.session || !result || typeof result !== 'object') return
  const payload = result as { turn?: unknown; files?: unknown }
  if (typeof payload.turn !== 'number' || !Array.isArray(payload.files)) return

  const session = agent.session as unknown as {
    append?: (type: string, data: unknown) => unknown
    snapshotEvents?: () => readonly { type?: string; data?: { callId?: unknown } }[]
  }
  if (typeof session.append !== 'function') return

  if (typeof session.snapshotEvents === 'function') {
    try {
      const alreadyRecorded = session.snapshotEvents().some(
        (evt) => evt.type === 'deliverables/presented' && evt.data?.callId === callId,
      )
      if (alreadyRecorded) return
    } catch {
      // Proceed to append if snapshot read is unavailable.
    }
  }

  session.append('deliverables/presented', {
    turn: payload.turn,
    callId,
    files: payload.files,
  })
}

export interface ToolsServiceLike {
  getAll?(scope?: unknown): readonly ToolDefinition[]
  get?(name: string, scope?: unknown): ToolDefinition | undefined
}

function collectFromToolsService(service: ToolsServiceLike | undefined, scope: unknown, into: Map<string, ToolDefinition>): void {
  if (!service) return
  try {
    const all = service.getAll?.(scope)
    if (Array.isArray(all)) {
      for (const tool of all) {
        if (tool && isAllowedMcpToolName(tool.name) && !into.has(tool.name)) {
          into.set(tool.name, tool)
        }
      }
    }
  } catch {
    // Root registry might be unavailable or restricted; fall back to individual lookups.
  }

  for (const name of ALLOWED_MCP_TOOL_NAMES) {
    if (into.has(name)) continue
    try {
      const found = service.get?.(name, scope)
      if (found && isAllowedMcpToolName(found.name)) {
        into.set(name, found)
      }
    } catch {
      // Ignore individual lookup errors.
    }
  }
}

export function snapshotAllowedTools(
  agentTools: ToolsServiceLike | undefined,
  rootTools: ToolsServiceLike | undefined,
  agent: Agent,
): Map<string, ToolDefinition> {
  const snapshot = new Map<string, ToolDefinition>()
  collectFromToolsService(agentTools, agent, snapshot)
  collectFromToolsService(rootTools, undefined, snapshot)
  return snapshot
}

export class McpToolCatalog {
  constructor(
    private readonly ctx: Context,
    private readonly config?: Partial<AgyAcpPluginConfig>,
  ) {}

  isToolAllowedForSession(name: string, dshSessionId: string | undefined): boolean {
    if (!isAllowedMcpToolName(name)) return false

    if (MEMORY_TOOL_SET.has(name)) {
      return isMemoryPluginEnabled() && (this.config?.soulMemoryEnabled?.get?.() ?? true)
    }
    if (CORDIS_TOOL_SET.has(name)) {
      const defaultEnabled = this.config?.cordisDefaultEnabled?.get?.() ?? false
      return isSessionCordisEnabled(dshSessionId, defaultEnabled)
    }
    if (PRESENT_TOOL_SET.has(name)) {
      return isPresentPluginEnabled() && (this.config?.presentEnabled?.get?.() ?? true)
    }
    return false
  }

  private resolveAvailableDefinitions(
    dshSessionId: string | undefined,
    agent?: Agent,
  ): Map<string, ToolDefinition> {
    const available = new Map<string, ToolDefinition>()
    const captured = getCapturedAgentTools(dshSessionId)
    if (captured) {
      for (const [name, def] of captured) {
        if (this.isToolAllowedForSession(name, dshSessionId)) {
          available.set(name, def)
        }
      }
    } else if (agent) {
      const agentTools = getOptionalService<ToolsServiceLike>(agent.ctx, 'tools')
      if (agentTools) {
        const agentSnapshot = new Map<string, ToolDefinition>()
        collectFromToolsService(agentTools, agent, agentSnapshot)
        for (const [name, def] of agentSnapshot) {
          if (this.isToolAllowedForSession(name, dshSessionId)) {
            available.set(name, def)
          }
        }
      }
    }

    const rootTools = getOptionalService<ToolsServiceLike>(this.ctx, 'tools')
    if (rootTools) {
      const rootSnapshot = new Map<string, ToolDefinition>()
      collectFromToolsService(rootTools, undefined, rootSnapshot)
      for (const [name, def] of rootSnapshot) {
        if (!available.has(name) && this.isToolAllowedForSession(name, dshSessionId)) {
          available.set(name, def)
        }
      }
    }

    return available
  }

  listDescriptorsForSession(dshSessionId: string | undefined): McpBridgeToolDescriptor[] {
    const defs = this.resolveAvailableDefinitions(dshSessionId)
    return [...defs.values()].map(toMcpDescriptor)
  }

  describeForAgent(agent: Agent | undefined, dshSessionId?: string): McpBridgeToolDescriptor[] {
    const effectiveSessionId = dshSessionId ?? agent?.id
    const defs = this.resolveAvailableDefinitions(effectiveSessionId, agent)
    return [...defs.values()].map(toMcpDescriptor)
  }

  async callTool(
    dshSessionId: string | undefined,
    agent: Agent | undefined,
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<McpBridgeCallResult> {
    if (!isAllowedMcpToolName(name) || !this.isToolAllowedForSession(name, dshSessionId)) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Tool "${name}" is not enabled for this session.` }],
      }
    }

    const tool = this.resolveAvailableDefinitions(dshSessionId).get(name)
    if (!tool) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Tool "${name}" is unavailable in this harness session.` }],
      }
    }

    const callId = brandString<ToolCallId>(`mcp-${randomUUID()}`)
    const exec: ToolRunContext = {
      callId,
      rootCallId: callId,
      token: Symbol(`mcp:${name}`) as ToolExecutionToken,
      name: tool.name,
      arguments: args,
      ...(agent !== undefined ? { agent } : {}),
      definition: tool,
      signal,
      deferContext() {},
      concludeTurn() {},
    }

    try {
      const result = await tool.execute(args, exec)
      if (tool.name === 'present') {
        maybeRecordPresentedDeliverables(agent, callId, result)
      }
      return formatToolResult(tool, args, result)
    } catch (err) {
      return {
        isError: true,
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
      }
    }
  }
}
