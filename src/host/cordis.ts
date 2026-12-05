/**
 * `@xiaoxia/dsh-agy-acp/cordis` subpath plugin.
 * Activates `cordis` submodule exposure (`cordis_inspect`, `plugin_manager`, `plugin_market`).
 *
 * @module host/cordis
 */

import type { Context } from '@deepseek-ai/cordis'
import { CORDIS_SUBMODULE_NAME } from '../shared/constants.js'
import { registerSubmoduleActivation } from './submodules/registry.js'

export const name = CORDIS_SUBMODULE_NAME

export function apply(ctx: Context): void {
  ctx.effect(() => registerSubmoduleActivation('cordis'), 'dsh-agy-acp: cordis subpath activation')
}
