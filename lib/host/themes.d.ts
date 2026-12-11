/**
 * `@xiaoxia/dsh-agy-acp/themes` subpath plugin — "Antigravity ACP 主题引擎".
 *
 * Owns every UI/UX setting: skins, zero-GPU static mode, the Gemini_ASCII
 * starfield, and the Hero copy. Ownership is structural — an independent
 * `Config`, an independent Loader row, `GET /api/agy-acp-themes/status`, and
 * `POST /api/agy-acp-themes/config` — so the main entry holds no theme field,
 * no theme validation, and no theme write path.
 *
 * @module host/themes
 */
import type { Context } from '@deepseek-ai/cordis';
import { ThemesConfig, type AgyThemesPluginConfig } from './themes-config.js';
export { ThemesConfig as Config };
export declare const name = "agy-acp-themes";
export declare function apply(ctx: Context, config: AgyThemesPluginConfig): void;
