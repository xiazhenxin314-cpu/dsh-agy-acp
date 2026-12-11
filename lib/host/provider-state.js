const activeRegistrations = new Map();
let activeRuntime;
function syncActiveRuntime() {
    activeRuntime = undefined;
    for (const runtime of activeRegistrations.values()) {
        activeRuntime = runtime;
    }
}
export function registerProviderActivation(runtime) {
    const token = Symbol('provider-activation');
    activeRegistrations.set(token, runtime);
    syncActiveRuntime();
    let released = false;
    return () => {
        if (released)
            return;
        released = true;
        activeRegistrations.delete(token);
        syncActiveRuntime();
    };
}
export function isProviderPluginEnabled() {
    return activeRegistrations.size > 0;
}
export function getActiveProviderRuntime() {
    return activeRuntime;
}
const binResolvers = new Map();
export function registerAgyBinResolver(resolve) {
    const token = Symbol('agy-bin-resolver');
    binResolvers.set(token, resolve);
    let released = false;
    return () => {
        if (released)
            return;
        released = true;
        binResolvers.delete(token);
    };
}
export function resolveAgyBin() {
    let latest;
    for (const fn of binResolvers.values())
        latest = fn;
    const configured = latest?.().trim();
    if (configured)
        return configured;
    return process.env.AGY_BIN || 'agy';
}
//# sourceMappingURL=provider-state.js.map