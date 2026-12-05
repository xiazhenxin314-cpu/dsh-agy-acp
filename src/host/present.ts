/**
 * `@xiaoxia/dsh-agy-acp/present` subpath plugin.
 * Activates `present` deliverable tool exposure over the AGY ACP MCP bridge.
 *
 * @module host/present
 */

import type { Context } from '@deepseek-ai/cordis'
import { PRESENT_SUBMODULE_NAME } from '../shared/constants.js'
import { registerSubmoduleActivation } from './submodules/registry.js'

export const name = PRESENT_SUBMODULE_NAME

export function apply(ctx: Context): void {
  ctx.effect(() => registerSubmoduleActivation('present'), 'dsh-agy-acp: present subpath activation')
}
