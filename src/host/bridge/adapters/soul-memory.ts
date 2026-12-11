/**
 * Self-contained adapter for `@xiaoxia/dsh-soul-memory`.
 *
 * Probes `memory_*` tools at runtime, extracts `deployment:soul` and
 * `deployment:memory` from DSH's assembled prompt sections (preserving the
 * upstream `WeakMap(asm.agent)` session freeze), and maintains an optional
 * fallback capture listener when `ctx.systemPrompt` is absent.
 *
 * @module host/bridge/adapters/soul-memory
 */
import type { Context } from '@deepseek-ai/cordis'
import type { AssembledSection } from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { AdapterContextFragment, ThirdPartyBridgeAdapter } from '../adapter-contract.js'

export const SOUL_MEMORY_TOOL_NAMES = [
  'memory_recall',
  'memory_write_root',
  'memory_write_logfile',
  'memory_correct',
  'memory_creator',
] as const

interface CapturedMemorySections {
  readonly soul: string | null
  readonly memory: string | null
}

const normalize = (v: string | null | undefined): string | null =>
  typeof v === 'string' && v.trim().length > 0 ? v.trim() : null

function readSection(sections: readonly AssembledSection[], name: string): string | null {
  const found = sections.find((s) => s.name === name && !s.retire)
  return normalize(found?.text)
}

export function createSoulMemoryAdapter(): ThirdPartyBridgeAdapter {
  const fallbackCache = new Map<string, CapturedMemorySections>()

  return {
    id: 'dsh-soul-memory',
    sourceLabel: 'dsh-soul-memory',
    unwrapToolNames: SOUL_MEMORY_TOOL_NAMES,
    probeToolNames: SOUL_MEMORY_TOOL_NAMES,

    attach(ctx: Context): () => void {
      const disposeDisposed = ctx.on('agent/disposed', ({ agent }) => {
        fallbackCache.delete(String(agent.id))
      })
      const disposeAssemble = ctx.on('system-prompt/assemble', async (assembly, context, next) => {
        const result = (await next()) ?? assembly
        const agentId = context?.agent?.id ? String(context.agent.id) : undefined
        if (agentId) {
          const sections = Array.isArray(result?.sections) ? result.sections : []
          const soul = readSection(sections, 'deployment:soul')
          const memory = readSection(sections, 'deployment:memory')
          if (soul === null && memory === null) {
            fallbackCache.delete(agentId)
          } else {
            fallbackCache.set(agentId, { soul, memory })
          }
        }
        return result
      })
      return () => {
        disposeAssemble()
        disposeDisposed()
        fallbackCache.clear()
      }
    },

    clearSession(sessionOrAgentId: string): void {
      fallbackCache.delete(sessionOrAgentId)
    },

    matchTools(liveTools: ReadonlyMap<string, ToolDefinition>): readonly string[] {
      return SOUL_MEMORY_TOOL_NAMES.filter((name) => liveTools.has(name))
    },

    prepareContextSections({ agent, rawSections }): readonly AdapterContextFragment[] {
      const agentId = String(agent.id)
      const cached = fallbackCache.get(agentId)
      const soul = readSection(rawSections, 'deployment:soul') ?? cached?.soul ?? null
      const memory = readSection(rawSections, 'deployment:memory') ?? cached?.memory ?? null
      const out: AdapterContextFragment[] = []
      if (soul) {
        out.push({
          sectionId: 'dsh:soul',
          title: 'SOUL 上下文 (SOUL.md)',
          defaultOrder: 0,
          sourceLabel: 'dsh-soul-memory',
          content: `<dsh_soul>\n${soul}\n</dsh_soul>`,
        })
      }
      if (memory) {
        out.push({
          sectionId: 'dsh:memory',
          title: 'MEMORY 上下文 (MEMORY.md)',
          defaultOrder: 10,
          sourceLabel: 'dsh-soul-memory',
          content: `<dsh_memory>\n${memory}\n</dsh_memory>`,
        })
      }
      return out
    },
  }
}
