export class SubmoduleRegistry {
    pluginCounts = {
        bridge: 0,
        telemetry: 0,
        swarm: 0,
        subagents: 0,
    };
    listeners = new Set();
    registerPlugin(kind) {
        const wasEnabled = this.pluginCounts[kind] > 0;
        this.pluginCounts[kind] += 1;
        if (!wasEnabled)
            this.emit({ type: 'plugin', submodule: kind, enabled: true });
        let released = false;
        return () => {
            if (released)
                return;
            released = true;
            const current = this.pluginCounts[kind];
            const next = Math.max(0, current - 1);
            this.pluginCounts[kind] = next;
            if (current > 0 && next === 0) {
                this.emit({ type: 'plugin', submodule: kind, enabled: false });
            }
        };
    }
    isPluginEnabled(kind) {
        return this.pluginCounts[kind] > 0;
    }
    getSubmodulesStatus() {
        return {
            bridgePluginEnabled: this.pluginCounts.bridge > 0,
            telemetryPluginEnabled: this.pluginCounts.telemetry > 0,
            swarmPluginEnabled: this.pluginCounts.swarm > 0,
            subagentsPluginEnabled: this.pluginCounts.subagents > 0,
        };
    }
    emitSessionCordisChange(sessionId, cordisEnabled) {
        if (!sessionId)
            return;
        this.emit({ type: 'session-cordis', sessionId, cordisEnabled });
    }
    subscribe(listener) {
        this.listeners.add(listener);
        let unsubscribed = false;
        return () => {
            if (unsubscribed)
                return;
            unsubscribed = true;
            this.listeners.delete(listener);
        };
    }
    emit(event) {
        for (const listener of [...this.listeners]) {
            if (!this.listeners.has(listener))
                continue;
            try {
                listener(event);
            }
            catch { /* isolate subscriber errors */ }
        }
    }
}
export const submoduleRegistry = new SubmoduleRegistry();
export const registerSubmoduleActivation = (kind) => submoduleRegistry.registerPlugin(kind);
export const isBridgePluginEnabled = () => submoduleRegistry.isPluginEnabled('bridge');
export const isTelemetryPluginEnabled = () => submoduleRegistry.isPluginEnabled('telemetry');
export const isSwarmPluginEnabled = () => submoduleRegistry.isPluginEnabled('swarm');
export const isSubagentsPluginEnabled = () => submoduleRegistry.isPluginEnabled('subagents');
export const getSubmodulesStatus = () => submoduleRegistry.getSubmodulesStatus();
export const subscribeSubmoduleRegistry = (listener) => submoduleRegistry.subscribe(listener);
export const emitSessionCordisChange = (sessionId, cordisEnabled) => submoduleRegistry.emitSessionCordisChange(sessionId, cordisEnabled);
//# sourceMappingURL=registry.js.map