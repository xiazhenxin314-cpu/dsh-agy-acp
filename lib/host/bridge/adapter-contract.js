const ADAPTER_CONTEXT_TIMEOUT_MS = 3_000;
export class AdapterSupervisor {
    logWarn;
    health = new Map();
    constructor(logWarn) {
        this.logWarn = logWarn;
    }
    getHealth(adapterId) {
        return this.health.get(adapterId) ?? { status: 'inactive' };
    }
    recordOk(adapterId, active) {
        this.health.set(adapterId, { status: active ? 'ok' : 'inactive' });
    }
    recordError(adapterId, phase, err) {
        const message = err instanceof Error ? err.message : String(err);
        this.health.set(adapterId, { status: 'error', error: `${phase}: ${message}` });
        this.logWarn(`dsh-agy-acp/bridge: adapter "${adapterId}" failed during ${phase}: ${message}`);
    }
    attach(adapter, ctx) {
        if (!adapter.attach)
            return () => { };
        try {
            const dispose = adapter.attach(ctx);
            return () => {
                try {
                    dispose?.();
                }
                catch (err) {
                    this.recordError(adapter.id, 'dispose', err);
                }
            };
        }
        catch (err) {
            this.recordError(adapter.id, 'attach', err);
            return () => { };
        }
    }
    matchTools(adapter, liveTools) {
        try {
            const matched = adapter.matchTools(liveTools);
            this.recordOk(adapter.id, matched.length > 0);
            return matched;
        }
        catch (err) {
            this.recordError(adapter.id, 'matchTools', err);
            return [];
        }
    }
    buildGuidance(adapter, bridgedTools) {
        if (!adapter.buildGuidance)
            return null;
        try {
            return adapter.buildGuidance({ bridgedTools });
        }
        catch (err) {
            this.recordError(adapter.id, 'buildGuidance', err);
            return null;
        }
    }
    async prepareContextSections(adapter, ctx, agent, rawSections, signal, timeoutMs = ADAPTER_CONTEXT_TIMEOUT_MS) {
        if (!adapter.prepareContextSections || signal?.aborted)
            return [];
        let timer;
        let onAbort;
        try {
            const work = Promise.resolve(adapter.prepareContextSections({ ctx, agent, rawSections, signal }));
            const guard = new Promise((_resolve, reject) => {
                timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs);
                timer.unref?.();
                if (signal) {
                    onAbort = () => reject(new Error('aborted'));
                    signal.addEventListener('abort', onAbort, { once: true });
                }
            });
            return await Promise.race([work, guard]);
        }
        catch (err) {
            this.recordError(adapter.id, 'prepareContextSections', err);
            return [];
        }
        finally {
            if (timer)
                clearTimeout(timer);
            if (signal && onAbort)
                signal.removeEventListener('abort', onAbort);
        }
    }
}
//# sourceMappingURL=adapter-contract.js.map