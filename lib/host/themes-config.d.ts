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
import z from '@deepseek-ai/schemastery';
import { type HeroAsciiCellSize, type HeroAsciiColorMode, type HeroAsciiLayout, type ThemePresetId } from '../shared/constants.js';
import type { AgyThemesConfigSnapshot } from '../shared/contracts.js';
import type { VolatileField } from './config.js';
export interface AgyThemesPluginConfig {
    /** Volatile UI theme preset for DSH sessions. */
    dshTheme: VolatileField<ThemePresetId>;
    /** Volatile UI theme preset for AGY ACP sessions. */
    agyTheme: VolatileField<ThemePresetId>;
    /** @deprecated Legacy volatile UI theme preset preference, still read and written. */
    activeTheme: VolatileField<ThemePresetId>;
    /** @deprecated Legacy auto-link flag, still read and written. */
    agyAutoLink: VolatileField<boolean>;
    /** @deprecated Legacy linked AGY theme, still read and written. */
    agyAutoTheme: VolatileField<ThemePresetId>;
    /** @deprecated Legacy manual override flag, still read and written. */
    manualOverride: VolatileField<boolean>;
    /** Volatile flag: disable continuous GPU blur/animation effects in Hero & UI. */
    staticVisualMode: VolatileField<boolean>;
    /** Volatile flag: enable Gemini Twin-Star ASCII background in Antigravity Hero. */
    heroAsciiEnabled: VolatileField<boolean>;
    /** Volatile Gemini ASCII composition layout. */
    heroAsciiLayout: VolatileField<HeroAsciiLayout>;
    /** Volatile Gemini ASCII color mode. */
    heroAsciiColorMode: VolatileField<HeroAsciiColorMode>;
    /** Volatile Gemini ASCII character grid cell size (12 | 10 | 8). */
    heroAsciiCellSize: VolatileField<HeroAsciiCellSize>;
    /** Volatile custom Hero main headline rendered only in Antigravity mode. */
    heroTitle: VolatileField<string>;
    /** Volatile custom Hero badge rendered only in Antigravity mode. */
    heroBadge: VolatileField<string>;
}
export declare const ThemesConfig: z<AgyThemesPluginConfig>;
/** Every setting the theme engine owns; the main entry routes these keys but never validates or stores them. */
export declare const THEMES_CONFIG_KEYS: readonly ["dshTheme", "agyTheme", "activeTheme", "agyAutoLink", "agyAutoTheme", "manualOverride", "staticVisualMode", "heroAsciiEnabled", "heroAsciiLayout", "heroAsciiColorMode", "heroAsciiCellSize", "heroTitle", "heroBadge"];
export type ThemesConfigKey = (typeof THEMES_CONFIG_KEYS)[number];
export declare function isThemePreset(val: unknown): val is ThemePresetId;
export declare function isHeroAsciiLayout(value: unknown): value is HeroAsciiLayout;
export declare function isHeroAsciiColorMode(value: unknown): value is HeroAsciiColorMode;
export declare function isHeroAsciiCellSize(value: unknown): value is HeroAsciiCellSize;
export declare function isThemesConfigKey(value: string): value is ThemesConfigKey;
/** Whether any key of `body` belongs to the theme engine. */
export declare function hasThemesConfigKey(body: Record<string, unknown>): boolean;
/** Whether `body` carries theme settings and nothing else — the payload the engine owns end to end. */
export declare function isThemesOnlyPayload(body: Record<string, unknown>): boolean;
/** Validated theme patch, or the public 400 reason the payload was refused. */
export interface ThemesConfigPatchResult {
    readonly patch?: Record<string, unknown>;
    readonly error?: string;
}
export declare function readThemesConfigPatch(body: Record<string, unknown>): ThemesConfigPatchResult;
/** Layer values recorded for the theme entry and for a pre-split profile's main entry. */
export interface ThemesConfigLayers {
    /** Keys the theme entry's own row stores explicitly; absent means "not chosen here". */
    readonly explicit?: Record<string, unknown>;
    /** Theme settings an older profile persisted on the main entry, read back without a rewrite. */
    readonly legacy?: Record<string, unknown>;
}
export declare function resolveThemesSnapshot(config: AgyThemesPluginConfig, layers?: ThemesConfigLayers): AgyThemesConfigSnapshot;
/** Outcome of one theme write; a surface echoes this status instead of inventing a success. */
export interface ThemesWriteResult {
    readonly status: 200 | 400 | 409 | 500 | 503;
    readonly error?: string;
    readonly snapshot?: AgyThemesConfigSnapshot;
}
/** One addressable profile row, as `configEditor.configuration()` reports it. */
export interface ThemesConfigRow {
    readonly entry?: {
        readonly id?: unknown;
        readonly options?: {
            readonly name?: unknown;
        };
    } | undefined;
    readonly override?: Record<string, unknown> | undefined;
}
export interface ThemesConfigEditor {
    edit(entry: unknown, change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>): Promise<void>;
    configuration?(): readonly ThemesConfigRow[];
}
export interface ThemesConfigWriter {
    /** Current effective settings, with the legacy read-back already applied. */
    snapshot(): AgyThemesConfigSnapshot;
    /** Validate, persist on the theme entry's own row, then apply; never reports a write it did not make. */
    write(payload: Record<string, unknown>): Promise<ThemesWriteResult>;
}
export interface ThemesWriterDeps {
    readonly config: AgyThemesPluginConfig;
    /** The running theme entry, so a write lands on its own profile row. */
    readonly getEntry: () => unknown;
    readonly getEditor: () => ThemesConfigEditor | undefined;
}
export declare function createThemesWriter(deps: ThemesWriterDeps): ThemesConfigWriter;
