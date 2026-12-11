import { PROVIDER_ENTRY_ID } from '../shared/constants.js';
import { listDshCatalogModels } from './provider-catalog.js';
import { ProviderConfig, createProviderWriter, } from './provider-config.js';
import { registerProviderActivation, resolveAgyBin } from './provider-state.js';
import { BridgedAcpPool } from './provider/bridged-pool.js';
import { GeminiLoopbackServer } from './provider/loopback-server.js';
import { registerProviderWebRoutes } from './routes/provider-api.js';
import { getOptionalService } from './service-lookup.js';
export { ProviderConfig as Config };
export const name = PROVIDER_ENTRY_ID;
export function apply(ctx, config) {
    const writer = createProviderWriter({
        config,
        getEntry: () => ctx.fiber?.entry,
        getEditor: () => getOptionalService(ctx, 'configEditor'),
    });
    const loopback = new GeminiLoopbackServer(ctx);
    const bridgedPool = new BridgedAcpPool(ctx, loopback, () => resolveAgyBin(), async (ref, explicitEffort) => {
        const catalog = await listDshCatalogModels(ctx);
        const match = catalog.find((m) => m.provider === ref.provider && m.model === ref.model);
        return {
            provider: ref.provider,
            model: ref.model,
            supportsImages: match?.supportsImages ?? false,
            supportedEfforts: match?.efforts.map((e) => e.id),
            defaultEffort: match?.defaultEffort,
            ...(explicitEffort ? { explicitEffort } : {}),
        };
    });
    const isModelAllowlisted = (target) => writer.snapshot().some((item) => item.provider === target.provider && item.model === target.model);
    ctx.effect(() => registerProviderActivation({
        ensureBridgedLink: async (target, reasoningEffort, signal) => {
            if (!isModelAllowlisted(target)) {
                throw new Error(`dsh-agy-acp/provider: model ${target.provider}/${target.model} is not allowlisted`);
            }
            return bridgedPool.ensureLink(target, reasoningEffort, signal);
        },
        isModelAllowlisted,
        listAllowlistedModels: () => writer.snapshot(),
    }), 'dsh-agy-acp-provider: bridge runtime activation');
    ctx.effect(() => async () => {
        // Close bridged child links first so active loopback HTTP connections drain before closing the listener.
        await bridgedPool.dispose().catch(() => { });
        await loopback.dispose().catch(() => { });
    }, 'dsh-agy-acp-provider: loopback & bridged pool teardown');
    const scope = ctx.inject(['webServer'], (scopedCtx) => {
        scopedCtx.effect(() => registerProviderWebRoutes({ ctx: scopedCtx, writer }), 'dsh-agy-acp-provider: provider web routes');
    });
    ctx.effect(() => () => scope?.dispose?.(), 'dsh-agy-acp-provider: provider web routes teardown');
}
//# sourceMappingURL=provider.js.map