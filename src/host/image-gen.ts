/**
 * `@xiaoxia/dsh-agy-acp/image-gen` subpath plugin.
 * Activates `dsh-image-gen` tool bridging over the AGY ACP loopback MCP server.
 *
 * @module host/image-gen
 */

import type { Context } from '@deepseek-ai/cordis'
import { IMAGE_GEN_SUBMODULE_NAME } from '../shared/constants.js'
import { registerSubmoduleActivation } from './submodules/registry.js'

export const name = IMAGE_GEN_SUBMODULE_NAME

export function apply(ctx: Context): void {
  ctx.effect(() => registerSubmoduleActivation('image-gen'), 'dsh-agy-acp: image-gen subpath activation')
}
