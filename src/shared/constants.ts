/** Shared constants for @xiaoxia/dsh-agy-acp (zero Node / DOM imports). */

export const PLUGIN_ID = '@xiaoxia/dsh-agy-acp'
export const THEMES_PLUGIN_ID = '@xiaoxia/dsh-agy-acp/themes'
export const AGY_PROVIDER_ID = 'agy-acp'
export const AGY_PROJECTION_KEY = 'agyAcpRuntime' as const

export const API_PREFIX = '/api/agy-acp'
export const API_STATUS_PATH = `${API_PREFIX}/status`
export const API_CONFIG_PATH = `${API_PREFIX}/config`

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
