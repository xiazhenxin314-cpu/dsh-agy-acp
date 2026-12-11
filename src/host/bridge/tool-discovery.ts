/**
 * Three-tier DSH tool discovery for `@xiaoxia/dsh-agy-acp/bridge`:
 * 1. Built-in Cordis developer suite (`cordis_inspect`, `plugin_manager`, `plugin_market`).
 * 2. Non-PTC DSH Presets (fail-closed: excludes any preset mounting `@deepseek-ai/dsh-tool-registry-ptc`
 *    or when composition inventory cannot be verified).
 * 3. Third-party DSH plugin tool pool (matched against self-contained adapters for
 *    provenance & health, with unmatched text tools exposed automatically).
 *
 * @module host/bridge/tool-discovery
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type {
  BridgeConfigV1,
  BridgePresetView,
  BridgeToolItemView,
} from '../../shared/bridge-contracts.js'
import { CORDIS_MCP_TOOL_NAMES, EXCLUDED_MCP_TOOL_NAMES } from '../../shared/constants.js'
import type { McpBridgeToolDescriptor } from '../mcp/mcp-bridge.js'
import { getOptionalService } from '../service-lookup.js'
import type { AdapterSupervisor, ThirdPartyBridgeAdapter } from './adapter-contract.js'

const PTC_REGISTRY_MODULE = '@deepseek-ai/dsh-tool-registry-ptc'
const CORDIS_TOOL_SET = new Set<string>(CORDIS_MCP_TOOL_NAMES)
const EXCLUDED_TOOL_SET = new Set<string>(EXCLUDED_MCP_TOOL_NAMES)

export interface ToolsServiceLike {
  getAll?(scope?: unknown): readonly ToolDefinition[]
  get?(name: string, scope?: unknown): ToolDefinition | undefined
  execute?(input: {
    readonly calls: readonly unknown[]
    readonly signal: AbortSignal
    readonly agent?: Agent
  }): Promise<{
    readonly results: readonly {
      readonly result: { readonly isError: boolean; readonly content: readonly unknown[] }
    }[]
  }>
}

interface PresetInfoLike {
  readonly id: string
  readonly name?: string
  readonly description?: string
}

interface PresetCompositionLike {
  readonly id: string
  readonly rows?: readonly { readonly moduleName?: string; readonly enabled?: boolean }[]
}

interface AgentPresetsServiceLike {
  list?(): Promise<readonly PresetInfoLike[]>
  compositionInventory?(): Promise<readonly PresetCompositionLike[]>
  acquireScope?(id?: string): Promise<{ readonly key: unknown; [Symbol.asyncDispose]?: () => Promise<void>; dispose?: () => Promise<void> | void }>
}

export function isBridgeableToolName(name: string): boolean {
  return Boolean(name && name.trim() && !EXCLUDED_TOOL_SET.has(name))
}

function toInputSchema(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { type: 'object', properties: {} }
  }
  let cloned: Record<string, unknown>
  try {
    cloned = structuredClone(raw) as Record<string, unknown>
  } catch {
    try {
      const parsed = JSON.parse(JSON.stringify(raw)) as unknown
      cloned = (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        ? parsed as Record<string, unknown>
        : { type: 'object', properties: {} }
    } catch {
      return { type: 'object', properties: {} }
    }
  }
  if (cloned.type === undefined) cloned.type = 'object'
  if (cloned.properties === undefined && cloned.type === 'object') cloned.properties = {}
  return cloned
}

export function toMcpDescriptor(tool: ToolDefinition): McpBridgeToolDescriptor {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: toInputSchema(tool.parameters),
  }
}

export function resolveToolsService(ctx: Context, agent?: Agent): ToolsServiceLike | undefined {
  const agentCtx = (agent as unknown as { ctx?: unknown })?.ctx
  return getOptionalService<ToolsServiceLike>(agentCtx, 'tools')
    ?? getOptionalService<ToolsServiceLike>(ctx, 'tools')
}

/**
 * Collects live tools visible in `scope`, supplementing `getAll(scope)` with
 * individual `get(name, scope)` probes for Cordis & adapter-declared tool names
 * so PTC-wrapped scopes still surface non-PTC tools cleanly.
 */
