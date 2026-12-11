/**
 * Safely reads a Cordis service from `ctx` (or `agent.ctx`) without triggering
 * `cannot get property "<name>" without inject` when the service is optional
 * or accessed inside a narrower `ctx.inject(...)` scope. Falls back to plain
 * property lookup for lightweight test doubles without `.get()`.
 */
export function getOptionalService(ctx, name) {
    if (!ctx || typeof ctx !== 'object')
        return undefined;
    const withGet = ctx;
    if (typeof withGet.get === 'function') {
        try {
            return withGet.get(name);
        }
        catch {
            return undefined;
        }
    }
    return ctx[name];
}
//# sourceMappingURL=service-lookup.js.map