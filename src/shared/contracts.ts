import type { AcpProxyToolName, AcpSessionMode, HeroAsciiCellSize, HeroAsciiColorMode, HeroAsciiLayout, ThemePresetId } from './constants.js'
import type { RuntimeFamily } from './family.js'

/** Projection wire payload pushed to DSH Client per session. */
export interface AgyRuntimeProjectionView {
  readonly locked: boolean
  readonly family: RuntimeFamily | null
  readonly lockedProvider: string | null
  readonly lockedModel: string | null
  readonly reasoningEffort?: string | null
  readonly strictSingleModelLock: boolean
  readonly cordisEnabled: boolean
}

export interface AgyAuthQuotaBucket {
  readonly id: string
  readonly name: string
  readonly remainingFraction: number
  readonly resetTime: string | null
}

export interface AgyAuthQuotaGroup {
  readonly name: string
  readonly buckets: readonly AgyAuthQuotaBucket[]
}

export type AgyAuthLoginState = 'idle' | 'pending' | 'error'

export interface AgyAuthStatus {
  readonly signedIn: boolean
  readonly accountEmail: string | null
  readonly tierName: string | null
  readonly tierId: string | null
  readonly quotaGroups: readonly AgyAuthQuotaGroup[]
  readonly remark: string
  readonly loginState: AgyAuthLoginState
  readonly authUrl: string | null
  readonly loginError: string | null
}

export interface AgySubmodulesStatus {
  readonly memoryPluginEnabled: boolean
  readonly cordisPluginEnabled: boolean
  readonly presentPluginEnabled: boolean
  readonly imageGenPluginEnabled: boolean
  readonly telemetryPluginEnabled: boolean
  readonly swarmPluginEnabled: boolean
}

/** Host -> Client status payload served by GET /api/agy-acp/status. */
export interface AgyStatusResponse {
  readonly agyInstalled: boolean
  readonly agyPath: string | null
  readonly agyVersion: string | null
  readonly versionWarning: string | null
  readonly defaultDshSelection: ModelRouteRef | null
  readonly defaultAgySelection: ModelRouteRef | null
  readonly availableAgyModels: readonly AgyAdvertisedModel[]
  readonly strictSingleModelLock: boolean
  readonly soulMemoryEnabled: boolean
  readonly cordisDefaultEnabled: boolean
  readonly presentEnabled: boolean
  readonly forwardWorkspaceInstructions: boolean
  readonly acpPermissionMode?: AcpSessionMode
  readonly turboAutoApprove?: boolean
  readonly hideHeroPresetInAgy: boolean
  readonly filterSidebarByEngine: boolean
  readonly accountRemark: string
  readonly authStatus: AgyAuthStatus
  readonly submodules: AgySubmodulesStatus
  readonly agySessionIds: readonly string[]
}

