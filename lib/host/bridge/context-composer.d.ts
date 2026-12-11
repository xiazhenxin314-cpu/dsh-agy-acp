import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { AssembledSection } from '@deepseek-ai/dsh-system-prompt';
import type { BridgeConfigV1, BridgeContextItemView } from '../../shared/bridge-contracts.js';
import type { BridgeContextAssemblyResult } from '../bridge-host.js';
import type { McpBridgeToolDescriptor } from '../mcp/mcp-bridge.js';
import type { AdapterSupervisor, ThirdPartyBridgeAdapter } from './adapter-contract.js';
export declare function composeBridgeContext(input: {
    readonly ctx: Context;
    readonly agent: Agent;
    readonly rawSections: readonly AssembledSection[];
    readonly forwardedTools: readonly McpBridgeToolDescriptor[];
    readonly config: BridgeConfigV1;
    readonly dshHome: string;
    readonly defaultContextDir: string;
    readonly adapters: readonly ThirdPartyBridgeAdapter[];
    readonly supervisor: AdapterSupervisor;
    readonly signal?: AbortSignal;
}): Promise<BridgeContextAssemblyResult>;
export declare function buildBridgeContextViews(input: {
    readonly config: BridgeConfigV1;
    readonly dshHome: string;
    readonly defaultContextDir: string;
    readonly activeAdapterIds: ReadonlySet<string>;
}): Promise<{
    readonly items: readonly BridgeContextItemView[];
    readonly totalBytes: number;
}>;
