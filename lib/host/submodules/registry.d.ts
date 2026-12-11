/**
 * Concurrency-safe in-process registry shared by `@xiaoxia/dsh-agy-acp` and its
 * optional subpath plugins (`./bridge`, `./telemetry`, `./swarm`).
 *
 * @module host/submodules/registry
 */
import type { AgySubmodulesStatus } from '../../shared/contracts.js';
export type SubmoduleKind = 'bridge' | 'telemetry' | 'swarm' | 'subagents';
export type SubmoduleChangeEvent = {
    readonly type: 'plugin';
    readonly submodule: SubmoduleKind;
    readonly enabled: boolean;
} | {
    readonly type: 'session-cordis';
    readonly sessionId: string;
    readonly cordisEnabled: boolean | undefined;
};
export type SubmoduleRegistryListener = (event: SubmoduleChangeEvent) => void;
export declare class SubmoduleRegistry {
    private readonly pluginCounts;
    private readonly listeners;
    registerPlugin(kind: SubmoduleKind): () => void;
    isPluginEnabled(kind: SubmoduleKind): boolean;
    getSubmodulesStatus(): AgySubmodulesStatus;
    emitSessionCordisChange(sessionId: string, cordisEnabled: boolean | undefined): void;
    subscribe(listener: SubmoduleRegistryListener): () => void;
    private emit;
}
export declare const submoduleRegistry: SubmoduleRegistry;
export declare const registerSubmoduleActivation: (kind: SubmoduleKind) => () => void;
export declare const isBridgePluginEnabled: () => boolean;
export declare const isTelemetryPluginEnabled: () => boolean;
export declare const isSwarmPluginEnabled: () => boolean;
export declare const isSubagentsPluginEnabled: () => boolean;
export declare const getSubmodulesStatus: () => AgySubmodulesStatus;
export declare const subscribeSubmoduleRegistry: (listener: SubmoduleRegistryListener) => () => void;
export declare const emitSessionCordisChange: (sessionId: string, cordisEnabled: boolean | undefined) => void;
