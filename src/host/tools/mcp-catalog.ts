/**
 * Whitelisted DSH tool catalog and execution adapter for AGY ACP MCP bridges.
 *
 * Both halves use the same live `ctx.tools` service in the calling Agent's
 * scope, and nothing else:
 * - Discovery lists what that scope resolves right now.
 * - Execution submits the call to `ctx.tools.execute()`, DSH's own batch entry
 *   point, so argument validation, approvals, guards, cancellation, timeout
 *   wrappers, `tools/post-execute` and `tools/result` are the registry's rather
 *   than this module's.
 *
 * Two properties are deliberate. `ToolBatchInput.log` is never passed: the ACP
 * bridge owns the trajectory, so the pipeline must not append a second
 * `tool/call` / `tool/result`. And no unscoped registry view is ever consulted,
 * so a tool an Agent's policy hid cannot be re-opened from the plugin's own
 * context: the lookup and the execution agree, or the call fails closed.
 *
 * @module host/tools/mcp-catalog
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ContentBlock, ToolCallBlock, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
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

/** Subpath plugin group that gates one bridged tool name. */
export type McpToolGroup = 'memory' | 'cordis' | 'present' | 'image-gen'

/**
 * Resolve the gating group of a bridged tool name.
 * A name outside {@link ALLOWED_MCP_TOOL_NAMES} belongs to no group and is never
 * bridged, so an unlisted or newly added DSH tool fails closed instead of
 * silently inheriting another group's switch.
 * @param name - candidate tool name.
 * @returns the owning group, or null when the name is not a known bridged tool.
 */
export function toolGroupOf(name: string): McpToolGroup | null {
  if (!name || !ALLOWED_TOOL_SET.has(name)) return null
  if (MEMORY_TOOL_SET.has(name)) return 'memory'
  if (CORDIS_TOOL_SET.has(name)) return 'cordis'
  if (PRESENT_TOOL_SET.has(name)) return 'present'
  if (IMAGE_GEN_TOOL_SET.has(name)) return 'image-gen'
  return null
}

