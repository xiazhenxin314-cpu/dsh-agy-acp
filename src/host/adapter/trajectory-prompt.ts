/**
 * Shapes the DSH-owned prompt an Antigravity (`agy-acp`) turn forwards:
 * 1. Replaces `sections` with the exact verbatim forwarded prefix
 *    (`dsh:soul` -> `dsh:memory` -> `dsh:mcp-tools` -> `dsh:image-gen`) so DSH
 *    Trajectory matches `_meta.antigravity.systemPrompt.append` 1:1 while AGY's
 *    built-in system prompt remains strictly first.
 * 2. Surgically filters `contexts` by name to drop only unbridged DSH host-internal
 *    entries (`sandbox:policy`, `approval:policy`, `app:web-surface`, `plugin-clis`,
 *    and `dsh-image-gen:*` when `./image-gen` is inactive), preserving all
 *    user-defined and time/post-user-prompt runtime contexts without suppression.
 * 3. Assembles that same prefix for a standalone ACP turn through the real DSH
 *    `systemPrompt` service, since no model loop runs to emit the waterfall.
*
* @module host/adapter/trajectory-prompt
*/

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContextSnapshotSection } from '@deepseek-ai/dsh-llm'
import type { AssembleContext, AssembledContext, AssembledSection, PromptAssembly } from '@deepseek-ai/dsh-system-prompt'
import { renderContextSections, renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { AGY_PROVIDER_ID } from '../../shared/constants.js'
import type { AgyAcpPluginConfig } from '../config.js'
import type { McpBridgeToolDescriptor } from '../mcp/mcp-bridge.js'
import { getOptionalService } from '../service-lookup.js'
import { getCapturedPromptSections, isImageGenPluginEnabled, isMemoryPluginEnabled } from '../submodules/registry.js'
import type { McpToolCatalog } from '../tools/mcp-catalog.js'
import { buildForwardedSystemPromptParts } from './prompt-parts.js'

const SECTION_ORDER_BY_ID: Readonly<Record<string, number>> = {
  'dsh:soul': 0,
  'dsh:memory': 10,
  'dsh:mcp-tools': 20,
  'dsh:image-gen': 30,
}

// Real upstream context names (0.2.3-alpha.3). DSH sandbox and approval policy
// describe DSH-native tool semantics; an ACP turn runs the agent's own tools with
// its own approval flow, so those paragraphs are not forwarded and must not be
// recorded as seen either.
const UNBRIDGED_HOST_CONTEXT_NAMES = new Set([
  'sandbox:policy',
  'approval:policy',
  'app:web-surface',
  'plugin-clis',
])

export function filterAntigravityRuntimeContexts(
  contexts: readonly AssembledContext[],
  imageGenActive: boolean,
): AssembledContext[] {
  return contexts.filter((entry) => {
    const name = entry?.name
    if (typeof name !== 'string' || !name) return true
    if (UNBRIDGED_HOST_CONTEXT_NAMES.has(name)) return false
    if (!imageGenActive && name.startsWith('dsh-image-gen:')) return false
    return true
  })
}

export function filterAntigravityTrajectorySections(
  sections: readonly AssembledSection[],
  tools: readonly McpBridgeToolDescriptor[],
  memoryEnabled: boolean,
  imageGenDefaultHint?: string | null,
): AssembledSection[] {
  const soulSection = memoryEnabled
    ? sections.find((section) => section.name === 'deployment:soul' && !section.retire)
    : undefined
  const memorySection = memoryEnabled
    ? sections.find((section) => section.name === 'deployment:memory' && !section.retire)
    : undefined

  const parts = buildForwardedSystemPromptParts({
    soul: soulSection?.text ?? null,
    memory: memorySection?.text ?? null,
    mcpDescriptors: tools,
    imageGenDefaultHint: imageGenDefaultHint ?? null,
  })

  if (parts.length === 0) {
    return []
  }

  return parts.map((part, idx) => ({
    name: part.id,
    order: SECTION_ORDER_BY_ID[part.id] ?? 100 + idx,
    text: part.content,
    interpolate: false,
  }))
}

/** The slice of the DSH `systemPrompt` service one ACP turn needs. */
interface SystemPromptLike {
  assemble(context: AssembleContext): Promise<PromptAssembly>
}

/** Sections captured by the memory subpath, used only when the service is absent. */
function capturedFallbackSections(agentId: string, memoryEnabled: boolean): AssembledSection[] {
  if (!memoryEnabled) return []
  const captured = getCapturedPromptSections(agentId)
  const sections: AssembledSection[] = []
  if (captured?.soul) sections.push({ name: 'deployment:soul', order: 0, text: captured.soul, interpolate: false })
  if (captured?.memory) sections.push({ name: 'deployment:memory', order: 10, text: captured.memory, interpolate: false })
  return sections
}

/** What one ACP turn forwards in `_meta.antigravity.systemPrompt.append`, as recorded. */
export interface AcpSystemPromptAssembly {
  /** Exact text forwarded to the agent; empty when nothing is forwarded. */
  readonly append: string
  /** Ordered forwarded system-prompt sections matching `append` verbatim. */
  readonly sections: readonly AssembledSection[]
  /** Exact bridged Loopback MCP tool descriptors exposed for this session. */
  readonly forwardedTools: readonly McpBridgeToolDescriptor[]
  /** Filtered runtime-context sections rendered for `<system-reminder>` snapshots. */
  readonly renderedContexts: readonly ContextSnapshotSection[]
  /** Runtime-context names whose text reaches the agent, in snapshot order. */
  readonly forwardedContexts: readonly string[]
  /** Forwarded prompt-section names, in send order. */
  readonly sectionNames: readonly string[]
}

/**
 * Assemble the DSH-owned system prompt for one standalone ACP turn.
 *
 * A standalone ACP turn never runs the native model loop, so the
 * `system-prompt/assemble` waterfall does not run by itself and nothing is
 * captured. This asks the real DSH {@link SystemPrompt} service to assemble for
 * this agent and session — no model call, no tools, no admission — which also
 * fires the memory subpath's capture listener, then applies the same forwarding
 * filter the trajectory path uses, so the rendered `append` and the recorded
 * trajectory are the same text by construction.
 *
 * It reports only DSH-owned material that is actually forwarded. The agent's own
 * built-in instructions are private to it and are never claimed here.
 * @param ctx - host context holding `systemPrompt` (absent in minimal profiles).
 * @param agent - agent whose Session is about to run an ACP turn.
 * @param signal - cancellation for the assembly.
 * @param mcpCatalog - source of the bridged MCP tool names and the image-gen hint.
 * @param config - plugin config; `soulMemoryEnabled` gates soul/memory forwarding.
 * @returns the forwarded text plus the names the driver may log.
 */
export async function assembleAcpSystemPrompt(
  ctx: Context,
  agent: Agent,
  signal: AbortSignal | undefined,
  mcpCatalog: McpToolCatalog,
  config: Partial<AgyAcpPluginConfig>,
): Promise<AcpSystemPromptAssembly> {
  const agentId = String(agent.id)
  const memoryEnabled = isMemoryPluginEnabled() && (config.soulMemoryEnabled?.get?.() ?? true)
  const service = getOptionalService<SystemPromptLike>(ctx, 'systemPrompt')
    ?? getOptionalService<SystemPromptLike>((agent as unknown as { ctx?: unknown }).ctx, 'systemPrompt')

  let assembly: PromptAssembly | undefined
  if (service && typeof service.assemble === 'function') {
    assembly = await service.assemble({
      agent,
      session: agent.session,
      scope: agent,
      ...(signal ? { signal } : {}),
    })
  }

  const rawSections = assembly?.sections ?? capturedFallbackSections(agentId, memoryEnabled)
  const rawContexts = assembly?.contexts ?? []
  const forwardedTools = typeof mcpCatalog?.describeForAgent === 'function'
    ? mcpCatalog.describeForAgent(agent, agentId)
    : []
  const imageGenGuidance = typeof mcpCatalog?.getImageGenGuidance === 'function'
    ? mcpCatalog.getImageGenGuidance(agentId, forwardedTools)
    : null
  const sections = filterAntigravityTrajectorySections(
    rawSections,
    forwardedTools,
    memoryEnabled,
    imageGenGuidance,
  )
  const contexts = filterAntigravityRuntimeContexts(rawContexts, isImageGenPluginEnabled())
  const presented: PromptAssembly = {
    sections,
    contexts,
    variables: assembly?.variables ?? {},
    tools: [],
    systemUpdates: () => [],
  }

  const renderedContexts = renderContextSections(presented)
  return {
    append: renderPrompt(presented),
    sections,
    forwardedTools,
    renderedContexts,
    forwardedContexts: renderedContexts.map((section) => section.name),
    sectionNames: sections.map((section) => section.name),
  }
}
