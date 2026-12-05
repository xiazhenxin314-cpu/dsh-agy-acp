/**
 * `@xiaoxia/dsh-agy-acp/swarm` subpath plugin.
 * Activates the unified AGY Subagents & Swarm workbench panel and routes.
 *
 * @module host/swarm
 */

import type { Context } from '@deepseek-ai/cordis'
import { SWARM_SUBMODULE_NAME } from '../shared/constants.js'
import { registerSubmoduleActivation } from './submodules/registry.js'

export const name = SWARM_SUBMODULE_NAME

export function apply(ctx: Context): void {
  ctx.effect(() => registerSubmoduleActivation('swarm'), 'dsh-agy-acp: swarm subpath activation')
}
