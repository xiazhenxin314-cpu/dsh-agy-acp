import type { Context } from '@deepseek-ai/cordis';
import { type BridgeConfigV1, type UpdateBridgeConfigRequest } from '../../shared/bridge-contracts.js';
export declare const MAX_BRIDGE_PATH_LENGTH = 512;
export declare function resolveActiveDshHome(ctx: Context): string;
export declare function isMarkdownPath(filePath: string): boolean;
export declare function isPathWithinRoot(root: string, target: string): boolean;
/**
 * Resolves a context `.md` path anchored to `defaultContextDir` (`$DSH_HOME/dsh-agy-acp/`)
 * and enforces strict lexical containment within `dshHome`. Returns `null` on escape.
 */
export declare function resolveContextFilePath(dshHome: string, defaultContextDir: string, rawPath: string): string | null;
/**
 * Resolves a directory query path anchored to `defaultContextDir` and confined within `dshHome`.
 */
export declare function resolveScopedDirectoryPath(dshHome: string, defaultContextDir: string, requestedDir: string | null): string | null;
export declare class BridgeConfigStore {
    private readonly ctx;
    private readonly dshHome;
    private readonly defaultContextDir;
    private config;
    private domain;
    private table;
    private openPromise;
    private writeChain;
    private hasLocalMutation;
    private closed;
    constructor(ctx: Context);
    getDshHome(): string;
    getDefaultContextDir(): string;
    getConfig(): BridgeConfigV1;
    load(targetCtx?: Context): Promise<BridgeConfigV1>;
    update(patch: UpdateBridgeConfigRequest): Promise<BridgeConfigV1>;
    close(): Promise<void>;
}
