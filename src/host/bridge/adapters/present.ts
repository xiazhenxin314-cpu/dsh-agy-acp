/**
 * Built-in adapter for DSH's native `present` deliverable tool.
 *
 * Keeps `present` unwrapped in Journal (`mcp_dsh_present` -> `present`) so
 * DSH's native deliverable card pipeline renders seamlessly, and provides
 * concise usage guidance whenever `present` is bridged.
 *
 * @module host/bridge/adapters/present
 */
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ThirdPartyBridgeAdapter } from '../adapter-contract.js'

export const PRESENT_TOOL_NAMES = ['present'] as const

export function createPresentAdapter(): ThirdPartyBridgeAdapter {
  return {
    id: 'dsh-present',
    sourceLabel: 'DSH 交付物 (present)',
    unwrapToolNames: PRESENT_TOOL_NAMES,
    probeToolNames: PRESENT_TOOL_NAMES,
    matchTools(liveTools: ReadonlyMap<string, ToolDefinition>): readonly string[] {
      return liveTools.has('present') ? ['present'] : []
    },
    buildGuidance({ bridgedTools }) {
      if (!bridgedTools.has('present')) return null
      return {
        sectionId: 'dsh:present-guidance',
        title: '交付物展示引导 (present)',
        defaultOrder: 25,
        content: [
          '<dsh_present>',
          'Call `mcp_dsh_present` when delivering generated files or visual outputs so they render as native deliverable cards in DSH Chat.',
          '</dsh_present>',
        ].join('\n'),
      }
    },
  }
}
