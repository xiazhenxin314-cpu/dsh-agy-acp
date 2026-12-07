/**
 * Config owned by the `./themes` subpath plugin ("Antigravity ACP 主题引擎"):
 * skins, zero-GPU static mode, the Gemini_ASCII starfield, and the Hero copy.
 *
 * The main entry keeps no theme field, no theme validation, and no theme write path:
 * this module owns all three, and {@link readThemesConfigPatch} is the single validator
 * every surface (theme route, main-entry compatibility route) goes through.
 *
 * @module host/themes-config
 */
import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_AGY_AUTO_THEME,
  HERO_ASCII_CELL_SIZES,
  HERO_ASCII_COLOR_MODES,
  HERO_ASCII_LAYOUTS,
  MAX_HERO_BADGE_LEN,
  MAX_HERO_TITLE_LEN,
  PLUGIN_ID,
  THEME_IDS,
  THEMES_ENTRY_ID,
  THEMES_PLUGIN_ID,
  type HeroAsciiCellSize,
  type HeroAsciiColorMode,
  type HeroAsciiLayout,
  type ThemePresetId,
} from '../shared/constants.js'
import type { AgyThemesConfigSnapshot } from '../shared/contracts.js'
import type { VolatileField } from './config.js'

export interface AgyThemesPluginConfig {
  /** Volatile UI theme preset for DSH sessions. */
  dshTheme: VolatileField<ThemePresetId>
  /** Volatile UI theme preset for AGY ACP sessions. */
  agyTheme: VolatileField<ThemePresetId>
  /** @deprecated Legacy volatile UI theme preset preference, still read and written. */
  activeTheme: VolatileField<ThemePresetId>
  /** @deprecated Legacy auto-link flag, still read and written. */
  agyAutoLink: VolatileField<boolean>
  /** @deprecated Legacy linked AGY theme, still read and written. */
  agyAutoTheme: VolatileField<ThemePresetId>
  /** @deprecated Legacy manual override flag, still read and written. */
  manualOverride: VolatileField<boolean>
  /** Volatile flag: disable continuous GPU blur/animation effects in Hero & UI. */
  staticVisualMode: VolatileField<boolean>
  /** Volatile flag: enable Gemini Twin-Star ASCII background in Antigravity Hero. */
  heroAsciiEnabled: VolatileField<boolean>
  /** Volatile Gemini ASCII composition layout. */
  heroAsciiLayout: VolatileField<HeroAsciiLayout>
  /** Volatile Gemini ASCII color mode. */
  heroAsciiColorMode: VolatileField<HeroAsciiColorMode>
  /** Volatile Gemini ASCII character grid cell size (12 | 10 | 8). */
  heroAsciiCellSize: VolatileField<HeroAsciiCellSize>
  /** Volatile custom Hero main headline rendered only in Antigravity mode. */
  heroTitle: VolatileField<string>
  /** Volatile custom Hero badge rendered only in Antigravity mode. */
  heroBadge: VolatileField<string>
}

export const ThemesConfig = z.object({
  dshTheme: z
    .union([...THEME_IDS])
    .default('dsh-native')
    .volatile()
    .description('Persisted frontend theme preset for DeepSeek Harness sessions.'),
  agyTheme: z
    .union([...THEME_IDS])
    .default(DEFAULT_AGY_AUTO_THEME)
    .volatile()
    .description('Persisted frontend theme preset for Antigravity ACP sessions.'),
  activeTheme: z
    .union([...THEME_IDS])
    .default('dsh-native')
    .volatile()
    .description('Legacy active frontend theme preset, mirrored with dshTheme.'),
  agyAutoLink: z
    .boolean()
    .default(true)
    .volatile()
    .description('Legacy auto-link setting, mirrored with the AGY theme choice.'),
  agyAutoTheme: z
    .union([...THEME_IDS])
    .default(DEFAULT_AGY_AUTO_THEME)
    .volatile()
    .description('Legacy AGY linked theme, mirrored with agyTheme.'),
  manualOverride: z
    .boolean()
    .default(false)
    .volatile()
    .description('Legacy manual theme override flag.'),
  staticVisualMode: z
    .boolean()
    .default(false)
    .volatile()
    .description('Disable animated/blur Hero effects for 0-GPU static mode.'),
  heroAsciiEnabled: z
    .boolean()
    .default(true)
    .volatile()
    .description('Render Gemini Twin-Star ASCII background in Antigravity Hero.'),
  heroAsciiLayout: z
    .union([...HERO_ASCII_LAYOUTS])
    .default('twins-diagonal')
    .volatile()
    .description('Gemini ASCII Hero composition layout.'),
  heroAsciiColorMode: z
    .union([...HERO_ASCII_COLOR_MODES])
    .default('mono-tint')
    .volatile()
    .description('Gemini ASCII Hero color palette mode.'),
  heroAsciiCellSize: z
    .union([...HERO_ASCII_CELL_SIZES])
    .default(10)
    .volatile()
    .description('Gemini ASCII Hero grid cell size in CSS pixels.'),
  heroTitle: z
    .string()
    .default('')
    .volatile()
    .description('Optional custom Hero title (max 80 chars) used when Antigravity mode is active.'),
  heroBadge: z
    .string()
    .default('')
    .volatile()
    .description('Optional custom Hero badge (max 32 chars) used when Antigravity mode is active.'),
}) as unknown as z<AgyThemesPluginConfig>

