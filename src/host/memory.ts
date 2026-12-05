/**
 * `@xiaoxia/dsh-agy-acp/memory` subpath plugin.
 * Activates `memory` submodule state and captures `deployment:soul` + `deployment:memory`
 * prompt sections per agent during `system-prompt/assemble` for the active `DSH_HOME`.
 *
 * @module host/memory
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { MEMORY_SUBMODULE_NAME } from '../shared/constants.js'
import {
  clearCapturedPromptSections,
  isMemoryPluginEnabled,
  registerSubmoduleActivation,
  setCapturedPromptSections,
} from './submodules/registry.js'

export const name = MEMORY_SUBMODULE_NAME

export function apply(ctx: Context): void {
  ctx.effect(() => registerSubmoduleActivation('memory'), 'dsh-agy-acp: memory subpath activation')

  ctx.on('agent/disposed', ({ agent }) => {
    clearCapturedPromptSections(agent.id)
  })

  ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    const result = (await next()) ?? assembly
    const agentId = context?.agent?.id ?? context?.session?.id
    if (agentId && isMemoryPluginEnabled()) {
      const sections = Array.isArray(result?.sections) ? result.sections : []
      const soulSection = sections.find((s) => s.name === 'deployment:soul' && !s.retire)
      const memorySection = sections.find((s) => s.name === 'deployment:memory' && !s.retire)
      setCapturedPromptSections(agentId, {
        soul: soulSection?.text ?? null,
        memory: memorySection?.text ?? null,
      })
    }
    return result
  })
}
