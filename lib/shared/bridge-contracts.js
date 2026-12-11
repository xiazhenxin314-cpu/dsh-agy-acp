/**
 * Shared contracts for `@xiaoxia/dsh-agy-acp/bridge` (zero Node / DOM imports).
 *
 * Covers the unified 4-in-1 tool & context bridge configuration (persisted per
 * `$DSH_HOME`), live discovery views, and `/api/agy-acp-bridge/*` HTTP payloads.
 *
 * @module shared/bridge-contracts
 */
export const BRIDGE_PLUGIN_ID = '@xiaoxia/dsh-agy-acp/bridge';
export const BRIDGE_ENTRY_ID = 'agy-acp-bridge';
export const API_BRIDGE_PREFIX = '/api/agy-acp-bridge';
export const API_BRIDGE_STATE_PATH = `${API_BRIDGE_PREFIX}/state`;
export const API_BRIDGE_CONFIG_PATH = `${API_BRIDGE_PREFIX}/config`;
export const API_BRIDGE_FILES_PATH = `${API_BRIDGE_PREFIX}/files`;
/** Default subdirectory under `$DSH_HOME` for user-managed `.md` context files. */
export const DEFAULT_BRIDGE_CONTEXT_SUBDIR = 'dsh-agy-acp';
export function createDefaultBridgeConfig() {
    return {
        version: 1,
        tools: {
            cordisDefaultEnabled: false,
            selectedPresetId: null,
            presetTools: { present: true },
            thirdPartyTools: {},
        },
        context: {
            items: [],
        },
    };
}
//# sourceMappingURL=bridge-contracts.js.map