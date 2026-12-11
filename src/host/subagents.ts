/**
 * `@xiaoxia/dsh-agy-acp/subagents` subpath plugin — "Antigravity ACP DSH 多模型子代理".
 *
 * Exposes DSH's native `ctx.subagents` (`provider: 'spawn'`, `delivery: 'caller'`)
 * to Antigravity ACP over loopback MCP, with 4-tier deterministic DSH model
 * routing (decoupled from `./provider` runtime) and safe Reactive Wakeup.
 *
 * @module host/subagents
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { SUBAGENTS_SUBMODULE_NAME } from '../shared/constants.js'
import { registerSubagentsWebRoutes } from './routes/subagents-api.js'
import { getOptionalService } from './service-lookup.js'
import {
  SubagentsConfig,
  createSubagentsWriter,
  type AgySubagentsPluginConfig,
  type SubagentsConfigEditor,
} from './subagents-config.js'
import { registerSubagentsRuntime, type SubagentsHostContract } from './subagents-host.js'

export { SubagentsConfig as Config }
export const name = SUBAGENTS_SUBMODULE_NAME

function createScaffoldRuntime(): SubagentsHostContract {
  return {
    describeTools: () => [],
    ownsTool: () => false,
    callTool: async () => ({
      isError: true,
      content: [{ type: 'text', text: 'dsh-agy-acp/subagents runtime not yet wired.' }],
    }),
    clearSession: () => {},
    subscribeWakeup: () => () => {},
  }
}

export function apply(ctx: Context, config: AgySubagentsPluginConfig): void {
  const writer = createSubagentsWriter({
    config,
    getEntry: () => ctx.fiber?.entry,
    getEditor: () => getOptionalService<SubagentsConfigEditor>(ctx, 'configEditor'),
  })

  const runtime = createScaffoldRuntime()
  ctx.effect(
    () => registerSubagentsRuntime(runtime),
    'dsh-agy-acp-subagents: runtime activation',
  )

  const scope = (ctx.inject as unknown as (
    deps: string[],
    fn: (scoped: Context) => void,
  ) => { dispose?: () => void | Promise<void> })(['webServer'], (scopedCtx) => {
    scopedCtx.effect(
      () => registerSubagentsWebRoutes({ ctx: scopedCtx, writer }),
      'dsh-agy-acp-subagents: web routes',
    )
  })
  ctx.effect(() => () => scope?.dispose?.(), 'dsh-agy-acp-subagents: web routes teardown')
}
