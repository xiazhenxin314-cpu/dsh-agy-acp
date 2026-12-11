import type { Context } from '@deepseek-ai/cordis';
import type { ProviderConfigWriter } from '../provider-config.js';
export interface ProviderRouteDeps {
    readonly ctx: Context;
    readonly writer: ProviderConfigWriter;
}
export declare function registerProviderWebRoutes(deps: ProviderRouteDeps): () => void;
