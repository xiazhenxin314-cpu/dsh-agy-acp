/** Shared constants for @xiaoxia/dsh-agy-acp (zero Node / DOM imports). */
export declare const PLUGIN_ID = "@xiaoxia/dsh-agy-acp";
export declare const THEMES_PLUGIN_ID = "@xiaoxia/dsh-agy-acp/themes";
export declare const PROVIDER_PLUGIN_ID = "@xiaoxia/dsh-agy-acp/provider";
export declare const BRIDGE_PLUGIN_ID = "@xiaoxia/dsh-agy-acp/bridge";
export declare const TELEMETRY_PLUGIN_ID = "@xiaoxia/dsh-agy-acp/telemetry";
export declare const SWARM_PLUGIN_ID = "@xiaoxia/dsh-agy-acp/swarm";
export declare const SUBAGENTS_PLUGIN_ID = "@xiaoxia/dsh-agy-acp/subagents";
export declare const BRIDGE_SUBMODULE_NAME = "agy-acp-bridge";
export declare const TELEMETRY_SUBMODULE_NAME = "agy-acp-telemetry";
export declare const SWARM_SUBMODULE_NAME = "agy-acp-swarm";
export declare const SUBAGENTS_SUBMODULE_NAME = "agy-acp-subagents";
export declare const AGY_PROVIDER_ID = "agy-acp";
export declare const AGY_PROJECTION_KEY: "agyAcpRuntime";
export declare const AGY_TELEMETRY_PROJECTION_NAME: "agyAcpTelemetry";
export declare const AGY_TELEMETRY_STATE_VERSION = 1;
/** Pre-v3 engine event spelling, kept exclusively for legacy classification. */
export declare const AGY_ENGINE_EVENT_TYPE: "agy-acp/engine";
export declare const API_PREFIX = "/api/agy-acp";
export declare const API_STATUS_PATH = "/api/agy-acp/status";
export declare const API_CONFIG_PATH = "/api/agy-acp/config";
export declare const API_SESSION_OPTIONS_PATH = "/api/agy-acp/session-options";
export declare const API_SESSION_ENGINE_PATH = "/api/agy-acp/session-engine";
export declare const API_COMMANDS_PATH = "/api/agy-acp/commands";
export declare const API_TELEMETRY_PATH = "/api/agy-acp/telemetry";
export declare const API_WORKBENCH_PATH = "/api/agy-acp/workbench";
export declare const API_WORKBENCH_TRANSCRIPT_PATH = "/api/agy-acp/workbench/transcript";
export declare const API_WORKBENCH_ARTIFACT_PATH = "/api/agy-acp/workbench/artifact";
export declare const API_AUTH_STATUS_PATH = "/api/agy-acp/auth/status";
export declare const API_AUTH_LOGIN_PATH = "/api/agy-acp/auth/login";
export declare const API_AUTH_CALLBACK_PATH = "/api/agy-acp/auth/callback";
export declare const API_AUTH_LOGOUT_PATH = "/api/agy-acp/auth/logout";
/**
 * `./themes` subpath plugin ("Antigravity ACP 主题引擎"): its Loader entry id and the HTTP
 * surface it owns. Every UI/UX setting — skins, zero-GPU static mode, the Gemini_ASCII
 * starfield, and the Hero copy — is served from here, never from the main entry.
 */
export declare const THEMES_ENTRY_ID = "agy-acp-themes";
export declare const API_THEMES_PREFIX = "/api/agy-acp-themes";
export declare const API_THEMES_STATUS_PATH = "/api/agy-acp-themes/status";
export declare const API_THEMES_CONFIG_PATH = "/api/agy-acp-themes/config";
/** `./provider` subpath plugin: bridges existing DSH `ctx.llm` models into `agy acp`. */
export declare const PROVIDER_ENTRY_ID = "agy-acp-provider";
export declare const API_PROVIDER_PREFIX = "/api/agy-acp-provider";
export declare const API_PROVIDER_STATUS_PATH = "/api/agy-acp-provider/status";
export declare const API_PROVIDER_CONFIG_PATH = "/api/agy-acp-provider/config";
/** `./subagents` subpath plugin: spawns native DSH `ctx.subagents` workers from AGY ACP. */
export declare const API_SUBAGENTS_PREFIX = "/api/agy-acp-subagents";
export declare const API_SUBAGENTS_STATUS_PATH = "/api/agy-acp-subagents/status";
export declare const API_SUBAGENTS_CONFIG_PATH = "/api/agy-acp-subagents/config";
export declare const DSH_BRIDGE_MODEL_PREFIX = "dsh-bridge:";
export declare function encodeBridgedModelId(provider: string, model: string): string;
export declare function parseBridgedModelId(modelId: string | undefined | null): {
    readonly provider: string;
    readonly model: string;
} | null;
export declare function isBridgedModelId(modelId: string | undefined | null): boolean;
/** Built-in DSH Cordis developer suite tools (explicitly excluding `run_code`). */
export declare const CORDIS_MCP_TOOL_NAMES: readonly ["cordis_inspect", "plugin_manager", "plugin_market"];
export declare const ACP_SESSION_MODES: readonly ["default", "accept-edits", "plan"];
export type AcpSessionMode = (typeof ACP_SESSION_MODES)[number];
/**
 * DSH-native command names that stay owned by `dsh-client-ui-commands`
 * and must be excluded from AGY skill entries.
 */
