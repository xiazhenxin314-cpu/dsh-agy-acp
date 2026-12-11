/**
 * Three-tier DSH tool discovery for `@xiaoxia/dsh-agy-acp/bridge`:
 * 1. Built-in Cordis developer suite (`cordis_inspect`, `plugin_manager`, `plugin_market`).
 * 2. Non-PTC DSH Presets (fail-closed: excludes any preset mounting `@deepseek-ai/dsh-tool-registry-ptc`
 *    or when composition inventory cannot be verified).
 * 3. Third-party DSH plugin tool pool (matched against self-contained adapters for
 *    provenance & health, with unmatched text tools exposed automatically).
 *
 * @module host/bridge/tool-discovery
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { BridgeConfigV1, BridgePresetView, BridgeToolItemView } from '../../shared/bridge-contracts.js';
import type { McpBridgeToolDescriptor } from '../mcp/mcp-bridge.js';
import type { AdapterSupervisor, ThirdPartyBridgeAdapter } from './adapter-contract.js';
export interface ToolsServiceLike {
    getAll?(scope?: unknown): readonly ToolDefinition[];
    get?(name: string, scope?: unknown): ToolDefinition | undefined;
    execute?(input: {
        readonly calls: readonly unknown[];
        readonly signal: AbortSignal;
        readonly agent?: Agent;
    }): Promise<{
        readonly results: readonly {
            readonly result: {
                readonly isError: boolean;
                readonly content: readonly unknown[];
            };
        }[];
    }>;
}
export declare function isBridgeableToolName(name: string): boolean;
export declare function toMcpDescriptor(tool: ToolDefinition): McpBridgeToolDescriptor;
export declare function resolveToolsService(ctx: Context, agent?: Agent): ToolsServiceLike | undefined;
/**
 * Collects live tools visible in `scope`, supplementing `getAll(scope)` with
 * individual `get(name, scope)` probes for Cordis & adapter-declared tool names
 * so PTC-wrapped scopes still surface non-PTC tools cleanly.
 */
export declare function collectScopedTools(service: ToolsServiceLike | undefined, scope: unknown, adapters: readonly ThirdPartyBridgeAdapter[]): Map<string, ToolDefinition>;
export interface DiscoveredToolsSnapshot {
    readonly cordisTools: readonly BridgeToolItemView[];
    readonly presets: readonly BridgePresetView[];
    readonly thirdPartyTools: readonly BridgeToolItemView[];
    readonly activeAdapterIds: ReadonlySet<string>;
}
export declare function discoverToolsForSettings(ctx: Context, config: BridgeConfigV1, adapters: readonly ThirdPartyBridgeAdapter[], supervisor: AdapterSupervisor): Promise<DiscoveredToolsSnapshot>;
/**
 * Resolve the exact set of DSH tools allowed for one live Agent session.
 */
export declare function resolveAllowedToolsForAgent(input: {
    readonly ctx: Context;
    readonly agent: Agent;
    readonly sessionId: string;
    readonly config: BridgeConfigV1;
    readonly cordisEnabled: boolean;
    readonly adapters: readonly ThirdPartyBridgeAdapter[];
    readonly supervisor: AdapterSupervisor;
}): Map<string, ToolDefinition>;
