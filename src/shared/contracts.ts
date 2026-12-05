import type { AcpProxyToolName, ThemePresetId } from './constants.js'
import type { RuntimeFamily } from './family.js'

/** Projection wire payload pushed to DSH Client per session. */
export interface AgyRuntimeProjectionView {
  readonly locked: boolean
  readonly family: RuntimeFamily | null
  readonly lockedProvider: string | null
  readonly lockedModel: string | null
  readonly strictSingleModelLock: boolean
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
  readonly activeTheme: ThemePresetId
  readonly agyAutoLink: boolean
  readonly agyAutoTheme: ThemePresetId
  readonly manualOverride: boolean
}

export interface UpdateAgyConfigRequest {
  readonly activeTheme?: ThemePresetId
  readonly agyAutoLink?: boolean
  readonly agyAutoTheme?: ThemePresetId
  readonly manualOverride?: boolean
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
