import type { Context } from '@deepseek-ai/cordis';
import type { AdapterSupervisor, ThirdPartyBridgeAdapter } from '../bridge/adapter-contract.js';
import { type BridgeConfigStore } from '../bridge/config-store.js';
export interface BridgeRouteDeps {
    readonly ctx: Context;
    readonly store: BridgeConfigStore;
    readonly adapters: readonly ThirdPartyBridgeAdapter[];
    readonly supervisor: AdapterSupervisor;
}
export declare function registerBridgeWebRoutes(deps: BridgeRouteDeps): () => void;
