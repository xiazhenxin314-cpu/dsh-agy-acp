/**
 * Self-contained adapter for `dsh-image-gen`.
 *
 * Single source of truth for `dsh-image-gen` tool matching, symmetric AGY ACP
 * prompt guidance (covering `chatgpt-sub` parameter constraints, attachment /
 * `savedTo` edit paths, and `present` card coordination), runtime-context
 * allowlist (`dsh-image-gen:*`), and compaction-guard exemptions.
 *
 * @module host/bridge/adapters/image-gen
 */
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ThirdPartyBridgeAdapter } from '../adapter-contract.js'

export const IMAGE_GEN_TOOL_NAMES = [
  'generate_image',
  'generate_images',
  'edit_image',
  'decompose_image_layers',
  'find_inspiration',
  'canvas_state',
  'view_canvas',
] as const

const IMAGE_GEN_RUNTIME_PREFIXES = ['dsh-image-gen:'] as const
const IMAGE_GEN_COMPACTION_MARKERS = [
  'Image tools current default provider',
  'dsh-image-gen',
] as const

export function createImageGenAdapter(): ThirdPartyBridgeAdapter {
  return {
    id: 'dsh-image-gen',
    sourceLabel: 'dsh-image-gen',
    runtimeContextPrefixes: IMAGE_GEN_RUNTIME_PREFIXES,
    compactionExemptMarkers: IMAGE_GEN_COMPACTION_MARKERS,
    unwrapToolNames: IMAGE_GEN_TOOL_NAMES,
    probeToolNames: IMAGE_GEN_TOOL_NAMES,

    matchTools(liveTools: ReadonlyMap<string, ToolDefinition>): readonly string[] {
      return IMAGE_GEN_TOOL_NAMES.filter((name) => liveTools.has(name))
    },

    buildGuidance({ bridgedTools }) {
      const activeNames = IMAGE_GEN_TOOL_NAMES.filter((name) => bridgedTools.has(name))
      if (activeNames.length === 0) return null

      const mcpNames = activeNames.map((name) => `mcp_dsh_${name}`)
      const lines = [
        '<dsh_image_gen>',
        `DSH image generation MCP tools available: ${mcpNames.join(', ')}.`,
        'Omit optional provider, model, and unused fields unless the user explicitly specifies them.',
        'For `chatgpt-sub`, strictly FORBID passing `image_size` (only `size` or `aspect_ratio` is accepted, at most one).',
        'When calling `mcp_dsh_edit_image`, pass `source_attachment_id` or `source_path` from prior tool output (`Attachment ID` / `savedTo`).',
      ]
      if (bridgedTools.has('present')) {
        lines.push('To display a generated image as a native deliverable card in DSH Chat, call `mcp_dsh_present` with the returned `savedTo` file path.')
      }
      lines.push('</dsh_image_gen>')

      return {
        sectionId: 'dsh:image-gen',
        title: '生图对称引导 (dsh-image-gen)',
        defaultOrder: 30,
        content: lines.join('\n'),
      }
    },
  }
}
