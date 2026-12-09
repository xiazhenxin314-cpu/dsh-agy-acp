/** Shared constants for @xiaoxia/dsh-agy-acp (zero Node / DOM imports). */

export const PLUGIN_ID = '@xiaoxia/dsh-agy-acp'
export const THEMES_PLUGIN_ID = '@xiaoxia/dsh-agy-acp/themes'
export const PROVIDER_PLUGIN_ID = '@xiaoxia/dsh-agy-acp/provider'
export const MEMORY_PLUGIN_ID = '@xiaoxia/dsh-agy-acp/memory'
export const CORDIS_PLUGIN_ID = '@xiaoxia/dsh-agy-acp/cordis'
export const PRESENT_PLUGIN_ID = '@xiaoxia/dsh-agy-acp/present'
export const IMAGE_GEN_PLUGIN_ID = '@xiaoxia/dsh-agy-acp/image-gen'
export const TELEMETRY_PLUGIN_ID = '@xiaoxia/dsh-agy-acp/telemetry'
export const SWARM_PLUGIN_ID = '@xiaoxia/dsh-agy-acp/swarm'

export const MEMORY_SUBMODULE_NAME = 'agy-acp-memory'
export const CORDIS_SUBMODULE_NAME = 'agy-acp-cordis'
export const PRESENT_SUBMODULE_NAME = 'agy-acp-present'
export const IMAGE_GEN_SUBMODULE_NAME = 'agy-acp-image-gen'
export const TELEMETRY_SUBMODULE_NAME = 'agy-acp-telemetry'
export const SWARM_SUBMODULE_NAME = 'agy-acp-swarm'

export const AGY_PROVIDER_ID = 'agy-acp'
export const AGY_PROJECTION_KEY = 'agyAcpRuntime' as const
export const AGY_TELEMETRY_PROJECTION_NAME = 'agyAcpTelemetry' as const
export const AGY_TELEMETRY_STATE_VERSION = 1

/** Pre-v3 engine event spelling, kept exclusively for legacy classification. */
export const AGY_ENGINE_EVENT_TYPE = 'agy-acp/engine' as const

export const API_PREFIX = '/api/agy-acp'
export const API_STATUS_PATH = `${API_PREFIX}/status`
export const API_CONFIG_PATH = `${API_PREFIX}/config`
export const API_SESSION_OPTIONS_PATH = `${API_PREFIX}/session-options`
export const API_SESSION_ENGINE_PATH = `${API_PREFIX}/session-engine`
export const API_COMMANDS_PATH = `${API_PREFIX}/commands`
export const API_TELEMETRY_PATH = `${API_PREFIX}/telemetry`
export const API_WORKBENCH_PATH = `${API_PREFIX}/workbench`
export const API_WORKBENCH_TRANSCRIPT_PATH = `${API_PREFIX}/workbench/transcript`
export const API_WORKBENCH_ARTIFACT_PATH = `${API_PREFIX}/workbench/artifact`
export const API_AUTH_STATUS_PATH = `${API_PREFIX}/auth/status`
export const API_AUTH_LOGIN_PATH = `${API_PREFIX}/auth/login`
export const API_AUTH_CALLBACK_PATH = `${API_PREFIX}/auth/callback`
export const API_AUTH_LOGOUT_PATH = `${API_PREFIX}/auth/logout`

/**
 * `./themes` subpath plugin ("Antigravity ACP 主题引擎"): its Loader entry id and the HTTP
 * surface it owns. Every UI/UX setting — skins, zero-GPU static mode, the Gemini_ASCII
 * starfield, and the Hero copy — is served from here, never from the main entry.
 */
export const THEMES_ENTRY_ID = 'agy-acp-themes'
export const API_THEMES_PREFIX = '/api/agy-acp-themes'
export const API_THEMES_STATUS_PATH = `${API_THEMES_PREFIX}/status`
export const API_THEMES_CONFIG_PATH = `${API_THEMES_PREFIX}/config`

/** `./provider` subpath plugin: bridges existing DSH `ctx.llm` models into `agy acp`. */
export const PROVIDER_ENTRY_ID = 'agy-acp-provider'
export const API_PROVIDER_PREFIX = '/api/agy-acp-provider'
export const API_PROVIDER_STATUS_PATH = `${API_PROVIDER_PREFIX}/status`
export const API_PROVIDER_CONFIG_PATH = `${API_PROVIDER_PREFIX}/config`
export const DSH_BRIDGE_MODEL_PREFIX = 'dsh-bridge:'

export function encodeBridgedModelId(provider: string, model: string): string {
  return `${DSH_BRIDGE_MODEL_PREFIX}${provider}/${model}`
}

export function parseBridgedModelId(modelId: string | undefined | null): { readonly provider: string; readonly model: string } | null {
  if (typeof modelId !== 'string' || !modelId.startsWith(DSH_BRIDGE_MODEL_PREFIX)) return null
  const rest = modelId.slice(DSH_BRIDGE_MODEL_PREFIX.length)
  const slash = rest.indexOf('/')
  if (slash <= 0 || slash >= rest.length - 1) return null
  const provider = rest.slice(0, slash).trim()
  const model = rest.slice(slash + 1).trim()
  if (!provider || !model) return null
  return { provider, model }
}

