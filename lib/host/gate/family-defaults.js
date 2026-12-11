/**
 * Per-family memory of the last selected model. Pure and durable-strategy free:
 * the host owns persistence through the `persistSelection` callback.
 * @module host/gate/family-defaults
 */
import { familyOfProvider } from '../../shared/family.js';
function normalizeRouteRef(selection) {
    if (!selection || typeof selection.provider !== 'string' || typeof selection.model !== 'string') {
        return null;
    }
    const provider = selection.provider.trim();
    const model = selection.model.trim();
    if (!provider || !model)
        return null;
    const effort = selection.reasoningEffort !== undefined && selection.reasoningEffort !== null
        ? String(selection.reasoningEffort).trim()
        : '';
    return {
        provider,
        model,
        ...(effort ? { reasoningEffort: effort } : {}),
    };
}
function sameRouteRef(a, b) {
    if (!a)
        return false;
    return (a.provider === b.provider
        && a.model === b.model
        && (a.reasoningEffort ?? undefined) === (b.reasoningEffort ?? undefined));
}
export class FamilyDefaultTracker {
    lastDsh = null;
    lastAgy = null;
    persistSelection;
    constructor(options = {}) {
        this.persistSelection = options.persistSelection;
        const initialDsh = normalizeRouteRef(options.initialDsh);
        const initialAgy = normalizeRouteRef(options.initialAgy);
        if (initialDsh)
            this.lastDsh = initialDsh;
        if (initialAgy)
            this.lastAgy = initialAgy;
    }
    record(selection) {
        const ref = normalizeRouteRef(selection);
        if (!ref)
            return;
        if (familyOfProvider(ref.provider) === 'agy-acp') {
            if (sameRouteRef(this.lastAgy, ref))
                return;
            this.lastAgy = ref;
            try {
                this.persistSelection?.('agy', ref);
            }
            catch {
                // Isolate persistence failures so model selection never throws.
            }
        }
        else {
            if (sameRouteRef(this.lastDsh, ref))
                return;
            this.lastDsh = ref;
            try {
                this.persistSelection?.('dsh', ref);
            }
            catch {
                // Isolate persistence failures so model selection never throws.
            }
        }
    }
    getDshDefault() {
        return this.lastDsh;
    }
    getAgyDefault() {
        return this.lastAgy;
    }
}
//# sourceMappingURL=family-defaults.js.map