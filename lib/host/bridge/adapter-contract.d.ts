/**
 * Self-contained third-party adapter contract and one-boundary fault isolation.
 *
 * Each adapter owns its tool matcher, runtime-context exemptions, compaction
 * exemptions, native unwrap names, and residual prompt guidance in one file.
 * Fault isolation happens strictly at the adapter invocation boundary so a
 * broken third-party plugin degrades cleanly without crashing McpBridge or ACP.
 *
 * @module host/bridge/adapter-contract
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { AssembledSection } from '@deepseek-ai/dsh-system-prompt';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { BridgeAdapterStatus } from '../../shared/bridge-contracts.js';
export interface AdapterContextFragment {
    readonly sectionId: string;
    readonly title: string;
    readonly defaultOrder: number;
    readonly content: string;
    readonly sourceLabel: string;
}
export interface AdapterGuidanceResult {
    readonly sectionId: string;
    readonly title: string;
    readonly defaultOrder: number;
    readonly content: string;
}
export interface ThirdPartyBridgeAdapter {
    readonly id: string;
    readonly sourceLabel: string;
    /** Runtime context name prefixes allowed through trajectory-prompt when active. */
    readonly runtimeContextPrefixes?: readonly string[];
    /** Compaction-guard markers exempted from stripping when active (single source of truth). */
    readonly compactionExemptMarkers?: readonly string[];
    /** Native tool names that should unwrap from `mcp_dsh_<name>` in Journal. */
    readonly unwrapToolNames?: readonly string[];
    /** Known tool names to probe individually when `getAll` is filtered (e.g. scoped/PTC). */
    readonly probeToolNames?: readonly string[];
    /** Runtime presence probe against live scoped tools. Empty result = dormant. */
    matchTools(liveTools: ReadonlyMap<string, ToolDefinition>): readonly string[];
    /** Optional symmetric prompt guidance, only called when adapter is active. */
    buildGuidance?(input: {
        readonly bridgedTools: ReadonlySet<string>;
    }): AdapterGuidanceResult | null;
    /** Optional plugin-owned context sections (e.g. deployment:soul / deployment:memory). */
    prepareContextSections?(input: {
        readonly ctx: Context;
        readonly agent: Agent;
        readonly rawSections: readonly AssembledSection[];
        readonly signal?: AbortSignal;
    }): Promise<readonly AdapterContextFragment[]> | readonly AdapterContextFragment[];
    /** Optional lifecycle hook when `./bridge` starts (returns disposer). */
    attach?(ctx: Context): () => void;
    /** Optional per-session cleanup hook. */
    clearSession?(sessionOrAgentId: string): void;
}
export interface AdapterHealth {
    readonly status: BridgeAdapterStatus;
    readonly error?: string;
}
export declare class AdapterSupervisor {
    private readonly logWarn;
    private readonly health;
    constructor(logWarn: (msg: string) => void);
    getHealth(adapterId: string): AdapterHealth;
    private recordOk;
    private recordError;
    attach(adapter: ThirdPartyBridgeAdapter, ctx: Context): () => void;
    matchTools(adapter: ThirdPartyBridgeAdapter, liveTools: ReadonlyMap<string, ToolDefinition>): readonly string[];
    buildGuidance(adapter: ThirdPartyBridgeAdapter, bridgedTools: ReadonlySet<string>): AdapterGuidanceResult | null;
    prepareContextSections(adapter: ThirdPartyBridgeAdapter, ctx: Context, agent: Agent, rawSections: readonly AssembledSection[], signal?: AbortSignal, timeoutMs?: number): Promise<readonly AdapterContextFragment[]>;
}