export function isAllowedMcpToolName(name: string): boolean {
  if (!name || !name.trim()) return false
  return !EXCLUDED_TOOL_SET.has(name)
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

/** One settled batch outcome, narrowed to what the bridge forwards. */
export interface ToolBatchResultLike {
  readonly results: readonly {
    readonly result: {
      readonly isError: boolean
      readonly content: readonly ContentBlock[]
    }
  }[]
}

/** The subset of `ctx.tools` this catalog depends on. */
export interface ToolsServiceLike {
  getAll?(scope?: unknown): readonly ToolDefinition[]
  get?(name: string, scope?: unknown): ToolDefinition | undefined
  /**
   * DSH batch entry point: resolves every call from the scope's selected root
   * and runs the shared pre-execute policy, approval, guard, cancellation,
   * validation, and post-execute stages around the tool body. Called without
   * `log`, so no `tool/call` or `tool/result` is appended.
   */
  execute?(input: {
    readonly calls: readonly ToolCallBlock[]
    readonly signal: AbortSignal
    readonly agent?: Agent
  }): Promise<ToolBatchResultLike>
}

/**
 * Collect the tools one Agent's scope resolves, and nothing else.
 * The Agent is passed as the viewing scope on every lookup, so scoped
 * restrictions, shadowing and preset limits decide the result. The unscoped
 * view is never consulted: it would hand back tools an explicit per-Agent
 * policy removed.
 * @param service - the tools service reached through `agent.ctx`.
 * @param agent - the viewing scope.
 * @param into - destination map, filled without overwriting earlier entries.
 */
export function collectAgentScopedTools(
  service: ToolsServiceLike | undefined,
  agent: Agent,
  into: Map<string, ToolDefinition>,
): void {
  if (!service) return
  try {
    const all = service.getAll?.(agent)
    if (Array.isArray(all)) {
      for (const tool of all) {
        if (tool && isAllowedMcpToolName(tool.name) && !into.has(tool.name)) {
          into.set(tool.name, tool)
        }
      }
    }
  } catch {
    // The scoped listing can be unavailable (unloaded root, ambiguous name);
    // individual lookups below stay scoped and fail closed as well.
  }

  for (const name of ALLOWED_MCP_TOOL_NAMES) {
    if (into.has(name)) continue
    try {
      const found = service.get?.(name, agent)
      if (found && isAllowedMcpToolName(found.name)) {
        into.set(name, found)
      }
    } catch {
      // Ignore individual lookup errors.
    }
  }
}

export class McpToolCatalog {
  constructor(
    private readonly ctx: Context,
    private readonly config?: Partial<AgyAcpPluginConfig>,
  ) {}

  isToolAllowedForSession(name: string, dshSessionId: string | undefined): boolean {
    if (!isAllowedMcpToolName(name)) return false
    switch (toolGroupOf(name)) {
      case 'memory':
        return isMemoryPluginEnabled() && (this.config?.soulMemoryEnabled?.get?.() ?? true)
      case 'cordis': {
        const defaultEnabled = this.config?.cordisDefaultEnabled?.get?.() ?? false
        return isSessionCordisEnabled(dshSessionId, defaultEnabled)
      }
      case 'present':
        return isPresentPluginEnabled() && (this.config?.presentEnabled?.get?.() ?? true)
      case 'image-gen':
        return isImageGenPluginEnabled()
      default:
        return false
    }
  }

  /**
   * Returns concise `<dsh_image_gen>` guidance ONLY when `./image-gen` is active AND
   * at least one `IMAGE_GEN_TOOL_NAMES` tool is bridged for the session.
   * When the caller passes the list it actually bridges for the Agent (the
   * result of {@link describeForAgent}), guidance claims only tools on that
   * list; otherwise it falls back to the per-session switch that `callTool`
   * applies. Nothing is claimed for a tool the Agent cannot call.
   * @param sessionId - session key used by the per-session switches.
   * @param bridged - descriptors forwarded for this Agent, when already known.
   */
  getImageGenGuidance(sessionId?: string, bridged?: readonly McpBridgeToolDescriptor[]): string | null {
    if (!isImageGenPluginEnabled()) return null
    const forwarded = bridged && new Set(bridged.map((descriptor) => descriptor.name.replace(/^mcp_dsh_/, '')))
    const isBridged = (name: string): boolean => forwarded ? forwarded.has(name) : this.isToolAllowedForSession(name, sessionId)
    const imageGenNames = IMAGE_GEN_TOOL_NAMES.filter(isBridged)
    if (imageGenNames.length === 0) return null

    const mcpNames = imageGenNames.map((name) => `mcp_dsh_${name}`)
    const hasPresent = isBridged('present')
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

  /**
   * The live tools service that governs one Agent, asked in that Agent's scope.
   * `ctx.tools` is one instance for every scope, so the same service answers the
   * availability probe and the execution below; only the scope argument makes
   * the answer Agent-specific. The plugin's own context is used only when no
   * Agent context is reachable, and only for a scoped lookup.
   * @param agent - calling Agent.
   * @returns the tools service, or undefined when none is loaded.
   */
  private toolsServiceFor(agent: Agent): ToolsServiceLike | undefined {
    return getOptionalService<ToolsServiceLike>(agent.ctx, 'tools')
      ?? getOptionalService<ToolsServiceLike>(this.ctx, 'tools')
  }

  /**
   * Resolve the definitions this plugin may offer one session, from the live
   * service in the Agent's own scope. There is no unscoped fallback: a scope
   * that exposes nothing bridges nothing.
   * @param dshSessionId - session key used by the per-session switches.
   * @param agent - viewing Agent; without one nothing is offered.
   * @returns allowed definitions by name, already filtered by group and config.
   */
  private resolveAvailableDefinitions(
    dshSessionId: string | undefined,
    agent?: Agent,
  ): Map<string, ToolDefinition> {
    const available = new Map<string, ToolDefinition>()
    if (!agent) return available
    const found = new Map<string, ToolDefinition>()
    collectAgentScopedTools(this.toolsServiceFor(agent), agent, found)
    for (const [name, def] of found) {
      if (this.isToolAllowedForSession(name, dshSessionId)) {
        available.set(name, def)
      }
    }
    return available
  }

  describeForAgent(agent: Agent | undefined, dshSessionId?: string): McpBridgeToolDescriptor[] {
    const effectiveSessionId = dshSessionId ?? agent?.id
    const defs = this.resolveAvailableDefinitions(effectiveSessionId, agent)
    return [...defs.values()].map(toMcpDescriptor)
  }

  /**
   * Run one bridged tool call through `ctx.tools.execute()` in the calling
   * Agent's scope.
   * The single input call carries no `log` step, so the bridge keeps sole
   * ownership of the trajectory: the pipeline emits `tools/result` once (which
   * is what records `deliverables/presented`) and appends no `tool/call` or
   * `tool/result`. Argument validation, approvals, guards, timeout wrappers,
   * `tools/post-execute`, and cancellation stay the registry's, never this
   * module's. Nothing is executed locally: a name the Agent's scope does not
   * resolve is refused instead of falling back to a captured snapshot or to a
   * direct tool body call.
   * @param dshSessionId - session key used by the per-session switches.
   * @param agent - calling Agent; required, because resolution, policy and
   *   `tools/result` observers are all Agent-scoped.
   * @param name - bridged tool name.
   * @param args - parsed MCP arguments.
   * @param signal - caller cancellation, forwarded to the batch.
   * @returns model-facing content blocks translated to MCP content.
   */
  async callTool(
    dshSessionId: string | undefined,
    agent: Agent | undefined,
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<McpBridgeCallResult> {
    const rejected = this.rejectUnauthorized(dshSessionId, agent, name)
    if (rejected) return rejected
    const caller = agent as Agent

    const service = this.toolsServiceFor(caller)
    if (!service?.execute) return failure(`Tool "${name}" is unavailable: no tools service is loaded.`)
    // Same service, same scope as the listing: what the Agent cannot call, the
    // bridge does not call either. A throwing lookup (ambiguous composition)
    // fails this call instead of widening the search.
    let definition: ToolDefinition | undefined
    try {
      definition = service.get?.(name, caller)
    } catch (err) {
      return failure(`Tool "${name}" cannot run: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (!definition || definition.name !== name || !isAllowedMcpToolName(definition.name)) {
      return unavailable(name)
    }

    let argumentsText: string
    try {
      const encoded = JSON.stringify(args ?? {})
      if (typeof encoded !== 'string') throw new TypeError('not serializable')
      argumentsText = encoded
    } catch {
      return failure(`Tool "${name}" arguments are not JSON-serializable.`)
    }

    const call: ToolCallBlock = {
      type: 'tool-call',
      id: brandString<ToolCallId>(`mcp-${randomUUID()}`),
      name: definition.name,
      arguments: argumentsText,
    }

    try {
      // No `log`: the ACP trajectory is the only durable record of this call.
      const batch = await service.execute({ calls: [call], signal, agent: caller })
      const outcome = batch.results[0]?.result
      if (outcome === undefined) return failure(`Tool "${name}" produced no result.`)
      const content = await renderBlocksToMcpContent(this.ctx, outcome.content, signal)
      return outcome.isError ? { isError: true, content } : { content }
    } catch (err) {
      // A drained internal batch failure: report it as a failed call.
      return failure(err instanceof Error ? err.message : String(err))
    }
  }

  /** Gate one call by name, enablement, and Agent scope before dispatch. */
  private rejectUnauthorized(
    dshSessionId: string | undefined,
    agent: Agent | undefined,
    name: string,
  ): McpBridgeCallResult | undefined {
    if (!isAllowedMcpToolName(name) || !this.isToolAllowedForSession(name, dshSessionId)) {
      return failure(`Tool "${name}" is not enabled for this session.`)
    }
    if (agent === undefined) {
      return failure(`Tool "${name}" requires a harness Agent scope and cannot run unattached.`)
    }
    return undefined
  }
}

/** Fail-closed result for a call this catalog refuses to dispatch. */
function failure(text: string): McpBridgeCallResult {
  return { isError: true, content: [{ type: 'text', text }] }
}

/** Result for a name the Agent's scope does not expose. */
function unavailable(name: string): McpBridgeCallResult {
  return failure(`Tool "${name}" is unavailable in this harness session.`)
}
