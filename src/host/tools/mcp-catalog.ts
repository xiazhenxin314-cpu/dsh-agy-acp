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
  IMAGE_GEN_TOOL_NAMES,
  MEMORY_MCP_TOOL_NAMES,
  PRESENT_MCP_TOOL_NAMES,
} from '../../shared/constants.js'
import type { AgyAcpPluginConfig } from '../config.js'
import type { McpBridgeCallResult, McpBridgeContent, McpBridgeToolDescriptor } from '../mcp/mcp-bridge.js'
import { getOptionalService } from '../service-lookup.js'
import {
  isImageGenPluginEnabled,
  isMemoryPluginEnabled,
  isPresentPluginEnabled,
  isSessionCordisEnabled,
} from '../submodules/registry.js'

export const ALLOWED_MCP_TOOL_NAMES: readonly string[] = [
  ...MEMORY_MCP_TOOL_NAMES,
  ...CORDIS_MCP_TOOL_NAMES,
  ...PRESENT_MCP_TOOL_NAMES,
  ...IMAGE_GEN_TOOL_NAMES,
]

const MEMORY_TOOL_SET = new Set<string>(MEMORY_MCP_TOOL_NAMES)
const CORDIS_TOOL_SET = new Set<string>(CORDIS_MCP_TOOL_NAMES)
const PRESENT_TOOL_SET = new Set<string>(PRESENT_MCP_TOOL_NAMES)
const IMAGE_GEN_TOOL_SET = new Set<string>(IMAGE_GEN_TOOL_NAMES)
const ALLOWED_TOOL_SET = new Set<string>(ALLOWED_MCP_TOOL_NAMES)
const EXCLUDED_TOOL_SET = new Set<string>(EXCLUDED_MCP_TOOL_NAMES)

const capturedAgentTools = new Map<string, ReadonlyMap<string, ToolDefinition>>()

export function isAllowedMcpToolName(name: string): boolean {
  if (!name || !name.trim()) return false
  return !EXCLUDED_TOOL_SET.has(name)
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

interface AttachmentStoreLike {
  readImage?(ref: unknown, signal?: AbortSignal): Promise<{ ref?: { mediaType?: string }; data: Uint8Array }>
}

async function renderBlocksToMcpContent(
  ctx: Context,
  blocks: readonly ContentBlock[],
  signal?: AbortSignal,
): Promise<McpBridgeContent[]> {
  const out: McpBridgeContent[] = []
  const attachments = getOptionalService<AttachmentStoreLike>(ctx, 'attachments')

  for (const block of blocks) {
    if (block.type === 'text') {
      out.push({ type: 'text', text: block.text })
    } else if (block.type === 'image') {
      const img = block as unknown as {
        data?: unknown
        mimeType?: unknown
        attachment?: { attachmentId?: unknown; mediaType?: unknown }
      }
      if (typeof img.data === 'string' && typeof img.mimeType === 'string') {
        out.push({ type: 'image', data: img.data, mimeType: img.mimeType })
      } else if (img.attachment && typeof img.attachment === 'object') {
        let converted = false
        if (typeof attachments?.readImage === 'function') {
          try {
            const stored = await attachments.readImage(img.attachment, signal)
            if (stored?.data && stored.data.byteLength > 0) {
              const base64 = Buffer.from(stored.data).toString('base64')
              const mimeType =
                (typeof stored.ref?.mediaType === 'string' && stored.ref.mediaType)
                || (typeof img.attachment.mediaType === 'string' && img.attachment.mediaType)
                || 'image/png'
              out.push({ type: 'image', data: base64, mimeType })
              converted = true
            }
          } catch {
            // Fall through to concise text fallback when attachment read fails.
          }
        }
        if (!converted) {
          const attId = typeof img.attachment.attachmentId === 'string' ? img.attachment.attachmentId : 'unknown'
          const mime = typeof img.attachment.mediaType === 'string' ? img.attachment.mediaType : 'image'
          out.push({ type: 'text', text: `[image attachment: ${attId} (${mime})]` })
        }
      } else {
        out.push({ type: 'text', text: JSON.stringify(block) })
      }
    } else {
      out.push({ type: 'text', text: JSON.stringify(block) })
    }
  }
  return out
}

async function formatToolResult(
  ctx: Context,
  tool: ToolDefinition,
  args: Record<string, unknown>,
  value: unknown,
  signal?: AbortSignal,
): Promise<McpBridgeCallResult> {
  if (typeof tool.output?.render === 'function') {
    try {
      const rendered = tool.output.render(args, value as JsonValue)
      if (Array.isArray(rendered) && rendered.length > 0) {
        return { content: await renderBlocksToMcpContent(ctx, rendered, signal) }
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
    if (IMAGE_GEN_TOOL_SET.has(name)) {
      return isImageGenPluginEnabled()
    }
    return false
  }

  /**
   * Returns concise `<dsh_image_gen>` guidance ONLY when `./image-gen` is active AND
   * at least one `IMAGE_GEN_TOOL_NAMES` tool is bridged for the session.
   */
  getImageGenGuidance(sessionId?: string): string | null {
    if (!isImageGenPluginEnabled()) return null
    const descriptors = this.listDescriptorsForSession(sessionId)
    const imageGenTools = descriptors.filter((d) => IMAGE_GEN_TOOL_SET.has(d.name))
    if (imageGenTools.length === 0) return null

    const mcpNames = imageGenTools.map((d) => `mcp_dsh_${d.name}`)
    const hasPresent = descriptors.some((d) => d.name === 'present')
    const lines = [
      `DSH image generation MCP tools available: ${mcpNames.join(', ')}.`,
      'Omit optional provider, model, and unused fields unless the user explicitly specifies them.',
      'For `chatgpt-sub`, strictly FORBID passing `image_size` (only `size` or `aspect_ratio` is accepted, at most one).',
      'When calling `mcp_dsh_edit_image`, pass `source_attachment_id` or `source_path` from prior tool output (`Attachment ID` / `savedTo`).',
    ]
    if (hasPresent) {
      lines.push('To display a generated image as a native deliverable card in DSH Chat, call `mcp_dsh_present` with the returned `savedTo` file path.')
    }
    return lines.join('\n')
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
      return await formatToolResult(this.ctx, tool, args, result, signal)
    } catch (err) {
      return {
        isError: true,
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
      }
    }
  }
}
