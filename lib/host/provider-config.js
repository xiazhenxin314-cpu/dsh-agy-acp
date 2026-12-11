/**
 * Config owned by the `./provider` subpath plugin ("Antigravity ACP DSH 模型桥接").
 * Stores only the user-selected allowlist of existing DSH `ctx.llm` models;
 * never duplicates provider credentials, base URLs, or model catalogs.
 *
 * @module host/provider-config
 */
import z from '@deepseek-ai/schemastery';
export const ProviderConfig = z.object({
    enabledModels: z
        .array(z.object({
        provider: z.string(),
        model: z.string(),
    }))
        .default([])
        .volatile()
        .description('Allowlisted DSH ctx.llm models exposed inside Antigravity ACP.'),
});
const MAX_ENABLED_MODELS = 64;
const MAX_TOKEN_LEN = 160;
/** Deduplicate and validate allowlist entries; returns null on malformed payload. */
export function parseEnabledModelsInput(raw) {
    if (!Array.isArray(raw))
        return null;
    if (raw.length > MAX_ENABLED_MODELS)
        return null;
    const seen = new Set();
    const out = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object')
            return null;
        const rec = item;
        const provider = typeof rec.provider === 'string' ? rec.provider.trim() : '';
        const model = typeof rec.model === 'string' ? rec.model.trim() : '';
        if (!provider || !model || provider.length > MAX_TOKEN_LEN || model.length > MAX_TOKEN_LEN) {
            return null;
        }
        const key = `${provider}\0${model}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        out.push({ provider, model });
    }
    return out;
}
export function readProviderEnabledModels(config) {
    const raw = config.enabledModels?.get?.();
    return parseEnabledModelsInput(raw) ?? [];
}
export function createProviderWriter(deps) {
    let writeQueue = Promise.resolve();
    return {
        snapshot() {
            return readProviderEnabledModels(deps.config);
        },
        write(payload) {
            const task = writeQueue.then(async () => {
                if (!('enabledModels' in payload)) {
                    return { status: 400, error: 'enabledModels is required' };
                }
                const next = parseEnabledModelsInput(payload.enabledModels);
                if (!next) {
                    return { status: 400, error: 'Invalid enabledModels list' };
                }
                const editor = deps.getEditor();
                const entry = deps.getEntry();
                if (editor && entry !== undefined) {
                    try {
                        await editor.edit(entry, (current) => ({
                            ...current,
                            enabledModels: next.map((m) => ({ provider: m.provider, model: m.model })),
                        }));
                    }
                    catch (err) {
                        return {
                            status: 500,
                            error: err instanceof Error ? err.message : 'Failed to persist provider config',
                        };
                    }
                }
                else {
                    deps.config.enabledModels?.set?.(next.map((m) => ({ provider: m.provider, model: m.model })));
                }
                return { status: 200, enabledModels: readProviderEnabledModels(deps.config) };
            });
            writeQueue = task.then(() => undefined, () => undefined);
            return task;
        },
    };
}
//# sourceMappingURL=provider-config.js.map