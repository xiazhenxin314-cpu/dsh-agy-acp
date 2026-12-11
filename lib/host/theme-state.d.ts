/**
 * Process-wide registry shared by the `./themes` subpath plugin and the surfaces
 * that must reach it: whether the theme engine entry is running, and the one
 * writer allowed to persist its settings.
 *
 * @module host/theme-state
 */
import type { ThemesConfigWriter, ThemesWriteResult } from './themes-config.js';
export declare function registerThemesActivation(writer?: ThemesConfigWriter): () => void;
export declare function isThemesPluginEnabled(): boolean;
/**
 * Write theme settings through the theme entry's own row. A disabled engine
 * refuses the write (409) rather than reporting a change nobody persisted.
 */
export declare function writeThemesConfig(payload: Record<string, unknown>): Promise<ThemesWriteResult>;
