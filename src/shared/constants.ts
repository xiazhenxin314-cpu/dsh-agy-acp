/** Shared constants for @xiaoxia/dsh-agy-acp (zero Node / DOM imports). */

export const PLUGIN_ID = '@xiaoxia/dsh-agy-acp'
export const THEMES_PLUGIN_ID = '@xiaoxia/dsh-agy-acp/themes'
export const MEMORY_PLUGIN_ID = '@xiaoxia/dsh-agy-acp/memory'
export const CORDIS_PLUGIN_ID = '@xiaoxia/dsh-agy-acp/cordis'
export const PRESENT_PLUGIN_ID = '@xiaoxia/dsh-agy-acp/present'

export const MEMORY_SUBMODULE_NAME = 'agy-acp-memory'
export const CORDIS_SUBMODULE_NAME = 'agy-acp-cordis'
export const PRESENT_SUBMODULE_NAME = 'agy-acp-present'

export const AGY_PROVIDER_ID = 'agy-acp'
export const AGY_PROJECTION_KEY = 'agyAcpRuntime' as const

export const API_PREFIX = '/api/agy-acp'
export const API_STATUS_PATH = `${API_PREFIX}/status`
export const API_CONFIG_PATH = `${API_PREFIX}/config`
export const API_SESSION_OPTIONS_PATH = `${API_PREFIX}/session-options`
export const API_AUTH_STATUS_PATH = `${API_PREFIX}/auth/status`
export const API_AUTH_LOGIN_PATH = `${API_PREFIX}/auth/login`
export const API_AUTH_CALLBACK_PATH = `${API_PREFIX}/auth/callback`
export const API_AUTH_LOGOUT_PATH = `${API_PREFIX}/auth/logout`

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

export const EXCLUDED_MCP_TOOL_NAMES = [
  'run_code',
] as const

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

export const DEFAULT_AGY_AUTO_THEME: ThemePresetId = 'gemini-optical'
export const DEFAULT_CONTEXT_WINDOW = 1_000_000
export const MIN_RECOMMENDED_AGY_VERSION = '1.5.16'
