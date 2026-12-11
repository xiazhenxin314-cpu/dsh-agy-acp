/** Thin typed wrapper over `@agentclientprotocol/sdk` v1 `ClientConnection`. */
import { type ContentBlock, type InitializeResponse, type LoadSessionResponse, type NewSessionResponse, type PromptResponse, type SetSessionConfigOptionResponse } from '@agentclientprotocol/sdk';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { type AcpSessionMode } from '../../shared/constants.js';
import type { AgyAvailableCommand } from '../../shared/contracts.js';
import { type AcpCatalogState, type AgyTierInfo, type SessionCallbacks, type SessionOpenOptions } from './agent-link-helpers.js';
export { clearObservedAgyTier, closeAllActiveAcpLinks, extractCatalogFromConfigOptions, getAcpCommandsRevision, getAcpSessionAvailableModes, getAcpSessionMode, getActiveAcpLink, getLatestAcpCommands, getObservedAgyTier, hasObservedAcpCommands, normalizeAcpSessionMode, subscribeObservedAgyTier, type AcpCatalogState, type AgyTierInfo, type ObservedModelEffort, type SessionCallbacks, type SessionOpenOptions, } from './agent-link-helpers.js';
export declare class AcpAgentLink {
    private readonly child;
    private readonly onCatalogUpdate?;
    private readonly onClosed?;
    private readonly sessionHandlers;
    private readonly sessionCommands;
    private readonly sessionCommandRevisions;
    private readonly sessionModes;
    private readonly sessionAvailableModes;
    private readonly observedContextWindows;
    private readonly observedModelEfforts;
    private cachedAvailableCommands;
    private readonly connection;
    private initResponse;
    private tierState;
    /**
     * Identity of the spawned process behind this link. An ACP session id only
     * addresses sessions of the process that created it, so a saved id may be
     * reused only while this value is unchanged.
     */
    readonly identity: string;
    private catalogState;
    private static readonly STDERR_TAIL_MAX;
    /** Set by the child's own `exit` event; `exitCode`/`killed` cannot report death by signal. */
    private exited;
    private stderrTail;
    private exitInfo;
    private readonly closeGraceMs;
    /**
     * AGY data root (the directory containing `conversations/`) for this link's
     * sessions. Unset means the process default; a bridged child isolates HOME,
     * so its pool injects `join(isolatedHome, '.gemini', 'antigravity-cli')`.
     */
    readonly conversationDataRoot: string | undefined;
    constructor(child: ChildProcessWithoutNullStreams, onCatalogUpdate?: ((catalog: AcpCatalogState) => void) | undefined, onClosed?: ((error?: unknown) => void) | undefined, options?: {
        readonly identity?: string;
        readonly closeGraceMs?: number;
        readonly conversationDataRoot?: string;
    });
    get closed(): boolean;
    getDiagnosticSummary(): string;
    get catalog(): AcpCatalogState;
    get tier(): AgyTierInfo | undefined;
    get capabilities(): InitializeResponse['agentCapabilities'] | undefined;
    /** The agent advertises `session/load` for a session id it created earlier. */
    get supportsLoadSession(): boolean;
    /** The agent advertises `session/close`, so a superseded session can be released. */
    get supportsCloseSession(): boolean;
    hasSessionCommands(acpSessionId: string): boolean;
    getSessionCommandsRevision(acpSessionId: string): number;
    hasCachedAvailableCommands(): boolean;
    getSessionCommands(acpSessionId: string): readonly AgyAvailableCommand[];
    getCachedAvailableCommands(): readonly AgyAvailableCommand[];
    getSessionMode(acpSessionId: string): AcpSessionMode;
    getSessionAvailableModes(acpSessionId: string): readonly AcpSessionMode[];
    hasObservedModelEfforts(modelId: string): boolean;
    updateModelContextWindow(modelId: string, size: number): void;
    registerSession(acpSessionId: string, callbacks: SessionCallbacks): () => void;
    initialize(signal?: AbortSignal): Promise<InitializeResponse>;
    authenticate(methodId: string, signal?: AbortSignal): Promise<void>;
    private handleMetaSessionUpdate;
    private captureModesFromState;
    private updateCatalog;
    private captureTierFromResponse;
    newSession(cwd: string, signalOrOptions?: AbortSignal | SessionOpenOptions, maybeSignal?: AbortSignal): Promise<NewSessionResponse>;
    loadSession(acpSessionId: string, cwd: string, signalOrOptions?: AbortSignal | SessionOpenOptions, maybeSignal?: AbortSignal): Promise<LoadSessionResponse | void>;
    /**
     * Release one session on this link when the agent advertises `session/close`.
     * Sessions whose id the agent no longer holds (or an agent without the
     * capability) are left alone, so a failure here never breaks a turn.
     * @param acpSessionId - session created or loaded on this link.
     * @param signal - cancellation for the close request.
     * @returns whether the agent was asked to close it.
     */
    closeSession(acpSessionId: string, signal?: AbortSignal): Promise<boolean>;
    setSessionMode(acpSessionId: string, mode: AcpSessionMode, signal?: AbortSignal): Promise<void>;
    logout(signal?: AbortSignal): Promise<void>;
    setConfigOption(acpSessionId: string, configId: string, value: string, signal?: AbortSignal): Promise<SetSessionConfigOptionResponse>;
    prompt(acpSessionId: string, prompt: ContentBlock[], signal?: AbortSignal): Promise<PromptResponse>;
    cancel(acpSessionId: string): Promise<void>;
    close(): Promise<void>;
}