export function collectScopedTools(
  service: ToolsServiceLike | undefined,
  scope: unknown,
  adapters: readonly ThirdPartyBridgeAdapter[],
): Map<string, ToolDefinition> {
  const into = new Map<string, ToolDefinition>()
  if (!service) return into

  try {
    const all = service.getAll?.(scope)
    if (Array.isArray(all)) {
      for (const tool of all) {
        if (tool && isBridgeableToolName(tool.name) && !into.has(tool.name)) {
          into.set(tool.name, tool)
        }
      }
    }
  } catch {
    // Scoped listing can throw on unloaded roots; probe explicitly below.
  }

  const probeNames = new Set<string>(CORDIS_MCP_TOOL_NAMES)
  for (const adapter of adapters) {
    for (const name of adapter.probeToolNames ?? []) probeNames.add(name)
  }

  for (const name of probeNames) {
    if (into.has(name) || !isBridgeableToolName(name)) continue
    try {
      const found = service.get?.(name, scope)
      if (found && isBridgeableToolName(found.name)) {
        into.set(found.name, found)
      }
    } catch {
      // Ignore individual lookup errors.
    }
  }

  return into
}

export interface DiscoveredToolsSnapshot {
  readonly cordisTools: readonly BridgeToolItemView[]
  readonly presets: readonly BridgePresetView[]
  readonly thirdPartyTools: readonly BridgeToolItemView[]
  readonly activeAdapterIds: ReadonlySet<string>
}

export async function discoverToolsForSettings(
  ctx: Context,
  config: BridgeConfigV1,
  adapters: readonly ThirdPartyBridgeAdapter[],
  supervisor: AdapterSupervisor,
): Promise<DiscoveredToolsSnapshot> {
  const toolsService = resolveToolsService(ctx)
  const globalTools = collectScopedTools(toolsService, undefined, adapters)

  const cordisTools: BridgeToolItemView[] = CORDIS_MCP_TOOL_NAMES.map((name) => {
    const def = globalTools.get(name)
    return {
      name,
      description: def?.description ?? '',
      enabled: config.tools.cordisDefaultEnabled,
      available: Boolean(def),
      sourceLabel: 'DSH Cordis 套件',
    }
  })

  const presets: BridgePresetView[] = []
  const presetToolNames = new Set<string>()
  const presetsService = getOptionalService<AgentPresetsServiceLike>(ctx, 'agentPresets')

  if (presetsService?.list) {
    // Fail-closed: if compositionInventory is unavailable or throws, do not expose
    // unverified presets that might mount `@deepseek-ai/dsh-tool-registry-ptc`.
    let inventory: readonly PresetCompositionLike[] | null = null
    if (typeof presetsService.compositionInventory === 'function') {
      try {
        const result = await presetsService.compositionInventory()
        if (Array.isArray(result)) inventory = result
      } catch (err) {
        ctx.logger?.warn(`dsh-agy-acp/bridge: compositionInventory failed; skipping preset discovery (fail-closed): ${String(err)}`)
      }
    }

    if (inventory !== null) {
      const list = await presetsService.list().catch(() => [] as readonly PresetInfoLike[])
      const ptcPresetIds = new Set(
        inventory
          .filter((comp) => comp.rows?.some((r) => r.moduleName === PTC_REGISTRY_MODULE && r.enabled !== false))
          .map((comp) => comp.id),
      )

      for (const preset of list) {
        if (ptcPresetIds.has(preset.id)) continue
        const presetTools: BridgeToolItemView[] = []
        if (presetsService.acquireScope) {
          try {
            const lease = await presetsService.acquireScope(preset.id)
            try {
              const scoped = collectScopedTools(toolsService, lease.key, adapters)
              for (const [name, def] of scoped) {
                if (CORDIS_TOOL_SET.has(name)) continue
                presetToolNames.add(name)
                presetTools.push({
                  name,
                  description: def.description ?? '',
                  enabled: config.tools.presetTools[name] ?? (name === 'present'),
                  available: true,
                  sourceLabel: `Preset: ${preset.name ?? preset.id}`,
                })
              }
            } finally {
              await lease[Symbol.asyncDispose]?.()
              await lease.dispose?.()
            }
          } catch {
            // Skip preset if scope acquisition fails.
          }
        }
        presets.push({
          id: preset.id,
          name: preset.name ?? preset.id,
          ...(preset.description ? { description: preset.description } : {}),
          tools: presetTools.sort((a, b) => a.name.localeCompare(b.name)),
        })
      }
    }
  }

  const adapterByTool = new Map<string, ThirdPartyBridgeAdapter>()
  const activeAdapterIds = new Set<string>()
  for (const adapter of adapters) {
    const matched = supervisor.matchTools(adapter, globalTools)
    if (matched.length > 0) {
      activeAdapterIds.add(adapter.id)
      for (const toolName of matched) adapterByTool.set(toolName, adapter)
    } else if (supervisor.getHealth(adapter.id).status === 'error') {
      // Surface faulted adapter health on its known probe tools so UI reflects the error.
      for (const toolName of adapter.probeToolNames ?? []) {
        if (globalTools.has(toolName) && !adapterByTool.has(toolName)) {
          adapterByTool.set(toolName, adapter)
        }
      }
    }
  }

  const thirdPartyTools: BridgeToolItemView[] = []
  for (const [name, def] of globalTools) {
    if (CORDIS_TOOL_SET.has(name)) continue
    const adapter = adapterByTool.get(name)
    if (presetToolNames.has(name) && (!adapter || adapter.id === 'dsh-present')) continue
    const health = adapter ? supervisor.getHealth(adapter.id) : undefined
    thirdPartyTools.push({
      name,
      description: def.description ?? '',
      enabled: config.tools.thirdPartyTools[name] ?? Boolean(adapter && health?.status !== 'error'),
      available: true,
      sourceLabel: adapter ? adapter.sourceLabel : '第三方插件',
      ...(adapter ? { adapterId: adapter.id, adapterStatus: health?.status ?? 'ok', ...(health?.error ? { adapterError: health.error } : {}) } : {}),
    })
  }

  thirdPartyTools.sort((a, b) => a.sourceLabel.localeCompare(b.sourceLabel) || a.name.localeCompare(b.name))
  return { cordisTools, presets, thirdPartyTools, activeAdapterIds }
}

