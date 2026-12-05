/**
 * Filters `system-prompt/assemble` sections for `agy-acp` sessions so DSH Trajectory
 * truthfully shows only what Antigravity ACP receives (`antigravity:runtime` + enabled
 * `deployment:soul`/`deployment:memory`), stripping unforwarded DSH identity/tool prompts.
 *
 * @module host/adapter/trajectory-prompt
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AssembledSection, PromptPresentation } from '@deepseek-ai/dsh-system-prompt'
import { AGY_PROVIDER_ID } from '../../shared/constants.js'
import type { AgyAcpPluginConfig } from '../config.js'
import type { McpBridgeToolDescriptor } from '../mcp/mcp-bridge.js'
import { isMemoryPluginEnabled } from '../submodules/registry.js'
import type { McpToolCatalog } from '../tools/mcp-catalog.js'

const FORWARDED_MEMORY_SECTION_NAMES = new Set(['deployment:soul', 'deployment:memory'])
const RUNTIME_SECTION_NAME = 'antigravity:runtime'
const HARNESS_IDENTITY_ORDER = -1000

export function buildAntigravityRuntimeSectionText(
  tools: readonly McpBridgeToolDescriptor[],
  memoryEnabled: boolean,
): string {
  const toolLine = tools.length > 0
    ? `Enabled DSH loopback MCP tools (${tools.length}): ${tools.map((t) => `mcp_dsh_${t.name}`).join(', ')}.`
    : 'Enabled DSH loopback MCP tools: none (all optional DSH MCP submodules are disabled for this session).'
  const memoryLine = memoryEnabled
    ? 'Workspace soul/memory forwarding: enabled (deployment:soul and deployment:memory forwarded when present).'
    : 'Workspace soul/memory forwarding: disabled.'

  return [
    `Antigravity ACP native runtime (provider: ${AGY_PROVIDER_ID}).`,
    'DeepSeek Harness core identity prompt, built-in DSH tool guides, and DSH skills are NOT forwarded to Antigravity ACP.',
    toolLine,
    memoryLine,
  ].join('\n')
}

export function filterAntigravityTrajectorySections(
  sections: readonly AssembledSection[],
  tools: readonly McpBridgeToolDescriptor[],
  memoryEnabled: boolean,
): AssembledSection[] {
  const runtimeSection: AssembledSection = {
    name: RUNTIME_SECTION_NAME,
    order: HARNESS_IDENTITY_ORDER,
    text: buildAntigravityRuntimeSectionText(tools, memoryEnabled),
    interpolate: false,
  }

  if (!memoryEnabled) {
    return [runtimeSection]
  }

  const forwardedMemory = sections.filter(
    (section) => FORWARDED_MEMORY_SECTION_NAMES.has(section.name) && !section.retire,
  )
  return [runtimeSection, ...forwardedMemory]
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
    const rawSections = Array.isArray(result?.sections) ? result.sections : []

    return {
      ...result,
      sections: filterAntigravityTrajectorySections(rawSections, tools, memoryEnabled),
    }
  })
}
