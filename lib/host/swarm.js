/**
 * `@xiaoxia/dsh-agy-acp/swarm` subpath plugin.
 * Activates the unified AGY Subagents & Swarm workbench panel and routes.
 *
 * @module host/swarm
 */
import { SWARM_SUBMODULE_NAME } from '../shared/constants.js';
import { registerSubmoduleActivation } from './submodules/registry.js';
export const name = SWARM_SUBMODULE_NAME;
export function apply(ctx) {
    ctx.effect(() => registerSubmoduleActivation('swarm'), 'dsh-agy-acp: swarm subpath activation');
}
//# sourceMappingURL=swarm.js.map