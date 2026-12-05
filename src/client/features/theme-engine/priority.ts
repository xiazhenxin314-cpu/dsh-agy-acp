import type { ThemePresetId } from '../../../shared/constants.js'
import type { AgyThemeConfigSnapshot } from '../../../shared/contracts.js'

const VALID_PRESETS = new Set<string>([
  'dsh-native',
  'gemini-optical',
  'prism-titanium',
  'editorial-warm',
])

function asValidPreset(value: unknown): ThemePresetId | undefined {
  return typeof value === 'string' && VALID_PRESETS.has(value)
    ? (value as ThemePresetId)
    : undefined
}

/**
 * Deterministic per-engine theme resolution:
 * DSH sessions always use `config.dshTheme`, and AGY ACP sessions always use `config.agyTheme`.
 */
export function resolveActiveTheme(
  themesEnabled: boolean,
  isAgyActive: boolean,
  config?: AgyThemeConfigSnapshot | null,
): ThemePresetId {
  if (!themesEnabled || !config) return 'dsh-native'
  if (isAgyActive) {
    return asValidPreset(config.agyTheme) ?? asValidPreset(config.agyAutoTheme) ?? 'gemini-optical'
  }
  return asValidPreset(config.dshTheme) ?? asValidPreset(config.activeTheme) ?? 'dsh-native'
}
