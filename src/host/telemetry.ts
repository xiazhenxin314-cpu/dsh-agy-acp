/**
 * `@xiaoxia/dsh-agy-acp/telemetry` subpath plugin.
 * Activates Antigravity ACP telemetry projection and composer dock meters.
 *
 * @module host/telemetry
 */

import type { Context } from '@deepseek-ai/cordis'
import { TELEMETRY_SUBMODULE_NAME } from '../shared/constants.js'
import { registerSubmoduleActivation } from './submodules/registry.js'

export const name = TELEMETRY_SUBMODULE_NAME

export function apply(ctx: Context): void {
  ctx.effect(() => registerSubmoduleActivation('telemetry'), 'dsh-agy-acp: telemetry subpath activation')
}
