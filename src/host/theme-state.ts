/**
 * Process-wide registry shared by the `./themes` subpath plugin and the surfaces
 * that must reach it: whether the theme engine entry is running, and the one
 * writer allowed to persist its settings.
 *
 * @module host/theme-state
 */
import type { ThemesConfigWriter, ThemesWriteResult } from './themes-config.js'

let activeThemesRegistrations = 0
let activeWriter: ThemesConfigWriter | undefined

export function registerThemesActivation(writer?: ThemesConfigWriter): () => void {
  activeThemesRegistrations += 1
  if (writer) activeWriter = writer
  return () => {
    activeThemesRegistrations = Math.max(0, activeThemesRegistrations - 1)
    if (activeThemesRegistrations === 0) activeWriter = undefined
  }
}

export function isThemesPluginEnabled(): boolean {
  return activeThemesRegistrations > 0
}

/**
 * Write theme settings through the theme entry's own row. A disabled engine
 * refuses the write (409) rather than reporting a change nobody persisted.
 */
export async function writeThemesConfig(payload: Record<string, unknown>): Promise<ThemesWriteResult> {
  if (!activeWriter || !isThemesPluginEnabled()) {
    return { status: 409, error: 'Theme engine is disabled' }
  }
  return activeWriter.write(payload)
}
