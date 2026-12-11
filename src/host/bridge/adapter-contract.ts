/**
 * Self-contained third-party adapter contract and one-boundary fault isolation.
 *
 * Each adapter owns its tool matcher, runtime-context exemptions, compaction
 * exemptions, native unwrap names, and residual prompt guidance in one file.
 * Fault isolation happens strictly at the adapter invocation boundary so a
 * broken third-party plugin degrades cleanly without crashing McpBridge or ACP.
 *
 * @module host/bridge/adapter-contract
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AssembledSection } from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { BridgeAdapterStatus } from '../../shared/bridge-contracts.js'

export interface AdapterContextFragment {
  readonly sectionId: string
  readonly title: string
  readonly defaultOrder: number
  readonly content: string
  readonly sourceLabel: string
}

export interface AdapterGuidanceResult {
  readonly sectionId: string
  readonly title: string
  readonly defaultOrder: number
  readonly content: string
}

export interface ThirdPartyBridgeAdapter {
  readonly id: string
  readonly sourceLabel: string
  /** Runtime context name prefixes allowed through trajectory-prompt when active. */
  readonly runtimeContextPrefixes?: readonly string[]
  /** Compaction-guard markers exempted from stripping when active (single source of truth). */
  readonly compactionExemptMarkers?: readonly string[]
  /** Native tool names that should unwrap from `mcp_dsh_<name>` in Journal. */
  readonly unwrapToolNames?: readonly string[]
  /** Known tool names to probe individually when `getAll` is filtered (e.g. scoped/PTC). */
  readonly probeToolNames?: readonly string[]
  /** Runtime presence probe against live scoped tools. Empty result = dormant. */
  matchTools(liveTools: ReadonlyMap<string, ToolDefinition>): readonly string[]
  /** Optional symmetric prompt guidance, only called when adapter is active. */
  buildGuidance?(input: { readonly bridgedTools: ReadonlySet<string> }): AdapterGuidanceResult | null
  /** Optional plugin-owned context sections (e.g. deployment:soul / deployment:memory). */
  prepareContextSections?(input: {
    readonly ctx: Context
    readonly agent: Agent
    readonly rawSections: readonly AssembledSection[]
  }): Promise<readonly AdapterContextFragment[]> | readonly AdapterContextFragment[]
  /** Optional lifecycle hook when `./bridge` starts (returns disposer). */
  attach?(ctx: Context): () => void
  /** Optional per-session cleanup hook. */
  clearSession?(sessionOrAgentId: string): void
}

export interface AdapterHealth {
  readonly status: BridgeAdapterStatus
  readonly error?: string
}

export class AdapterSupervisor {
  private readonly health = new Map<string, AdapterHealth>()

  constructor(private readonly logWarn: (msg: string) => void) {}

  getHealth(adapterId: string): AdapterHealth {
    return this.health.get(adapterId) ?? { status: 'inactive' }
  }

  private recordOk(adapterId: string, active: boolean): void {
    this.health.set(adapterId, { status: active ? 'ok' : 'inactive' })
  }

  private recordError(adapterId: string, phase: string, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err)
    this.health.set(adapterId, { status: 'error', error: `${phase}: ${message}` })
    this.logWarn(`dsh-agy-acp/bridge: adapter "${adapterId}" failed during ${phase}: ${message}`)
  }

  matchTools(adapter: ThirdPartyBridgeAdapter, liveTools: ReadonlyMap<string, ToolDefinition>): readonly string[] {
    try {
      const matched = adapter.matchTools(liveTools)
      this.recordOk(adapter.id, matched.length > 0)
      return matched
    } catch (err) {
      this.recordError(adapter.id, 'matchTools', err)
      return []
    }
  }

  buildGuidance(
    adapter: ThirdPartyBridgeAdapter,
    bridgedTools: ReadonlySet<string>,
  ): AdapterGuidanceResult | null {
    if (!adapter.buildGuidance) return null
    try {
      return adapter.buildGuidance({ bridgedTools })
    } catch (err) {
      this.recordError(adapter.id, 'buildGuidance', err)
      return null
    }
  }

  async prepareContextSections(
    adapter: ThirdPartyBridgeAdapter,
    ctx: Context,
    agent: Agent,
    rawSections: readonly AssembledSection[],
  ): Promise<readonly AdapterContextFragment[]> {
    if (!adapter.prepareContextSections) return []
    try {
      return await adapter.prepareContextSections({ ctx, agent, rawSections })
    } catch (err) {
      this.recordError(adapter.id, 'prepareContextSections', err)
      return []
    }
  }
}
