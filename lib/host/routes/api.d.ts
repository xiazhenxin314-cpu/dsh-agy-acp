import { type ApiRouteDeps } from './helpers.js';
export type { ApiRouteDeps } from './helpers.js';
export type WebRouteDeps = ApiRouteDeps & {
    readonly getConfigEntry?: () => unknown;
};
export declare function registerAgyWebRoutes(deps: WebRouteDeps): () => void;
