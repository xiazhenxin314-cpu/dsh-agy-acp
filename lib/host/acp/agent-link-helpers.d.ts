/** Pure ACP config/command/tier parsers and active link registry helpers. */
import { type AvailableCommand, type McpServer, type RequestPermissionRequest, type RequestPermissionResponse, type SessionConfigOption, type SessionConfigSelectGroup, type SessionConfigSelectOption, type SessionUpdate } from '@agentclientprotocol/sdk';
import { type AcpSessionMode } from '../../shared/constants.js';
import type { AgyAdvertisedModel, AgyAvailableCommand } from '../../shared/contracts.js';
import type { AcpAgentLink } from './agent-link.js';
export interface SessionCallbacks {
    onUpdate(update: SessionUpdate): void;
    onPermission(req: RequestPermissionRequest, signal: AbortSignal): Promise<RequestPermissionResponse>;
}
export interface AcpCatalogState {
    models: readonly AgyAdvertisedModel[];
    modelOptionId: string | null;
    thoughtOptionId: string | null;
    modeOptionId: string | null;
}
export interface ObservedModelEffort {
    readonly efforts: readonly {
        readonly id: string;
        readonly name: string;
    }[];
    readonly defaultEffort?: string;
}
export interface AgyTierInfo {
    readonly id: string | null;
    readonly name: string | null;
}
export interface SessionOpenOptions {
    readonly mcpServers?: McpServer[];
    readonly systemPromptAppend?: string;
    readonly signal?: AbortSignal;
}
export declare const activeLinks: Set<AcpAgentLink>;
export declare let lastObservedCommands: readonly AgyAvailableCommand[];
export declare function getObservedAgyTier(): AgyTierInfo | null;
export declare function clearObservedAgyTier(): void;
export declare function subscribeObservedAgyTier(observer: (tier: AgyTierInfo | null) => void): () => void;
export declare function getActiveAcpLink(): AcpAgentLink | undefined;
export declare function getLatestAcpCommands(acpSessionId?: string): readonly AgyAvailableCommand[];
export declare function getAcpSessionMode(acpSessionId?: string): AcpSessionMode;
export declare function getAcpSessionAvailableModes(acpSessionId?: string): readonly AcpSessionMode[];
export declare function closeAllActiveAcpLinks(): Promise<void>;
export declare function recordObservedTier(tier: AgyTierInfo): void;
export declare function extractTierFromMeta(meta: unknown): AgyTierInfo | undefined;
export declare function normalizeOpenOptions(signalOrOptions?: AbortSignal | SessionOpenOptions, maybeSignal?: AbortSignal): SessionOpenOptions;
export declare function flattenSelectOptions(options: Array<SessionConfigSelectOption> | Array<SessionConfigSelectGroup>): SessionConfigSelectOption[];
export declare function normalizeAcpSessionMode(raw: unknown): AcpSessionMode;
export declare function normalizeAvailableCommands(raw: readonly AvailableCommand[] | undefined | null): AgyAvailableCommand[];
export declare function extractCatalogFromConfigOptions(configOptions: readonly SessionConfigOption[] | null | undefined, knownWindows?: ReadonlyMap<string, number>, knownEfforts?: Map<string, ObservedModelEffort>): AcpCatalogState;
/**
 * Thin typed wrapper over `@agentclientprotocol/sdk` v1 `ClientConnection`.
 * Routes `session/update` synchronously in arrival order (capturing connection/session-level
 * commands & modes even before `session/new` resolves) and dispatches
 * `session/request_permission` to the active session handler.
 */
export declare function areAgyCommandsEqual(left: readonly AgyAvailableCommand[] | undefined, right: readonly AgyAvailableCommand[] | undefined): boolean;
export declare function getAcpCommandsRevision(): number;
export declare function bumpAcpCommandsRevision(): number;
export declare function hasObservedAcpCommands(): boolean;
export declare function setLastObservedCommands(cmds: readonly AgyAvailableCommand[]): number;
