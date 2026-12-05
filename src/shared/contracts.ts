import type { AcpProxyToolName, ThemePresetId } from './constants.js'
import type { RuntimeFamily } from './family.js'

/** Projection wire payload pushed to DSH Client per session. */
export interface AgyRuntimeProjectionView {
  readonly locked: boolean
  readonly family: RuntimeFamily | null
  readonly lockedProvider: string | null
  readonly lockedModel: string | null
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
  readonly themesEnabled: boolean
  readonly themeConfig: AgyThemeConfigSnapshot
  readonly strictSingleModelLock: boolean
  readonly soulMemoryEnabled: boolean
  readonly cordisDefaultEnabled: boolean
  readonly presentEnabled: boolean
  readonly hideHeroPresetInAgy: boolean
  readonly filterSidebarByEngine: boolean
  readonly staticVisualMode: boolean
  readonly heroTitle: string
  readonly heroBadge: string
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

export interface AgyAdvertisedModel {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly contextWindow: number
  readonly efforts: readonly { readonly id: string; readonly name: string }[]
  readonly defaultEffort?: string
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

export interface AgyConfigSnapshot extends AgyThemeConfigSnapshot {
  readonly soulMemoryEnabled: boolean
  readonly cordisDefaultEnabled: boolean
  readonly presentEnabled: boolean
  readonly hideHeroPresetInAgy: boolean
  readonly filterSidebarByEngine: boolean
  readonly staticVisualMode: boolean
  readonly heroTitle: string
  readonly heroBadge: string
  readonly accountRemark: string
}

export interface UpdateAgyConfigRequest {
  readonly dshTheme?: ThemePresetId
  readonly agyTheme?: ThemePresetId
  readonly activeTheme?: ThemePresetId
  readonly agyAutoLink?: boolean
  readonly agyAutoTheme?: ThemePresetId
  readonly manualOverride?: boolean
  readonly soulMemoryEnabled?: boolean
  readonly cordisDefaultEnabled?: boolean
  readonly presentEnabled?: boolean
  readonly hideHeroPresetInAgy?: boolean
  readonly filterSidebarByEngine?: boolean
  readonly staticVisualMode?: boolean
  readonly heroTitle?: string
  readonly heroBadge?: string
  readonly accountRemark?: string
}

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