export function isBridgedModelId(modelId: string | undefined | null): boolean {
  return parseBridgedModelId(modelId) !== null
}

export const MEMORY_MCP_TOOL_NAMES = [
  'memory_recall',
  'memory_write_root',
  'memory_write_logfile',
  'memory_correct',
  'memory_creator',
] as const

export const CORDIS_MCP_TOOL_NAMES = [
  'cordis_inspect',
  'plugin_manager',
  'plugin_market',
] as const

export const PRESENT_MCP_TOOL_NAMES = [
  'present',
] as const

export const IMAGE_GEN_TOOL_NAMES = [
  'generate_image',
  'generate_images',
  'edit_image',
  'find_inspiration',
  'canvas_state',
  'view_canvas',
] as const

export type ImageGenToolName = (typeof IMAGE_GEN_TOOL_NAMES)[number]

export const ACP_SESSION_MODES = ['default', 'accept-edits', 'plan'] as const

export type AcpSessionMode = (typeof ACP_SESSION_MODES)[number]

/**
 * DSH-native command names that stay owned by `dsh-client-ui-commands`
 * and must be excluded from AGY skill entries.
 */
export const DSH_COMMAND_GROUP_NAMES: ReadonlySet<string> = new Set([
  'plan',
  'compact',
  'goal',
  'permission',
  'model',
  'export',
  'file',
  'feedback',
])

export const AGY_SKILL_TRIGGER_SOURCE_NAME = 'agy-skill' as const

export const AGY_TURBO_PERMISSION_PRESETS = {
  default: { acpMode: 'default', autoApprove: false },
  'accept-edits': { acpMode: 'accept-edits', autoApprove: false },
  turbo: { acpMode: 'accept-edits', autoApprove: true },
  plan: { acpMode: 'plan', autoApprove: false },
} as const

export type AgyPermissionPresetId = keyof typeof AGY_TURBO_PERMISSION_PRESETS

/**
 * Local DSH tools that collide with Antigravity ACP's native execution tools
 * (or PTC `run_code`) and must never be re-exported to AGY over MCP.
 * Non-conflicting user-installed DSH plugin tools & external MCP tools are allowed.
 */
export const EXCLUDED_MCP_TOOL_NAMES = [
  'run_code',
  'cua_run_code',
  'bash',
  'pwsh',
  'read',
  'edit',
  'write',
  'apply_patch',
  'grep',
  'glob',
  'web_search',
  'web_fetch',
  'read_image',
] as const

/** Native DSH tool names emitted by AcpAgentDriver into SessionEvent logs. */
export const NATIVE_ACP_PROXY_TOOL_NAMES = [
  'read',
  'edit',
  'write',
  'bash',
  'grep',
  'glob',
  'web_search',
  'web_fetch',
  'todo_write',
  'acp_other',
] as const

export type NativeAcpProxyToolName = (typeof NATIVE_ACP_PROXY_TOOL_NAMES)[number]

/** Legacy ACP proxy tool names retained for type compatibility. */
export const ACP_PROXY_TOOL_NAMES = [
  'acp_read',
  'acp_edit',
  'acp_execute',
  'acp_search',
  'acp_fetch',
  'acp_think',
  'acp_other',
] as const

export type AcpProxyToolName = (typeof ACP_PROXY_TOOL_NAMES)[number]

export const THEME_IDS = [
  'dsh-native',
  'gemini-optical',
  'prism-titanium',
  'editorial-warm',
] as const

export type ThemePresetId = (typeof THEME_IDS)[number]

export const HERO_ASCII_LAYOUTS = ['twins-diagonal', 'twins-orbit'] as const
export type HeroAsciiLayout = (typeof HERO_ASCII_LAYOUTS)[number]

export const HERO_ASCII_COLOR_MODES = ['mono-tint', 'pure-mono', 'aurora'] as const
export type HeroAsciiColorMode = (typeof HERO_ASCII_COLOR_MODES)[number]

export const HERO_ASCII_CELL_SIZES = [12, 10, 8] as const
export type HeroAsciiCellSize = (typeof HERO_ASCII_CELL_SIZES)[number]

export const DEFAULT_AGY_AUTO_THEME: ThemePresetId = 'gemini-optical'

/** Longest Hero headline / badge the theme engine accepts, in characters. */
export const MAX_HERO_TITLE_LEN = 80
export const MAX_HERO_BADGE_LEN = 32
export const DEFAULT_CONTEXT_WINDOW = 1_000_000
export const GEMINI_CONTEXT_WINDOW = 1_048_576
export const CLAUDE_CONTEXT_WINDOW = 1_000_000
export const MIN_RECOMMENDED_AGY_VERSION = '1.5.16'

/** Resolve expected context window tokens for an Antigravity ACP model ID. */
export function contextWindowForAgyModel(modelId: string | undefined | null): number {
  const id = typeof modelId === 'string' ? modelId.trim().toLowerCase() : ''
  if (!id) return DEFAULT_CONTEXT_WINDOW
  if (id.includes('gemini')) return GEMINI_CONTEXT_WINDOW
  if (id.includes('claude')) return CLAUDE_CONTEXT_WINDOW
  return DEFAULT_CONTEXT_WINDOW
}
