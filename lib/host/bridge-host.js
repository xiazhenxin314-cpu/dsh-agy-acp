import { registerSubmoduleActivation } from './submodules/registry.js';
let activeBridge = null;
const listeners = new Set();
function notify(active) {
    for (const listener of [...listeners]) {
        if (!listeners.has(listener))
            continue;
        try {
            listener(active);
        }
        catch { /* isolate subscriber errors */ }
    }
}
export function registerBridgeRuntime(runtime) {
    const releaseSubmodule = registerSubmoduleActivation('bridge');
    activeBridge = runtime;
    notify(true);
    let released = false;
    return () => {
        if (released)
            return;
        released = true;
        if (activeBridge === runtime) {
            activeBridge = null;
            notify(false);
        }
        releaseSubmodule();
    };
}
export function getActiveBridgeRuntime() {
    return activeBridge;
}
export function subscribeBridgeRuntime(listener) {
    listeners.add(listener);
    let unsubscribed = false;
    return () => {
        if (unsubscribed)
            return;
        unsubscribed = true;
        listeners.delete(listener);
    };
}
//# sourceMappingURL=bridge-host.js.map