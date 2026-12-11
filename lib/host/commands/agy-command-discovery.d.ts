import type { Context } from '@deepseek-ai/cordis';
import type { AcpSessionMode } from '../../shared/constants.js';
import type { AgyCommandsSnapshot } from '../../shared/contracts.js';
import type { AgyProcessPool } from '../acp/process-pool.js';
import type { AcpSessionStore } from '../acp/session-store.js';
import type { AgyAcpPluginConfig } from '../config.js';
export interface SkillRootsFingerprint {
    readonly globalFp: string;
    readonly workspaceFp: string;
    readonly hasWorkspaceSkills: boolean;
}
export interface AgyCommandDiscoveryDeps {
    readonly ctx: Context;
    readonly config: AgyAcpPluginConfig;
    readonly pool: AgyProcessPool;
    readonly sessionStore: AcpSessionStore;
    readonly observedAgySessions: ReadonlySet<string>;
    readonly getDesiredModeForSession?: (sessionId: string) => AcpSessionMode;
    readonly cooldownMs?: number;
    readonly homeDir?: string;
    readonly now?: () => number;
    readonly computeFingerprint?: (cwd: string | undefined) => Promise<SkillRootsFingerprint>;
}
export declare function computeDefaultSkillRootsFingerprint(home: string, cwd: string | undefined): Promise<SkillRootsFingerprint>;
export interface AgyCommandDiscovery {
    captureBaseline(cwd?: string): Promise<void>;
    getCommandsSnapshot(sessionId: string, signal?: AbortSignal): Promise<AgyCommandsSnapshot>;
}
export declare function createAgyCommandDiscovery(deps: AgyCommandDiscoveryDeps): AgyCommandDiscovery;
