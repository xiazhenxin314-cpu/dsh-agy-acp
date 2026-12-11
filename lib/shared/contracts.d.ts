import type { AcpProxyToolName, AcpSessionMode, HeroAsciiCellSize, HeroAsciiColorMode, HeroAsciiLayout, ThemePresetId } from './constants.js';
import type { RuntimeFamily } from './family.js';
/**
 * Runtime wiring contracts: session engine projection, auth/quota status, model
 * catalog, engine/config patching, themes, and slash commands.
 *
 * Bridge, telemetry, and workbench payloads are imported from their own leaf files.
 *
 * @module shared/contracts
 */
/** Projection wire payload pushed to DSH Client per session. */
export interface AgyRuntimeProjectionView {
    readonly locked: boolean;
    readonly family: RuntimeFamily | null;
    readonly lockedProvider: string | null;
    readonly lockedModel: string | null;
    readonly reasoningEffort?: string | null;
    readonly strictSingleModelLock: boolean;
    readonly cordisEnabled: boolean;
}
export interface AgyAuthQuotaBucket {
    readonly id: string;
    readonly name: string;
    readonly remainingFraction: number;
    readonly resetTime: string | null;
}
export interface AgyAuthQuotaGroup {
    readonly name: string;
    readonly buckets: readonly AgyAuthQuotaBucket[];
}
export type AgyAuthLoginState = 'idle' | 'pending' | 'error';
export interface AgyAuthStatus {
    readonly signedIn: boolean;
    readonly accountEmail: string | null;
    readonly tierName: string | null;
    readonly tierId: string | null;
    readonly quotaGroups: readonly AgyAuthQuotaGroup[];
    readonly remark: string;
    readonly loginState: AgyAuthLoginState;
    readonly authUrl: string | null;
    readonly loginError: string | null;
}
export interface AgySubmodulesStatus {
    readonly bridgePluginEnabled: boolean;
    readonly telemetryPluginEnabled: boolean;
    readonly swarmPluginEnabled: boolean;
    readonly subagentsPluginEnabled?: boolean;
}
/** Host -> Client status payload served by GET /api/agy-acp/status. */
export interface AgyStatusResponse {
    readonly agyInstalled: boolean;
    readonly agyPath: string | null;
    readonly agyVersion: string | null;
    readonly versionWarning: string | null;
    readonly defaultDshSelection: ModelRouteRef | null;
    readonly defaultAgySelection: ModelRouteRef | null;
    readonly availableAgyModels: readonly AgyAdvertisedModel[];
    readonly strictSingleModelLock: boolean;
    /** Mirrors `./bridge` Cordis default toggle so Hero renders synchronously. */
    readonly cordisDefaultEnabled: boolean;
    readonly forwardWorkspaceInstructions: boolean;
    readonly acpPermissionMode?: AcpSessionMode;
    readonly turboAutoApprove?: boolean;
    readonly hideHeroPresetInAgy: boolean;
    readonly filterSidebarByEngine: boolean;
    readonly accountRemark: string;
    readonly authStatus: AgyAuthStatus;
    readonly submodules: AgySubmodulesStatus;
    readonly agySessionIds: readonly string[];
}
export interface ModelRouteRef {
    readonly provider: string;
    readonly model: string;
    readonly reasoningEffort?: string;
}
/** Persisted per-family default model + thinking effort selection. */
export interface AgyPersistedModelSelection {
    readonly provider: string;
    readonly model: string;
    readonly reasoningEffort?: string;
}
/**
 * Host -> Client reply for one `POST /api/agy-acp/session-engine` change.
 * `applied` stays optional so a client built before it keeps working.
 */
export interface SessionEngineReply {
    readonly ok: boolean;
    readonly status: number;
    readonly model?: string;
    readonly reasoningEffort?: string;
    /** 'live' = the running engine carries the choice; 'deferred' = stored for the next turn. */
    readonly applied?: 'live' | 'deferred';
}
export interface AgyAdvertisedModel {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
    readonly contextWindow: number;
    readonly efforts: readonly {
        readonly id: string;
        readonly name: string;
    }[];
    readonly defaultEffort?: string;
    readonly source?: 'agy' | 'dsh';
    readonly providerName?: string;
    readonly supportsImages?: boolean;
}
/** One DSH model allowlisted by the `./provider` subpath plugin for AGY ACP bridging. */
export interface AgyBridgedModelRef {
    readonly provider: string;
    readonly model: string;
}
/** One live DSH `ctx.llm` model discovered for the Settings Models allowlist tab. */
export interface AgyDshCatalogModel {
    readonly provider: string;
    readonly providerName: string;
    readonly model: string;
    readonly name: string;
    readonly description?: string;
    readonly contextWindow: number;
    readonly supportsImages: boolean;
    readonly efforts: readonly {
        readonly id: string;
        readonly name: string;
    }[];
    readonly defaultEffort?: string;
}
/** Reply of `GET /api/agy-acp-provider/status`; reachable only while `./provider` is active. */
export interface AgyProviderStatusResponse {
    readonly enabled: true;
    readonly availableDshModels: readonly AgyDshCatalogModel[];
    readonly enabledModels: readonly AgyBridgedModelRef[];
    readonly advertisedBridgedModels: readonly AgyAdvertisedModel[];
}
/** Persisted default DSH model used when AGY spawns a DSH subagent without explicit provider/model. */
export interface AgySubagentDefaultModelRef {
    readonly provider: string;
    readonly model: string;
    readonly reasoningEffort?: string;
}
/** Reply of `GET /api/agy-acp-subagents/status`; reachable only while `./subagents` is active. */
export interface AgySubagentsStatusResponse {
    readonly enabled: true;
    readonly defaultModel: AgySubagentDefaultModelRef | null;
    readonly selectableModels: readonly AgyDshCatalogModel[];
    readonly allowlistSource: 'provider-allowlist' | 'dsh-subagent-policy' | 'all-dsh-llm';
}
/** Body of `POST /api/agy-acp-subagents/config`. */
export interface UpdateAgySubagentsConfigRequest {
    readonly defaultModel: AgySubagentDefaultModelRef | null;
}
export interface AgyThemeConfigSnapshot {
    readonly dshTheme: ThemePresetId;
    readonly agyTheme: ThemePresetId;
    /** @deprecated Legacy fields retained for backwards compatibility. */
    readonly activeTheme?: ThemePresetId;
    readonly agyAutoLink?: boolean;
    readonly agyAutoTheme?: ThemePresetId;
    readonly manualOverride?: boolean;
}
/**
 * UI/UX settings owned by the `./themes` subpath plugin ("Antigravity ACP 主题引擎"):
 * skins, zero-GPU static mode, the Gemini_ASCII starfield, and the Hero copy.
 */
