import type { Context } from '@deepseek-ai/cordis';
import type { ThemesConfigWriter } from '../themes-config.js';
export interface ThemesRouteDeps {
    readonly ctx: Context;
    /** The theme engine's own writer: validation, persistence, and application live there. */
    readonly writer: ThemesConfigWriter;
}
export declare function registerThemesWebRoutes(deps: ThemesRouteDeps): () => void;
