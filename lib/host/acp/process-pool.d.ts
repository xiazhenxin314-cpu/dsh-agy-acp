import type { Context } from '@deepseek-ai/cordis';
import type { AgyAdvertisedModel, AgyAvailableCommand } from '../../shared/contracts.js';
import { AcpAgentLink, type AcpCatalogState } from './agent-link.js';
export interface AgyBinaryInfo {
    readonly installed: boolean;
    readonly path: string | null;
    readonly version: string | null;
    readonly versionWarning: string | null;
}
export declare function isVersionBelow(version: string | null, minVersion: string): boolean;
/**
 * Manages the `agy acp --process-per-session --stdio` link lifecycle,
 * binary/version probing, and model catalog caching.
 */
export declare class AgyProcessPool {
    private readonly ctx;
    private readonly getAgyBin;
    private readonly onCatalogUpdated;
    private mainLink;
    private connectPromise;
    private discoveryPromise;
    private readonly refreshByCwd;
    private readonly activeRefreshes;
    private discoveredLinkIdentity;
    private binaryCache;
    private binaryProbePromise;
    private readonly disposeController;
    private disposed;
    constructor(ctx: Context, getAgyBin: () => string, onCatalogUpdated: (models: readonly AgyAdvertisedModel[]) => void);
    probeBinary(force?: boolean): Promise<AgyBinaryInfo>;
    getCachedModels(): readonly AgyAdvertisedModel[];
    getCachedCatalogState(): AcpCatalogState | undefined;
    currentLink(): AcpAgentLink | undefined;
    ensureLink(signal?: AbortSignal): Promise<AcpAgentLink>;
    /**
     * Ensure the catalog and each advertised model's real `thought_level` options
     * are populated using an ephemeral discovery session, then release it.
     */
    discoverModels(cwd: string, signal?: AbortSignal): Promise<readonly AgyAdvertisedModel[]>;
    /**
     * Re-probe live available commands/skills using an ephemeral session on the
     * current link (each `session/new` spawns a fresh worker that re-scans disk).
     */
    refreshCommands(cwd: string, signal?: AbortSignal): Promise<readonly AgyAvailableCommand[]>;
    dispose(): Promise<void>;
}
