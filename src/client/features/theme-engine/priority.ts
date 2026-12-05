import type { ThemePresetId } from '../../../shared/constants.js'
import type { AgyThemeConfigSnapshot } from '../../../shared/contracts.js'

/**
 * Deterministic per-engine theme resolution:
 * DSH sessions always use `config.dshTheme`, and AGY ACP sessions always use `config.agyTheme`.
 */
export function resolveActiveTheme(
  themesEnabled: boolean,
  isAgyActive: boolean,
  config: AgyThemeConfigSnapshot,
): ThemePresetId {
  if (!themesEnabled) return 'dsh-native'
  if (isAgyActive) {
    return config.agyTheme ?? config.agyAutoTheme ?? 'gemini-optical'
  }
  return config.dshTheme ?? config.activeTheme ?? 'dsh-native'
}
