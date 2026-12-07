/**
 * Process-wide registry shared by the `./themes` subpath plugin and the surfaces
 * that must reach it: whether the theme engine entry is running, and the one
 * writer allowed to persist its settings.
 *
 * @module host/theme-state
 */
import type { ThemesConfigWriter, ThemesWriteResult } from './themes-config.js'

const activeRegistrations = new Map<symbol, ThemesConfigWriter | undefined>()
let activeWriter: ThemesConfigWriter | undefined

function syncActiveWriter(): void {
  activeWriter = undefined
  for (const writer of activeRegistrations.values()) {
    if (writer) activeWriter = writer
  }
}

export function registerThemesActivation(writer?: ThemesConfigWriter): () => void {
  const token = Symbol('themes-activation')
  activeRegistrations.set(token, writer)
  syncActiveWriter()
  let released = false
  return () => {
    if (released) return
    released = true
    activeRegistrations.delete(token)
    syncActiveWriter()
  }
}

export function isThemesPluginEnabled(): boolean {
  return activeRegistrations.size > 0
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
