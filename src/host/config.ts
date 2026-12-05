import z from '@deepseek-ai/schemastery'
import { DEFAULT_AGY_AUTO_THEME, THEME_IDS, type ThemePresetId } from '../shared/constants.js'

export interface VolatileField<T> {
  get(): T
  set(value: T): void
}

export interface AgyAcpPluginConfig {
  /** Path or command name of the Antigravity CLI binary. */
  agyBin: string
  /** Whether Turn-1 lock also freezes intra-family AGY model switching. */
  strictSingleModelLock: boolean
  /** Volatile UI theme preset preference. */
  activeTheme: VolatileField<ThemePresetId>
  /** Volatile flag: auto-switch to agyAutoTheme when entering an AGY session. */
  agyAutoLink: VolatileField<boolean>
  /** Volatile theme linked automatically in AGY mode unless manually overridden. */
  agyAutoTheme: VolatileField<ThemePresetId>
  /** Volatile flag: true when user manually picked a theme inside an AGY session. */
  manualOverride: VolatileField<boolean>
}

export const Config = z.object({
  agyBin: z.string().default('agy').description('Antigravity CLI command or path.'),
  strictSingleModelLock: z
    .boolean()
    .default(false)
    .description('Lock even intra-family model switches after Turn 1 when true.'),
  activeTheme: z
    .union([...THEME_IDS])
    .default('dsh-native')
    .volatile()
    .description('Active frontend theme preset.'),
  agyAutoLink: z
    .boolean()
    .default(true)
    .volatile()
    .description('Automatically apply the linked theme when AGY ACP is active.'),
  agyAutoTheme: z
    .union([...THEME_IDS])
    .default(DEFAULT_AGY_AUTO_THEME)
    .volatile()
    .description('Theme preset linked automatically for AGY ACP.'),
  manualOverride: z
    .boolean()
    .default(false)
    .volatile()
    .description('Whether the user manually overrode the theme in the current context.'),
}) as unknown as z<AgyAcpPluginConfig>
