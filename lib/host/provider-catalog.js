import { AGY_PROVIDER_ID, DEFAULT_CONTEXT_WINDOW, encodeBridgedModelId, } from '../shared/constants.js';
import { getOptionalService } from './service-lookup.js';
function formatEffortName(id, explicit) {
    if (explicit && explicit.trim().length > 0)
        return explicit.trim();
    const lower = id.trim().toLowerCase();
    if (lower === 'xhigh')
        return 'Extra High';
    return lower.length > 0 ? lower[0].toUpperCase() + lower.slice(1) : id;
}
function extractEfforts(resolved) {
    const reasoning = resolved?.reasoning;
    if (!reasoning || !Array.isArray(reasoning.efforts) || reasoning.efforts.length === 0) {
        return { efforts: [] };
    }
    const efforts = reasoning.efforts.map((opt) => ({
        id: String(opt.id),
        name: formatEffortName(String(opt.id), typeof opt.label === 'string' ? opt.label : undefined),
    }));
    const defaultEffort = reasoning.defaultEffort ? String(reasoning.defaultEffort) : efforts[0]?.id;
    return { efforts, ...(defaultEffort ? { defaultEffort } : {}) };
}
function extractContextWindow(resolved) {
    const ctxObj = resolved?.context;
    const size = ctxObj?.contextWindow ?? ctxObj?.maxInputTokens;
    return typeof size === 'number' && Number.isFinite(size) && size > 0
        ? Math.floor(size)
        : DEFAULT_CONTEXT_WINDOW;
}
function hasImageModality(model, resolved) {
    const modalities = resolved?.inputModalities ?? model.inputModalities;
    return Array.isArray(modalities) && modalities.includes('image');
}
/** Read live models from DSH's `ctx.llm` registry (excluding `agy-acp` itself). */
export async function listDshCatalogModels(ctx) {
    const llm = getOptionalService(ctx, 'llm');
    if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') {
        return [];
    }
    const providers = llm.listProviders().filter((p) => p.id && p.id !== AGY_PROVIDER_ID);
    const out = [];
    await Promise.all(providers.map(async (provider) => {
        let models = [];
        try {
            models = await llm.listModels(provider.id);
        }
        catch {
            return;
        }
        for (const model of models) {
            let resolved;
            if (typeof llm.resolveModelInfo === 'function') {
                try {
                    resolved = await llm.resolveModelInfo(provider.id, model.id);
                }
                catch {
                    resolved = undefined;
                }
            }
            const { efforts, defaultEffort } = extractEfforts(resolved);
            out.push({
                provider: provider.id,
                providerName: provider.name || provider.id,
                model: model.id,
                name: model.name || model.id,
                ...(model.description ? { description: model.description } : {}),
                contextWindow: extractContextWindow(resolved),
                supportsImages: hasImageModality(model, resolved),
                efforts,
                ...(defaultEffort ? { defaultEffort } : {}),
            });
        }
    }));
    out.sort((a, b) => a.providerName.localeCompare(b.providerName) || a.name.localeCompare(b.name));
    return out;
}
/** Project only the user-allowlisted DSH models into AGY picker model descriptors. */
export function buildAdvertisedBridgedModels(catalog, enabledModels) {
    if (enabledModels.length === 0)
        return [];
    const byKey = new Map();
    for (const item of catalog) {
        byKey.set(`${item.provider}\0${item.model}`, item);
    }
    const out = [];
    for (const ref of enabledModels) {
        const match = byKey.get(`${ref.provider}\0${ref.model}`);
        if (!match)
            continue;
        out.push({
            id: encodeBridgedModelId(match.provider, match.model),
            name: match.name,
            ...(match.description ? { description: match.description } : {}),
            contextWindow: match.contextWindow,
            efforts: match.efforts,
            ...(match.defaultEffort ? { defaultEffort: match.defaultEffort } : {}),
            source: 'dsh',
            providerName: match.providerName,
            supportsImages: match.supportsImages,
        });
    }
    return out;
}
//# sourceMappingURL=provider-catalog.js.map