export declare const DSH_COMMAND_GROUP_NAMES: ReadonlySet<string>;
export declare const AGY_SKILL_TRIGGER_SOURCE_NAME: "agy-skill";
export declare const AGY_TURBO_PERMISSION_PRESETS: {
    readonly default: {
        readonly acpMode: "default";
        readonly autoApprove: false;
    };
    readonly 'accept-edits': {
        readonly acpMode: "accept-edits";
        readonly autoApprove: false;
    };
    readonly turbo: {
        readonly acpMode: "accept-edits";
        readonly autoApprove: true;
    };
    readonly plan: {
        readonly acpMode: "plan";
        readonly autoApprove: false;
    };
};
export type AgyPermissionPresetId = keyof typeof AGY_TURBO_PERMISSION_PRESETS;
/**
 * Local DSH tools that collide with Antigravity ACP's native execution tools
 * (or PTC `run_code`) and must never be re-exported to AGY over MCP.
 * Non-conflicting user-installed DSH plugin tools & external MCP tools are allowed.
 */
export declare const EXCLUDED_MCP_TOOL_NAMES: readonly ["run_code", "cua_run_code", "bash", "pwsh", "read", "edit", "write", "apply_patch", "grep", "glob", "web_search", "web_fetch", "read_image"];
/** Native DSH tool names emitted by AcpAgentDriver into SessionEvent logs. */
export declare const NATIVE_ACP_PROXY_TOOL_NAMES: readonly ["read", "edit", "write", "bash", "grep", "glob", "web_search", "web_fetch", "todo_write", "acp_other"];
export type NativeAcpProxyToolName = (typeof NATIVE_ACP_PROXY_TOOL_NAMES)[number];
/** Legacy ACP proxy tool names retained for type compatibility. */
export declare const ACP_PROXY_TOOL_NAMES: readonly ["acp_read", "acp_edit", "acp_execute", "acp_search", "acp_fetch", "acp_think", "acp_other"];
export type AcpProxyToolName = (typeof ACP_PROXY_TOOL_NAMES)[number];
export declare const THEME_IDS: readonly ["dsh-native", "gemini-optical", "prism-titanium", "editorial-warm"];
export type ThemePresetId = (typeof THEME_IDS)[number];
export declare const HERO_ASCII_LAYOUTS: readonly ["twins-diagonal", "twins-orbit"];
export type HeroAsciiLayout = (typeof HERO_ASCII_LAYOUTS)[number];
export declare const HERO_ASCII_COLOR_MODES: readonly ["mono-tint", "pure-mono", "aurora"];
export type HeroAsciiColorMode = (typeof HERO_ASCII_COLOR_MODES)[number];
export declare const HERO_ASCII_CELL_SIZES: readonly [12, 10, 8];
export type HeroAsciiCellSize = (typeof HERO_ASCII_CELL_SIZES)[number];
export declare const DEFAULT_AGY_AUTO_THEME: ThemePresetId;
/** Longest Hero headline / badge the theme engine accepts, in characters. */
export declare const MAX_HERO_TITLE_LEN = 80;
export declare const MAX_HERO_BADGE_LEN = 32;
export declare const DEFAULT_CONTEXT_WINDOW = 1000000;
export declare const GEMINI_CONTEXT_WINDOW = 1048576;
export declare const CLAUDE_CONTEXT_WINDOW = 1000000;
export declare const MIN_RECOMMENDED_AGY_VERSION = "1.5.16";
/** Resolve expected context window tokens for an Antigravity ACP model ID. */
export declare function contextWindowForAgyModel(modelId: string | undefined | null): number;
