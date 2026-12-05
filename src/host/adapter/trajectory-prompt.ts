/**
 * Filters `system-prompt/assemble` sections for `agy-acp` sessions so DSH Trajectory
 * truthfully shows verbatim ONLY what `_meta.antigravity.systemPrompt.append` sends
 * (`dsh:soul`, `dsh:memory`, `dsh:mcp-tools`, `dsh:image-gen`), stripping unforwarded
 * DSH identity/tool/skill prompts and emitting `[]` when nothing is forwarded.
 *
 * @module host/adapter/trajectory-prompt
 */

import type { Context } from '@deepseek-ai/cordis'
import type { AssembledSection, PromptPresentation } from '@deepseek-ai/dsh-system-prompt'
import { AGY_PROVIDER_ID } from '../../shared/constants.js'
import type { AgyAcpPluginConfig } from '../config.js'
import type { McpBridgeToolDescriptor } from '../mcp/mcp-bridge.js'
import { isMemoryPluginEnabled } from '../submodules/registry.js'
import type { McpToolCatalog } from '../tools/mcp-catalog.js'
import { buildForwardedSystemPromptParts } from './prompt-parts.js'

const SECTION_ORDER_BY_ID: Readonly<Record<string, number>> = {
  'dsh:soul': 0,
  'dsh:memory': 10,
  'dsh:mcp-tools': 20,
  'dsh:image-gen': 30,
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

export function installAntigravityTrajectoryPromptFilter(
  ctx: Context,
  config: Partial<AgyAcpPluginConfig>,
  mcpCatalog: McpToolCatalog,
): () => void {
  return ctx.on('system-prompt/assemble', async (assembly: PromptPresentation, context, next) => {
    const result = (await next()) ?? assembly
    const provider = context?.modelSelection?.provider ?? context?.agent?.model?.current?.()?.provider
    if (provider !== AGY_PROVIDER_ID) {
      return result
    }

    const agent = context?.agent
    const sessionId = context?.session?.id ?? agent?.id
    const memoryEnabled = isMemoryPluginEnabled() && (config.soulMemoryEnabled?.get?.() ?? true)
    const tools = mcpCatalog.describeForAgent(agent, sessionId)
    const imageGenDefaultHint = mcpCatalog.getImageGenGuidance(sessionId)
    const rawSections = Array.isArray(result?.sections) ? result.sections : []

    return {
      ...result,
      sections: filterAntigravityTrajectorySections(rawSections, tools, memoryEnabled, imageGenDefaultHint),
    }
  }, { prepend: true })
}