/** Every setting the theme engine owns; the main entry routes these keys but never validates or stores them. */
export const THEMES_CONFIG_KEYS = [
  'dshTheme', 'agyTheme', 'activeTheme', 'agyAutoLink', 'agyAutoTheme', 'manualOverride',
  'staticVisualMode', 'heroAsciiEnabled', 'heroAsciiLayout', 'heroAsciiColorMode',
  'heroAsciiCellSize', 'heroTitle', 'heroBadge',
] as const

export type ThemesConfigKey = (typeof THEMES_CONFIG_KEYS)[number]

const THEME_PRESET_KEYS = ['dshTheme', 'agyTheme', 'activeTheme', 'agyAutoTheme'] as const
const THEME_BOOLEAN_KEYS = ['agyAutoLink', 'manualOverride', 'staticVisualMode', 'heroAsciiEnabled'] as const
const THEME_STRING_FIELDS = [
  { key: 'heroTitle', maxLen: MAX_HERO_TITLE_LEN },
  { key: 'heroBadge', maxLen: MAX_HERO_BADGE_LEN },
] as const

export function isThemePreset(val: unknown): val is ThemePresetId {
  return typeof val === 'string' && (THEME_IDS as readonly string[]).includes(val)
}

export function isHeroAsciiLayout(value: unknown): value is HeroAsciiLayout {
  return typeof value === 'string' && (HERO_ASCII_LAYOUTS as readonly string[]).includes(value)
}

export function isHeroAsciiColorMode(value: unknown): value is HeroAsciiColorMode {
  return typeof value === 'string' && (HERO_ASCII_COLOR_MODES as readonly string[]).includes(value)
}

export function isHeroAsciiCellSize(value: unknown): value is HeroAsciiCellSize {
  return typeof value === 'number' && (HERO_ASCII_CELL_SIZES as readonly number[]).includes(value)
}

export function isThemesConfigKey(value: string): value is ThemesConfigKey {
  return (THEMES_CONFIG_KEYS as readonly string[]).includes(value)
}

/** Whether any key of `body` belongs to the theme engine. */
export function hasThemesConfigKey(body: Record<string, unknown>): boolean {
  return Object.keys(body).some((key) => isThemesConfigKey(key))
}

/** Whether `body` carries theme settings and nothing else — the payload the engine owns end to end. */
export function isThemesOnlyPayload(body: Record<string, unknown>): boolean {
  const keys = Object.keys(body)
  return keys.length > 0 && keys.every((key) => isThemesConfigKey(key))
}

/** Validated theme patch, or the public 400 reason the payload was refused. */
export interface ThemesConfigPatchResult {
  readonly patch?: Record<string, unknown>
  readonly error?: string
}

