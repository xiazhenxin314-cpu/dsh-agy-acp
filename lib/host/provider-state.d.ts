/**
 * Process-wide activation bridge shared by `@xiaoxia/dsh-agy-acp/provider` and
 * `AcpAgentDriver`, mirroring `host/theme-state.ts`.
 *
 * @module host/provider-state
 */
import type { AcpAgentLink } from './acp/agent-link.js';
import type { AgyBridgedModelRef } from '../shared/contracts.js';
export interface ActiveProviderRuntime {
    ensureBridgedLink(target: AgyBridgedModelRef, reasoningEffort: string | undefined, signal?: AbortSignal): Promise<AcpAgentLink>;
    isModelAllowlisted(target: AgyBridgedModelRef): boolean;
    listAllowlistedModels?(): readonly AgyBridgedModelRef[];
}
export declare function registerProviderActivation(runtime: ActiveProviderRuntime): () => void;
export declare function isProviderPluginEnabled(): boolean;
export declare function getActiveProviderRuntime(): ActiveProviderRuntime | undefined;
export declare function registerAgyBinResolver(resolve: () => string): () => void;
export declare function resolveAgyBin(): string;