export interface ModelRouteRef {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** Persisted per-family default model + thinking effort selection. */
export interface AgyPersistedModelSelection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/**
 * Host -> Client reply for one `POST /api/agy-acp/session-engine` change.
 * `applied` stays optional so a client built before it keeps working.
 */
export interface SessionEngineReply {
  readonly ok: boolean
  readonly status: number
  readonly model?: string
  readonly reasoningEffort?: string
  /** 'live' = the running engine carries the choice; 'deferred' = stored for the next turn. */
  readonly applied?: 'live' | 'deferred'
}

export interface AgyAdvertisedModel {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly contextWindow: number
  readonly efforts: readonly { readonly id: string; readonly name: string }[]
  readonly defaultEffort?: string
  readonly source?: 'agy' | 'dsh'
  readonly providerName?: string
  readonly supportsImages?: boolean
}

/** One DSH model allowlisted by the `./provider` subpath plugin for AGY ACP bridging. */
export interface AgyBridgedModelRef {
  readonly provider: string
  readonly model: string
}

/** One live DSH `ctx.llm` model discovered for the Settings Models allowlist tab. */
export interface AgyDshCatalogModel {
  readonly provider: string
  readonly providerName: string
  readonly model: string
  readonly name: string
  readonly description?: string
  readonly contextWindow: number
  readonly supportsImages: boolean
  readonly efforts: readonly { readonly id: string; readonly name: string }[]
  readonly defaultEffort?: string
}

/** Reply of `GET /api/agy-acp-provider/status`; reachable only while `./provider` is active. */
export interface AgyProviderStatusResponse {
  readonly enabled: true
  readonly availableDshModels: readonly AgyDshCatalogModel[]
  readonly enabledModels: readonly AgyBridgedModelRef[]
  readonly advertisedBridgedModels: readonly AgyAdvertisedModel[]
}

/** Body of `POST /api/agy-acp-provider/config`. */
export interface UpdateAgyProviderConfigRequest {
  readonly enabledModels: readonly AgyBridgedModelRef[]
}

export interface AgyThemeConfigSnapshot {
  readonly dshTheme: ThemePresetId
  readonly agyTheme: ThemePresetId
  /** @deprecated Legacy fields retained for backwards compatibility. */
  readonly activeTheme?: ThemePresetId
  readonly agyAutoLink?: boolean
  readonly agyAutoTheme?: ThemePresetId
  readonly manualOverride?: boolean
}

/**
 * UI/UX settings owned by the `./themes` subpath plugin ("Antigravity ACP 主题引擎"):
 * skins, zero-GPU static mode, the Gemini_ASCII starfield, and the Hero copy.
 */
export interface AgyThemesConfigSnapshot extends AgyThemeConfigSnapshot {
  readonly staticVisualMode: boolean
  readonly heroAsciiEnabled: boolean
  readonly heroAsciiLayout: HeroAsciiLayout
  readonly heroAsciiColorMode: HeroAsciiColorMode
  readonly heroAsciiCellSize: HeroAsciiCellSize
  readonly heroTitle: string
  readonly heroBadge: string
}

/** Reply of `GET /api/agy-acp-themes/status`; reachable only while the theme engine entry is active. */
export interface AgyThemesStatusResponse extends AgyThemesConfigSnapshot {
  readonly enabled: true
}

/** Body of `POST /api/agy-acp-themes/config`; every key is optional and validated server-side. */
export interface UpdateAgyThemesConfigRequest {
  readonly dshTheme?: ThemePresetId
  readonly agyTheme?: ThemePresetId
  readonly activeTheme?: ThemePresetId
  readonly agyAutoLink?: boolean
  readonly agyAutoTheme?: ThemePresetId
  readonly manualOverride?: boolean
  readonly staticVisualMode?: boolean
  readonly heroAsciiEnabled?: boolean
  readonly heroAsciiLayout?: HeroAsciiLayout
  readonly heroAsciiColorMode?: HeroAsciiColorMode
  readonly heroAsciiCellSize?: HeroAsciiCellSize
  readonly heroTitle?: string
  readonly heroBadge?: string
}

/** Config of the main entry; theme and Hero copy settings live in {@link AgyThemesConfigSnapshot}. */
export interface AgyConfigSnapshot {
  readonly soulMemoryEnabled: boolean
  readonly cordisDefaultEnabled: boolean
  readonly presentEnabled: boolean
  readonly forwardWorkspaceInstructions: boolean
  readonly acpPermissionMode?: AcpSessionMode
  readonly turboAutoApprove?: boolean
  readonly hideHeroPresetInAgy: boolean
  readonly filterSidebarByEngine: boolean
  readonly accountRemark: string
}

export type AgyConfigResponse = AgyConfigSnapshot

export interface UpdateAgyConfigRequest {
  readonly soulMemoryEnabled?: boolean
  readonly cordisDefaultEnabled?: boolean
  readonly presentEnabled?: boolean
  readonly forwardWorkspaceInstructions?: boolean
  readonly acpPermissionMode?: AcpSessionMode
  readonly turboAutoApprove?: boolean
  readonly hideHeroPresetInAgy?: boolean
  readonly filterSidebarByEngine?: boolean
  readonly accountRemark?: string
}

export type AgyConfigPatchRequest = UpdateAgyConfigRequest

export interface UpdateSessionOptionsRequest {
  readonly sessionId: string
  readonly cordisEnabled: boolean
}

export interface SessionOptionsResponse {
  readonly sessionId: string
  readonly cordisEnabled: boolean
}

export interface AuthCallbackRequest {
  readonly callbackUrl?: string
  readonly code?: string
}

/** Structured metadata persisted on proxy tool results for Trajectory & Chat ToolView cards. */
export interface AcpToolPresentationMeta {
  readonly proxyTool: AcpProxyToolName
  readonly acpToolCallId: string
  readonly kind: string
  readonly title: string
  readonly status: 'pending' | 'in_progress' | 'completed' | 'failed'
  readonly command?: string
  readonly cwd?: string
  readonly locations?: readonly { readonly path: string; readonly line?: number }[]
  readonly diff?: {
    readonly path: string
    readonly oldText?: string | null
    readonly newText: string
  }
  readonly outputText?: string
  readonly rawInput?: unknown
  readonly rawOutput?: unknown
}

// ---------------------------------------------------------------------------
// Module 1: Slash Commands & Session Mode Contracts
// ---------------------------------------------------------------------------

export interface AgyAvailableCommand {
  readonly name: string
  readonly description: string
  readonly inputHint?: string
}

export interface AgyCommandsSnapshot {
  readonly sessionId: string
  readonly acpSessionId: string | null
  readonly commands: readonly AgyAvailableCommand[]
  /** Skill entries with DSH-owned command names excluded. */
  readonly skills?: readonly AgyAvailableCommand[]
  /** Monotonic revision incremented whenever observed ACP commands change. */
  readonly commandsRevision?: number
  readonly mode: AcpSessionMode
  readonly availableModes: readonly AcpSessionMode[]
}

// ---------------------------------------------------------------------------
// Module 2: Telemetry & Context Occupancy Projection Contracts
// ---------------------------------------------------------------------------

export interface AgyTurnTelemetry {
  readonly turnId: string
  readonly turnIndex: number
  readonly modelId: string | null
  readonly steps: number
  readonly inputTokens: number
  readonly cachedReadTokens: number
  readonly cachedWriteTokens: number
  readonly outputTokens: number
  readonly thoughtTokens: number
  readonly totalTokens: number
  readonly llmMs: number
  readonly ttftMs: number | null
  readonly decodeMs: number
  readonly decodeOutputTokens: number
  readonly contextUsed: number | null
  readonly contextSize: number | null
  readonly completedAt: number | null
}

export interface AgyTelemetryProjectionState {
  readonly inputTokens: number
  readonly cachedReadTokens: number
  readonly cachedWriteTokens: number
  readonly outputTokens: number
  readonly thoughtTokens: number
  readonly totalTokens: number
  readonly turns: number
  readonly steps: number
  readonly llmMs: number
  readonly ttftMs: number
  readonly ttftSteps: number
  readonly decodeMs: number
  readonly decodeOutputTokens: number
  readonly contextUsed: number | null
  readonly contextSize: number | null
  readonly lastUpdatedAt: number | null
  readonly turnUsageByTurn: Readonly<Record<string, AgyTurnTelemetry>>
}

export type AgyTelemetryProjectionView = AgyTelemetryProjectionState

// ---------------------------------------------------------------------------
// Module 3: Subagent & Swarm Workbench Contracts
// ---------------------------------------------------------------------------

export interface AgyArtifactRef {
  readonly id: string
  readonly name: string
  readonly mimeType: string
  readonly path?: string
  readonly uri?: string
}

export interface AgySubagentItem {
  readonly id: string
  readonly kind: 'subagent' | 'swarm-worker'
  readonly agentName: string
  readonly title: string
  readonly status: 'pending' | 'in_progress' | 'completed' | 'failed'
  readonly conversationId?: string | null
  readonly startedAt?: number | null
  readonly completedAt?: number | null
  readonly stepCount?: number
  readonly lastActivity?: string | null
  readonly error?: string | null
  readonly artifacts?: readonly AgyArtifactRef[]
}

export interface AgySwarmMemberSnapshot {
  readonly name: string
  readonly conversationId: string | null
  readonly model: string | null
  readonly role: string | null
  readonly state: 'working' | 'waiting' | 'stopped' | 'killed' | 'unknown'
  readonly wakeMode?: string | null
  readonly waitSince?: number | null
  readonly lastReadSeq?: number | null
  readonly stepCount?: number
  readonly lastActivity?: string | null
  readonly error?: string | null
  readonly updatedAt?: number | null
}

export interface AgySwarmBoardMessage {
  readonly seq: number
  readonly agent: string
  readonly text: string
  readonly time: string | number
  readonly mentions?: readonly string[]
}

export interface AgySwarmPlanTask {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly owner?: string | null
  readonly dependsOn?: readonly string[]
}

export interface AgySwarmPlanSnapshot {
  readonly goal: string | null
  readonly tasks: readonly AgySwarmPlanTask[]
  readonly threads?: readonly {
    readonly id: string
    readonly title: string
    readonly participants?: readonly string[]
  }[]
  readonly updatedAt?: number | null
}

export interface AgyTranscriptEntry {
  readonly index: number
  readonly type: 'user' | 'planner' | 'tool_call' | 'tool_result' | 'thought' | 'error' | 'system'
  readonly timestamp?: string | number | null
  readonly text?: string | null
  readonly thinking?: string | null
  readonly toolName?: string | null
  readonly toolCallId?: string | null
  readonly status?: string | null
  readonly args?: unknown
  readonly result?: unknown
  readonly artifacts?: readonly AgyArtifactRef[]
}

export interface AgyWorkbenchSnapshot {
  readonly sessionId: string
  readonly acpSessionId: string | null
  readonly coordinatorConversationId: string | null
  readonly mode: 'idle' | 'subagents' | 'swarm' | 'mixed'
  readonly swarmTitle: string | null
  readonly plan: AgySwarmPlanSnapshot | null
  readonly members: readonly AgySwarmMemberSnapshot[]
  readonly board: readonly AgySwarmBoardMessage[]
  readonly subagents: readonly AgySubagentItem[]
  /** Roster members beyond the per-snapshot cap; absent when none were dropped. */
  readonly omittedMembers?: number
  /** True when the member transcript pass stopped at its byte/time budget. */
  readonly degraded?: boolean
  readonly updatedAt: number
}

/** Structural view of the ACP session store the brain reader resolves conversations from. */
export interface SessionLookupLike {
  get(dshSessionId: string): { readonly acpSessionId?: string } | undefined
}

/** Structural view of one ACP tool state the workbench records. */
export interface SwarmToolStateLike {
  readonly acpToolCallId: string
  readonly kind: string
  readonly title: string
  readonly name?: string
  readonly status: 'pending' | 'in_progress' | 'completed' | 'failed'
  readonly rawInput?: unknown
  readonly rawOutput?: unknown
}

/** Structural view of the presentation meta a recorded tool call carries. */
export interface SwarmToolMetaLike {
  readonly toolName?: string
  readonly outputText?: string
  readonly images?: readonly { readonly savedPath?: string; readonly uri?: string; readonly name?: string; readonly mimeType: string }[]
  readonly resources?: readonly { readonly uri: string; readonly name?: string; readonly title?: string; readonly mimeType?: string }[]
}

