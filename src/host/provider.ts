/**
 * `@xiaoxia/dsh-agy-acp/provider` subpath plugin — "Antigravity ACP DSH 模型桥接".
 *
 * Bridges allowlisted DSH `ctx.llm` (`dsh-llm-pi-ai` / any registered DSH LLM)
 * models into `agy acp` via an isolated `GOOGLE_GEMINI_BASE_URL` loopback server
 * and official `gemini-api-key` authentication — zero binary patching, zero
 * OAuth extraction, zero duplicate provider configs.
 *
 * @module host/provider
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { PROVIDER_ENTRY_ID } from '../shared/constants.js'
import type { AgyBridgedModelRef } from '../shared/contracts.js'
import { listDshCatalogModels } from './provider-catalog.js'
import {
  ProviderConfig,
  createProviderWriter,
  type AgyProviderPluginConfig,
  type ProviderConfigEditor,
} from './provider-config.js'
import { registerProviderActivation, resolveAgyBin } from './provider-state.js'
import { BridgedAcpPool } from './provider/bridged-pool.js'
import { GeminiLoopbackServer } from './provider/loopback-server.js'
import { registerProviderWebRoutes } from './routes/provider-api.js'
import { getOptionalService } from './service-lookup.js'

export { ProviderConfig as Config }
export const name = PROVIDER_ENTRY_ID

export function apply(ctx: Context, config: AgyProviderPluginConfig): void {
  const writer = createProviderWriter({
    config,
    getEntry: () => ctx.fiber?.entry,
    getEditor: () => getOptionalService<ProviderConfigEditor>(ctx, 'configEditor'),
  })

  const loopback = new GeminiLoopbackServer(ctx)
  const bridgedPool = new BridgedAcpPool(
    ctx,
    loopback,
    () => resolveAgyBin(),
    async (ref, explicitEffort) => {
      const catalog = await listDshCatalogModels(ctx)
      const match = catalog.find((m) => m.provider === ref.provider && m.model === ref.model)
      return {
        provider: ref.provider,
        model: ref.model,
        supportsImages: match?.supportsImages ?? false,
        supportedEfforts: match?.efforts.map((e) => e.id),
        defaultEffort: match?.defaultEffort,
        ...(explicitEffort ? { explicitEffort } : {}),
      }
    },
  )

  const isModelAllowlisted = (target: AgyBridgedModelRef): boolean =>
    writer.snapshot().some((item) => item.provider === target.provider && item.model === target.model)

  ctx.effect(
    () => registerProviderActivation({
      ensureBridgedLink: async (target, reasoningEffort, signal) => {
        if (!isModelAllowlisted(target)) {
          throw new Error(`dsh-agy-acp/provider: model ${target.provider}/${target.model} is not allowlisted`)
        }
        return bridgedPool.ensureLink(target, reasoningEffort, signal)
      },
      isModelAllowlisted,
      listAllowlistedModels: () => writer.snapshot(),
    }),
    'dsh-agy-acp-provider: bridge runtime activation',
  )

  ctx.effect(() => async () => {
    // Close bridged child links first so active loopback HTTP connections drain before closing the listener.
    await bridgedPool.dispose().catch(() => {})
    await loopback.dispose().catch(() => {})
  }, 'dsh-agy-acp-provider: loopback & bridged pool teardown')

  const scope = (ctx.inject as unknown as (
    deps: string[],
    fn: (scoped: Context) => void,
  ) => { dispose?: () => void | Promise<void> })(['webServer'], (scopedCtx) => {
    scopedCtx.effect(
      () => registerProviderWebRoutes({ ctx: scopedCtx, writer }),
      'dsh-agy-acp-provider: provider web routes',
    )
  })
  ctx.effect(() => () => scope?.dispose?.(), 'dsh-agy-acp-provider: provider web routes teardown')
}