export function readThemesConfigPatch(body: Record<string, unknown>): ThemesConfigPatchResult {
  const nextPatch: Record<string, unknown> = {}
  for (const key of THEME_PRESET_KEYS) {
    const val = body[key]
    if (val === undefined) continue
    if (!isThemePreset(val)) return { error: `Invalid ${key}` }
    nextPatch[key] = val
  }
  for (const [key, check] of [
    ['heroAsciiLayout', isHeroAsciiLayout],
    ['heroAsciiColorMode', isHeroAsciiColorMode],
    ['heroAsciiCellSize', isHeroAsciiCellSize],
  ] as const) {
    const val = body[key]
    if (val === undefined) continue
    if (!check(val)) return { error: `Invalid ${key}` }
    nextPatch[key] = val
  }
  for (const key of THEME_BOOLEAN_KEYS) {
    const val = body[key]
    if (val === undefined) continue
    if (typeof val !== 'boolean') return { error: `Invalid ${key}` }
    nextPatch[key] = val
  }
  for (const { key, maxLen } of THEME_STRING_FIELDS) {
    const val = body[key]
    if (val === undefined) continue
    if (typeof val !== 'string' || val.trim().length > maxLen) return { error: `Invalid ${key}` }
    nextPatch[key] = val.trim()
  }
  // Legacy aliases mirror the modern preset so an older client reads the same choice.
  if (nextPatch.dshTheme !== undefined && nextPatch.activeTheme === undefined) nextPatch.activeTheme = nextPatch.dshTheme
  else if (nextPatch.activeTheme !== undefined && nextPatch.dshTheme === undefined) nextPatch.dshTheme = nextPatch.activeTheme
  if (nextPatch.agyTheme !== undefined && nextPatch.agyAutoTheme === undefined) nextPatch.agyAutoTheme = nextPatch.agyTheme
  else if (nextPatch.agyAutoTheme !== undefined && nextPatch.agyTheme === undefined) nextPatch.agyTheme = nextPatch.agyAutoTheme
  return { patch: nextPatch }
}

/** Layer values recorded for the theme entry and for a pre-split profile's main entry. */
export interface ThemesConfigLayers {
  /** Keys the theme entry's own row stores explicitly; absent means "not chosen here". */
  readonly explicit?: Record<string, unknown>
  /** Theme settings an older profile persisted on the main entry, read back without a rewrite. */
  readonly legacy?: Record<string, unknown>
}

/** Loader row id of the main plugin entry, whose row may carry pre-split theme settings. */
const MAIN_ENTRY_ID = 'agy-acp'

function readField<T>(config: AgyThemesPluginConfig, key: ThemesConfigKey, fallback: T): T {
  const field = (config as unknown as Record<string, { get?(): unknown } | undefined>)[key]
  const value = field?.get?.()
  return (value === undefined ? fallback : value) as T
}

/** A preset chosen in `keys` order: theme-entry explicit value, then legacy layer, then the schema default. */
function pickPreset(
  config: AgyThemesPluginConfig,
  keys: readonly ThemesConfigKey[],
  layers: Required<ThemesConfigLayers>,
  fallback: ThemePresetId,
): ThemePresetId {
  for (const key of keys) {
    if (!(key in layers.explicit)) continue
    const value = readField<unknown>(config, key, undefined)
    if (isThemePreset(value)) return value
  }
  for (const key of keys) {
    const value = layers.legacy[key]
    if (isThemePreset(value)) return value
  }
  for (const key of keys) {
    const value = readField<unknown>(config, key, undefined)
    if (isThemePreset(value)) return value
  }
  return fallback
}

/** A validated scalar: theme-entry explicit value, then legacy layer, then the schema default. */
function pickChecked<T>(
  value: T,
  accept: (candidate: unknown) => boolean,
  layers: Required<ThemesConfigLayers>,
  key: ThemesConfigKey,
  fallback: T,
): T {
  if (key in layers.explicit && accept(value)) return value
  if (accept(layers.legacy[key])) return layers.legacy[key] as T
  return accept(value) ? value : fallback
}

export function resolveThemesSnapshot(
  config: AgyThemesPluginConfig,
  layers: ThemesConfigLayers = {},
): AgyThemesConfigSnapshot {
  const resolved: Required<ThemesConfigLayers> = { explicit: layers.explicit ?? {}, legacy: layers.legacy ?? {} }
  const dshTheme = pickPreset(config, ['dshTheme', 'activeTheme'], resolved, 'dsh-native')
  const agyTheme = pickPreset(config, ['agyTheme', 'agyAutoTheme'], resolved, DEFAULT_AGY_AUTO_THEME)
  return {
    dshTheme,
    agyTheme,
    activeTheme: dshTheme,
    agyAutoTheme: agyTheme,
    agyAutoLink: pickChecked(readField(config, 'agyAutoLink', true), (v) => typeof v === 'boolean', resolved, 'agyAutoLink', true),
    manualOverride: pickChecked(readField(config, 'manualOverride', false), (v) => typeof v === 'boolean', resolved, 'manualOverride', false),
    staticVisualMode: pickChecked(readField(config, 'staticVisualMode', false), (v) => typeof v === 'boolean', resolved, 'staticVisualMode', false),
    heroAsciiEnabled: pickChecked(readField(config, 'heroAsciiEnabled', true), (v) => typeof v === 'boolean', resolved, 'heroAsciiEnabled', true),
    heroAsciiLayout: pickChecked(readField(config, 'heroAsciiLayout', 'twins-diagonal'), isHeroAsciiLayout, resolved, 'heroAsciiLayout', 'twins-diagonal'),
    heroAsciiColorMode: pickChecked(readField(config, 'heroAsciiColorMode', 'mono-tint'), isHeroAsciiColorMode, resolved, 'heroAsciiColorMode', 'mono-tint'),
    heroAsciiCellSize: pickChecked(readField(config, 'heroAsciiCellSize', 10), isHeroAsciiCellSize, resolved, 'heroAsciiCellSize', 10),
    heroTitle: pickChecked(readField(config, 'heroTitle', ''), (v) => typeof v === 'string', resolved, 'heroTitle', ''),
    heroBadge: pickChecked(readField(config, 'heroBadge', ''), (v) => typeof v === 'string', resolved, 'heroBadge', ''),
  }
}

