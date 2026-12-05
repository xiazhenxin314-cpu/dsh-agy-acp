/**
 * Filters `system-prompt/assemble` output for `agy-acp` sessions:
 * 1. Replaces `sections` with the exact verbatim forwarded prefix
 *    (`dsh:soul` -> `dsh:memory` -> `dsh:mcp-tools` -> `dsh:image-gen`) so DSH
 *    Trajectory matches `_meta.antigravity.systemPrompt.append` 1:1 while AGY's
 *    built-in system prompt remains strictly first.
 * 2. Surgically filters `contexts` by name to drop only unbridged DSH host-internal
 *    entries (`sandboxPolicy`, `approvalPolicy`, `webSurface`, `plugin-clis`, and
 *    `dsh-image-gen:*` when `./image-gen` is inactive), preserving all user-defined
 *    and time/post-user-prompt runtime contexts without global suppression.
 *
 * @module host/adapter/trajectory-prompt
 */

import type { Context } from '@deepseek-ai/cordis'
import type { AssembledContext, AssembledSection, PromptPresentation } from '@deepseek-ai/dsh-system-prompt'
import { AGY_PROVIDER_ID } from '../../shared/constants.js'
import type { AgyAcpPluginConfig } from '../config.js'
import type { McpBridgeToolDescriptor } from '../mcp/mcp-bridge.js'
import { isImageGenPluginEnabled, isMemoryPluginEnabled } from '../submodules/registry.js'
import type { McpToolCatalog } from '../tools/mcp-catalog.js'
import { buildForwardedSystemPromptParts } from './prompt-parts.js'

const SECTION_ORDER_BY_ID: Readonly<Record<string, number>> = {
  'dsh:soul': 0,
  'dsh:memory': 10,
  'dsh:mcp-tools': 20,
  'dsh:image-gen': 30,
}

const UNBRIDGED_HOST_CONTEXT_NAMES = new Set([
  'sandboxPolicy',
  'approvalPolicy',
  'webSurface',
  'plugin-clis',
  'pluginClis',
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
    const imageGenActive = isImageGenPluginEnabled()
    const tools = mcpCatalog.describeForAgent(agent, sessionId)
    const imageGenDefaultHint = mcpCatalog.getImageGenGuidance(sessionId)
    const rawSections = Array.isArray(result?.sections) ? result.sections : []
    const rawContexts = Array.isArray(result?.contexts) ? result.contexts : []

    return {
      ...result,
      sections: filterAntigravityTrajectorySections(rawSections, tools, memoryEnabled, imageGenDefaultHint),
      contexts: filterAntigravityRuntimeContexts(rawContexts, imageGenActive),
    }
  }, { prepend: true })
}