/**
 * Resolve the exact set of DSH tools allowed for one live Agent session.
 */
export function resolveAllowedToolsForAgent(input: {
  readonly ctx: Context
  readonly agent: Agent
  readonly sessionId: string
  readonly config: BridgeConfigV1
  readonly cordisEnabled: boolean
  readonly adapters: readonly ThirdPartyBridgeAdapter[]
  readonly supervisor: AdapterSupervisor
}): Map<string, ToolDefinition> {
  const service = resolveToolsService(input.ctx, input.agent)
  const live = collectScopedTools(service, input.agent, input.adapters)

  const adapterByTool = new Map<string, ThirdPartyBridgeAdapter>()
  for (const adapter of input.adapters) {
    for (const name of input.supervisor.matchTools(adapter, live)) {
      adapterByTool.set(name, adapter)
    }
  }

  const hasSelectedPreset = input.config.tools.selectedPresetId !== null
  const allowed = new Map<string, ToolDefinition>()
  for (const [name, def] of live) {
    if (CORDIS_TOOL_SET.has(name)) {
      if (input.cordisEnabled) allowed.set(name, def)
      continue
    }

    const presetSetting = input.config.tools.presetTools[name]
    if (presetSetting !== undefined) {
      if (presetSetting === false) continue
      // Only allow preset-scoped tools when a preset is selected, or when
      // the tool is owned by an active built-in adapter (e.g. `present`).
      if (hasSelectedPreset || adapterByTool.has(name)) {
        allowed.set(name, def)
      }
      continue
    }

    const thirdPartySetting = input.config.tools.thirdPartyTools[name]
    if (thirdPartySetting !== undefined) {
      if (thirdPartySetting) allowed.set(name, def)
      continue
    }

    // Default-on for live built-in adapters (`soul-memory`, `image-gen`, `present`)
    // when user has not explicitly turned the tool off in BridgeConfigV1.
    if (adapterByTool.has(name)) {
      allowed.set(name, def)
    }
  }

  return allowed
}