/** Outcome of one theme write; a surface echoes this status instead of inventing a success. */
export interface ThemesWriteResult {
  readonly status: 200 | 400 | 409 | 500 | 503
  readonly error?: string
  readonly snapshot?: AgyThemesConfigSnapshot
}

/** One addressable profile row, as `configEditor.configuration()` reports it. */
export interface ThemesConfigRow {
  readonly entry?: { readonly id?: unknown; readonly options?: { readonly name?: unknown } } | undefined
  readonly override?: Record<string, unknown> | undefined
}

export interface ThemesConfigEditor {
  edit(
    entry: unknown,
    change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<void>
  configuration?(): readonly ThemesConfigRow[]
}

export interface ThemesConfigWriter {
  /** Current effective settings, with the legacy read-back already applied. */
  snapshot(): AgyThemesConfigSnapshot
  /** Validate, persist on the theme entry's own row, then apply; never reports a write it did not make. */
  write(payload: Record<string, unknown>): Promise<ThemesWriteResult>
}

export interface ThemesWriterDeps {
  readonly config: AgyThemesPluginConfig
  /** The running theme entry, so a write lands on its own profile row. */
  readonly getEntry: () => unknown
  readonly getEditor: () => ThemesConfigEditor | undefined
}

function isThemeRow(row: ThemesConfigRow, entry: unknown): boolean {
  if (entry !== undefined && row.entry === entry) return true
  if (row.entry?.id === THEMES_ENTRY_ID) return true
  return row.entry?.options?.name === THEMES_PLUGIN_ID
}

function isLegacyRow(row: ThemesConfigRow): boolean {
  if (row.entry?.id === MAIN_ENTRY_ID) return true
  return row.entry?.options?.name === PLUGIN_ID
}

export function createThemesWriter(deps: ThemesWriterDeps): ThemesConfigWriter {
  const readRows = (): readonly ThemesConfigRow[] => {
    const editor = deps.getEditor()
    if (typeof editor?.configuration !== 'function') return []
    try {
      return editor.configuration()
    } catch {
      return []
    }
  }
  const layers = (): Required<ThemesConfigLayers> => {
    const entry = deps.getEntry()
    const rows = readRows()
    const themeRow = rows.find((row) => isThemeRow(row, entry))
    const legacyRow = rows.find((row) => isLegacyRow(row) && !isThemeRow(row, entry))
    return { explicit: themeRow?.override ?? {}, legacy: legacyRow?.override ?? {} }
  }
  const writer: ThemesConfigWriter = {
    snapshot: () => resolveThemesSnapshot(deps.config, layers()),
    async write(payload) {
      const parsed = readThemesConfigPatch(payload)
      if (!parsed.patch) return { status: 400, error: parsed.error ?? 'Invalid theme config' }
      const patch = parsed.patch
      // A body with fields but no theme setting is refused: never echo a no-op as a save.
      if (Object.keys(patch).length === 0) {
        return Object.keys(payload).length === 0
          ? { status: 200, snapshot: writer.snapshot() }
          : { status: 400, error: 'No theme settings in request' }
      }
      const editor = deps.getEditor()
      const entry = deps.getEntry()
      if (!editor || entry === undefined) {
        return { status: 503, error: 'Theme config persistence is unavailable' }
      }
      try {
        await editor.edit(entry, (current) => ({ ...current, ...patch }))
      } catch (err) {
        return { status: 500, error: err instanceof Error ? err.message : '' }
      }
      // Durability first: the live volatile fields change only after the row is written.
      for (const key of Object.keys(patch)) {
        const field = (deps.config as unknown as Record<string, { set?(value: unknown): void } | undefined>)[key]
        field?.set?.(patch[key])
      }
      return { status: 200, snapshot: writer.snapshot() }
    },
  }
  return writer
}