export interface AgyThemesConfigSnapshot extends AgyThemeConfigSnapshot {
    readonly staticVisualMode: boolean;
    readonly heroAsciiEnabled: boolean;
    readonly heroAsciiLayout: HeroAsciiLayout;
    readonly heroAsciiColorMode: HeroAsciiColorMode;
    readonly heroAsciiCellSize: HeroAsciiCellSize;
    readonly heroTitle: string;
    readonly heroBadge: string;
}
/** Reply of `GET /api/agy-acp-themes/status`; reachable only while the theme engine entry is active. */
export interface AgyThemesStatusResponse extends AgyThemesConfigSnapshot {
    readonly enabled: true;
}
/** Body of `POST /api/agy-acp-themes/config`; every key is optional and validated server-side. */
export interface UpdateAgyThemesConfigRequest {
    readonly dshTheme?: ThemePresetId;
    readonly agyTheme?: ThemePresetId;
    readonly activeTheme?: ThemePresetId;
    readonly agyAutoLink?: boolean;
    readonly agyAutoTheme?: ThemePresetId;
    readonly manualOverride?: boolean;
    readonly staticVisualMode?: boolean;
    readonly heroAsciiEnabled?: boolean;
    readonly heroAsciiLayout?: HeroAsciiLayout;
    readonly heroAsciiColorMode?: HeroAsciiColorMode;
    readonly heroAsciiCellSize?: HeroAsciiCellSize;
    readonly heroTitle?: string;
    readonly heroBadge?: string;
}
/** Config of the main entry; bridge settings live in `@xiaoxia/dsh-agy-acp/bridge`. */
export interface AgyConfigSnapshot {
    readonly forwardWorkspaceInstructions: boolean;
    readonly acpPermissionMode?: AcpSessionMode;
    readonly turboAutoApprove?: boolean;
    readonly hideHeroPresetInAgy: boolean;
    readonly filterSidebarByEngine: boolean;
    readonly accountRemark: string;
}
export interface UpdateAgyConfigRequest {
    readonly forwardWorkspaceInstructions?: boolean;
    readonly acpPermissionMode?: AcpSessionMode;
    readonly turboAutoApprove?: boolean;
    readonly hideHeroPresetInAgy?: boolean;
    readonly filterSidebarByEngine?: boolean;
    readonly accountRemark?: string;
}
export interface UpdateSessionOptionsRequest {
    readonly sessionId: string;
    readonly cordisEnabled: boolean;
}
export interface SessionOptionsResponse {
    readonly sessionId: string;
    readonly cordisEnabled: boolean;
}
export interface AuthCallbackRequest {
    readonly callbackUrl?: string;
    readonly code?: string;
}
/** Structured metadata persisted on proxy tool results for Trajectory & Chat ToolView cards. */
export interface AcpToolPresentationMeta {
    readonly proxyTool: AcpProxyToolName;
    readonly acpToolCallId: string;
    readonly kind: string;
    readonly title: string;
    readonly status: 'pending' | 'in_progress' | 'completed' | 'failed';
    readonly command?: string;
    readonly cwd?: string;
    readonly locations?: readonly {
        readonly path: string;
        readonly line?: number;
    }[];
    readonly diff?: {
        readonly path: string;
        readonly oldText?: string | null;
        readonly newText: string;
    };
    readonly outputText?: string;
    readonly rawInput?: unknown;
    readonly rawOutput?: unknown;
}
export interface AgyAvailableCommand {
    readonly name: string;
    readonly description: string;
    readonly inputHint?: string;
}
export interface AgyCommandsSnapshot {
    readonly sessionId: string;
    readonly acpSessionId: string | null;
    readonly commands: readonly AgyAvailableCommand[];
    /** Skill entries with DSH-owned command names excluded. */
    readonly skills?: readonly AgyAvailableCommand[];
    /** Monotonic revision incremented whenever observed ACP commands change. */
    readonly commandsRevision?: number;
    readonly mode: AcpSessionMode;
    readonly availableModes: readonly AcpSessionMode[];
}
