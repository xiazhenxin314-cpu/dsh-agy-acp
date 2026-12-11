/**
 * Shapes the DSH-owned prompt an Antigravity (`agy-acp`) turn forwards:
 * 1. Delegates bridged section assembly (`dsh:soul`, `dsh:memory`, custom `.md`,
 *    `dsh:mcp-tools`, adapter guidance) to the active `@xiaoxia/dsh-agy-acp/bridge`
 *    runtime so Core has zero hardcoded third-party plugin knowledge.
 * 2. Filters `contexts` by name to drop unbridged DSH host-internal entries and
 *    unbridged `dsh-*` plugin runtime contexts while honoring active bridge
 *    adapter exemptions (`exemptRuntimePrefixes`).
 * 3. Guarantees AGY's built-in system prompt remains strictly at position 0.
 *
 * @module host/adapter/trajectory-prompt
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContextSnapshotSection } from '@deepseek-ai/dsh-llm'
import type { AssembleContext, AssembledContext, AssembledSection, PromptAssembly } from '@deepseek-ai/dsh-system-prompt'
import { renderContextSections, renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { getActiveBridgeRuntime } from '../bridge-host.js'
import type { McpBridgeToolDescriptor } from '../mcp/mcp-bridge.js'
import { getOptionalService } from '../service-lookup.js'

const UNBRIDGED_HOST_CONTEXT_NAMES = new Set([
  'sandbox:policy',
  'approval:policy',
  'app:web-surface',
  'plugin-clis',
])

export function filterAntigravityRuntimeContexts(
  contexts: readonly AssembledContext[],
  exemptPrefixes: readonly string[] = [],
): AssembledContext[] {
  const safePrefixes = Array.isArray(exemptPrefixes) ? exemptPrefixes : []
  return contexts.filter((entry) => {
    const name = entry?.name
    if (typeof name !== 'string' || !name) return true
    if (UNBRIDGED_HOST_CONTEXT_NAMES.has(name)) return false
    if (name.startsWith('dsh-')) {
      return safePrefixes.some((prefix) => name.startsWith(prefix))
    }
    return true
  })
}

interface SystemPromptLike {
  assemble(context: AssembleContext): Promise<PromptAssembly>
}

/** What one ACP turn forwards in `_meta.antigravity.systemPrompt.append`, as recorded. */
export interface AcpSystemPromptAssembly {
  readonly append: string
  readonly sections: readonly AssembledSection[]
  readonly forwardedTools: readonly McpBridgeToolDescriptor[]
  readonly renderedContexts: readonly ContextSnapshotSection[]
  readonly forwardedContexts: readonly string[]
  readonly sectionNames: readonly string[]
}

/**
 * Assemble the DSH-owned system prompt for one standalone ACP turn.
 *
 * When `@xiaoxia/dsh-agy-acp/bridge` is inactive or faults, degrades cleanly
 * to zero bridged tools / zero appended sections without failing the turn.
 */
export async function assembleAcpSystemPrompt(
  ctx: Context,
  agent: Agent,
  signal: AbortSignal | undefined,
): Promise<AcpSystemPromptAssembly> {
  const agentId = String(agent.id)
  const bridge = getActiveBridgeRuntime()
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

  const rawSections = assembly?.sections ?? []
  const rawContexts = assembly?.contexts ?? []
  let forwardedTools: readonly McpBridgeToolDescriptor[] = []
  let sections: readonly AssembledSection[] = []
  let exemptRuntimePrefixes: readonly string[] = []

  if (bridge) {
    try {
      forwardedTools = bridge.describeTools(agent, agentId)
    } catch (err) {
      ctx.logger?.warn(`dsh-agy-acp: bridge.describeTools failed; degrading cleanly: ${String(err)}`)
      forwardedTools = []
    }
    try {
      const composed = await bridge.assembleContext(ctx, agent, rawSections, forwardedTools, signal)
      sections = composed.sections
      exemptRuntimePrefixes = composed.exemptRuntimePrefixes
    } catch (err) {
      ctx.logger?.warn(`dsh-agy-acp: bridge.assembleContext failed; degrading cleanly: ${String(err)}`)
      sections = []
      exemptRuntimePrefixes = []
    }
  }

  const contexts = filterAntigravityRuntimeContexts(rawContexts, exemptRuntimePrefixes)
  const presented: PromptAssembly = {
    sections: [...sections],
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
