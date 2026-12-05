import type { ThemePresetId } from '../../../shared/constants.js'
import type { AgyThemeConfigSnapshot } from '../../../shared/contracts.js'

export function resolveActiveTheme(
  themesEnabled: boolean, isAgyActive: boolean, config: AgyThemeConfigSnapshot,
): ThemePresetId {
  if (!themesEnabled) return 'dsh-native'
  if (!config.manualOverride && isAgyActive && config.agyAutoLink) return config.agyAutoTheme
  return config.activeTheme
}
