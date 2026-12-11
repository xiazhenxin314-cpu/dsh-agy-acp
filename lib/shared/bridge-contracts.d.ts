/**
 * Shared contracts for `@xiaoxia/dsh-agy-acp/bridge` (zero Node / DOM imports).
 *
 * Covers the unified 4-in-1 tool & context bridge configuration (persisted per
 * `$DSH_HOME`), live discovery views, and `/api/agy-acp-bridge/*` HTTP payloads.
 *
 * @module shared/bridge-contracts
 */
export declare const BRIDGE_PLUGIN_ID = "@xiaoxia/dsh-agy-acp/bridge";
export declare const BRIDGE_ENTRY_ID = "agy-acp-bridge";
export declare const API_BRIDGE_PREFIX = "/api/agy-acp-bridge";
export declare const API_BRIDGE_STATE_PATH = "/api/agy-acp-bridge/state";
export declare const API_BRIDGE_CONFIG_PATH = "/api/agy-acp-bridge/config";
export declare const API_BRIDGE_FILES_PATH = "/api/agy-acp-bridge/files";
/** Default subdirectory under `$DSH_HOME` for user-managed `.md` context files. */
export declare const DEFAULT_BRIDGE_CONTEXT_SUBDIR = "dsh-agy-acp";
export interface BridgeFileContextItem {
    readonly kind: 'file';
    readonly id: string;
    readonly enabled: boolean;
    readonly order: number;
    /** Single `.md` file path (absolute or relative to `$DSH_HOME/dsh-agy-acp`). */
    readonly filePath: string;
    readonly label?: string;
}
export interface BridgePluginContextItem {
    readonly kind: 'plugin';
    readonly id: string;
    readonly enabled: boolean;
    readonly order: number;
    readonly sectionId: string;
    readonly adapterId: string;
    readonly sourceLabel: string;
}
export type BridgeContextItem = BridgeFileContextItem | BridgePluginContextItem;
export interface BridgeToolsConfig {
    /** Default Cordis Dev Toolbox toggle state for new AGY ACP sessions. */
    readonly cordisDefaultEnabled: boolean;
    /** Selected non-PTC DSH preset id for progressive tool disclosure, or null. */
    readonly selectedPresetId: string | null;
    /** Per-tool toggle map for tools exposed by the selected non-PTC preset. */
    readonly presetTools: Readonly<Record<string, boolean>>;
    /** Per-tool toggle map for third-party DSH plugin tools. */
    readonly thirdPartyTools: Readonly<Record<string, boolean>>;
}
export interface BridgeContextConfig {
    /** Unified ordered list of per-`$DSH_HOME` `.md` files and plugin context sections. */
    readonly items: readonly BridgeContextItem[];
}
export interface BridgeConfigV1 {
    readonly version: 1;
    readonly tools: BridgeToolsConfig;
    readonly context: BridgeContextConfig;
}
export type BridgeAdapterStatus = 'ok' | 'inactive' | 'error';
export type BridgeContextItemStatus = 'ok' | 'missing' | 'inactive' | 'error';
export interface BridgeToolItemView {
    readonly name: string;
    readonly description: string;
    readonly enabled: boolean;
    readonly available: boolean;
    readonly sourceLabel: string;
    readonly adapterId?: string;
    readonly adapterStatus?: BridgeAdapterStatus;
    readonly adapterError?: string;
}
export interface BridgePresetView {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
    readonly tools: readonly BridgeToolItemView[];
}
export interface BridgeContextItemView {
    readonly id: string;
    readonly kind: 'file' | 'plugin';
    readonly enabled: boolean;
    readonly order: number;
    readonly title: string;
    readonly sourceLabel: string;
    readonly filePath?: string;
    readonly sectionId?: string;
    readonly adapterId?: string;
    readonly byteSize: number;
    readonly status: BridgeContextItemStatus;
    readonly error?: string;
}
export interface BridgeStateResponse {
    readonly enabled: true;
    readonly dshHome: string;
    readonly defaultContextDir: string;
    readonly config: BridgeConfigV1;
    readonly cordisTools: readonly BridgeToolItemView[];
    readonly presets: readonly BridgePresetView[];
    readonly thirdPartyTools: readonly BridgeToolItemView[];
    readonly contextItems: readonly BridgeContextItemView[];
    readonly totalContextBytes: number;
}
export interface BridgeFileEntry {
    readonly name: string;
    readonly path: string;
    readonly kind: 'file' | 'dir';
    readonly byteSize?: number;
}
export interface BridgeFilesResponse {
    readonly dir: string;
    readonly dshHome: string;
    readonly entries: readonly BridgeFileEntry[];
}
export interface UpdateBridgeConfigRequest {
    readonly tools?: {
        readonly cordisDefaultEnabled?: boolean;
        readonly selectedPresetId?: string | null;
        readonly presetTools?: Readonly<Record<string, boolean>>;
        readonly thirdPartyTools?: Readonly<Record<string, boolean>>;
    };
    readonly context?: {
        readonly items?: readonly BridgeContextItem[];
    };
}
export declare function createDefaultBridgeConfig(): BridgeConfigV1;
