/**
 * Fail-closed `sessionStorage` theme pre-hydration hint for cold F5 reloads.
 *
 * Stores only the last authoritatively applied non-native preset + static-mode flag
 * for the current tab so the first paint avoids a ~450ms flash to DSH native before
 * `/api/agy-acp/themes/status` and `sessions` hydrate. Never overrides live host
 * `colorScheme` and fails closed on missing, restricted, or malformed storage.
 *
 * @module client/features/theme-engine/boot-hint
 */
import type { ThemePresetId } from '../../../shared/constants.js'
import type { RuntimeFamily } from '../../../shared/family.js'
const NON_NATIVE_PRESETS: Record<Exclude<ThemePresetId, 'dsh-native'>, true> = {
  'gemini-optical': true,
  'prism-titanium': true,
  'editorial-warm': true,
}

export const THEME_BOOT_HINT_KEY = 'agy-acp:theme-boot-hint:v1'

export interface ThemeBootHint {
  readonly schemaVersion: 1
  readonly active: Exclude<ThemePresetId, 'dsh-native'>
  readonly family: RuntimeFamily
  readonly staticVisualMode: boolean
}

function getStorage(storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined {
  if (storage !== undefined) return storage ?? undefined
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : undefined
  } catch {
    return undefined
  }
}

function isNonNativePreset(value: unknown): value is Exclude<ThemePresetId, 'dsh-native'> {
  return typeof value === 'string' && value !== 'dsh-native' && Object.prototype.hasOwnProperty.call(NON_NATIVE_PRESETS, value)
}

export function readThemeBootHint(storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null): ThemeBootHint | undefined {
  const store = getStorage(storage)
  if (!store) return undefined
  try {
    const raw = store.getItem(THEME_BOOT_HINT_KEY)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    if (
      !parsed
      || typeof parsed !== 'object'
      || parsed.schemaVersion !== 1
      || !isNonNativePreset(parsed.active)
      || (parsed.family !== 'agy-acp' && parsed.family !== 'dsh')
      || typeof parsed.staticVisualMode !== 'boolean'
    ) {
      store.removeItem(THEME_BOOT_HINT_KEY)
      return undefined
    }
    return {
      schemaVersion: 1,
      active: parsed.active,
      family: parsed.family,
      staticVisualMode: parsed.staticVisualMode,
    }
  } catch {
    try { store.removeItem(THEME_BOOT_HINT_KEY) } catch {}
    return undefined
  }
}

export function writeThemeBootHint(
  hint: Omit<ThemeBootHint, 'schemaVersion'>,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): void {
  const store = getStorage(storage)
  if (!store) return
  try {
    const payload: ThemeBootHint = { schemaVersion: 1, ...hint }
    store.setItem(THEME_BOOT_HINT_KEY, JSON.stringify(payload))
  } catch {
    // Ignore quota or restricted storage contexts.
  }
}

export function clearThemeBootHint(storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null): void {
  const store = getStorage(storage)
  if (!store) return
  try {
    store.removeItem(THEME_BOOT_HINT_KEY)
  } catch {
    // Ignore restricted storage contexts.
  }
}
