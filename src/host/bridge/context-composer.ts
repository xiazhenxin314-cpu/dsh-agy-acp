/**
 * Unified per-`$DSH_HOME` context composer for `@xiaoxia/dsh-agy-acp/bridge`.
 *
 * Merges user-selected `.md` files (confined strictly inside `$DSH_HOME` and
 * anchored to `$DSH_HOME/dsh-agy-acp/`), plugin context sections (e.g.
 * `dsh:soul`, `dsh:memory`), bridged MCP tool declarations (`dsh:mcp-tools`),
 * and adapter guidance (`dsh:image-gen`, `dsh:present-guidance`) into ONE
 * `order`-sorted list appended strictly after AGY ACP's native system prompt
 * (`_meta.antigravity.systemPrompt.append`).
 *
 * @module host/bridge/context-composer
 */
import { lstat, readFile, realpath } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AssembledSection } from '@deepseek-ai/dsh-system-prompt'
import type {
  BridgeConfigV1,
  BridgeContextItemView,
} from '../../shared/bridge-contracts.js'
import { EXCLUDED_MCP_TOOL_NAMES } from '../../shared/constants.js'
import type { BridgeContextAssemblyResult } from '../bridge-host.js'
import type { McpBridgeToolDescriptor } from '../mcp/mcp-bridge.js'
import type { AdapterContextFragment, AdapterSupervisor, ThirdPartyBridgeAdapter } from './adapter-contract.js'
import { isMarkdownPath, isPathWithinRoot, resolveContextFilePath } from './config-store.js'

const EXCLUDED_SET = new Set<string>(EXCLUDED_MCP_TOOL_NAMES)
const MAX_LOCAL_MARKDOWN_BYTES = 256 * 1024

interface PluginSlotMeta {
  readonly sectionId: string
  readonly adapterId: string
  readonly title: string
  readonly sourceLabel: string
  readonly order: number
}

const KNOWN_PLUGIN_SLOTS: readonly PluginSlotMeta[] = [
  { sectionId: 'dsh:soul', adapterId: 'dsh-soul-memory', title: 'SOUL 上下文 (SOUL.md)', sourceLabel: 'dsh-soul-memory', order: 0 },
  { sectionId: 'dsh:memory', adapterId: 'dsh-soul-memory', title: 'MEMORY 上下文 (MEMORY.md)', sourceLabel: 'dsh-soul-memory', order: 10 },
  { sectionId: 'dsh:mcp-tools', adapterId: 'dsh-bridge', title: 'DSH 桥接工具清单', sourceLabel: 'dsh-agy-acp/bridge', order: 20 },
  { sectionId: 'dsh:present-guidance', adapterId: 'dsh-present', title: '交付物展示引导 (present)', sourceLabel: 'DSH Present', order: 25 },
  { sectionId: 'dsh:image-gen', adapterId: 'dsh-image-gen', title: '生图对称引导 (dsh-image-gen)', sourceLabel: 'dsh-image-gen', order: 30 },
]

const PLUGIN_SLOT_BY_SECTION_ID = new Map<string, PluginSlotMeta>(
  KNOWN_PLUGIN_SLOTS.map((slot) => [slot.sectionId, slot]),
)

interface ResolvedSectionCandidate {
  readonly id: string
  readonly order: number
  readonly content: string
}

function buildMcpToolsSection(tools: readonly McpBridgeToolDescriptor[]): AdapterContextFragment | null {
  const safe = tools.filter((t) => !EXCLUDED_SET.has(t.name))
  if (safe.length === 0) return null
  const lines = safe.map((t) => `- \`mcp_dsh_${t.name}\`: ${t.description || 'DSH bridged tool'}`)
  return {
    sectionId: 'dsh:mcp-tools',
    title: 'DSH 桥接工具清单',
    defaultOrder: 20,
    sourceLabel: 'dsh-agy-acp/bridge',
    content: ['<dsh_mcp_tools>', 'Available DSH bridged MCP tools:', ...lines, '</dsh_mcp_tools>'].join('\n'),
  }
}

async function resolveRealRoot(dshHome: string): Promise<string> {
  try {
    return await realpath(dshHome)
  } catch {
    return resolve(dshHome)
  }
}

async function readLocalMarkdown(
  dshHome: string,
  defaultContextDir: string,
  filePath: string,
): Promise<{
  readonly text: string | null
  readonly byteSize: number
  readonly status: 'ok' | 'missing' | 'error'
  readonly error?: string
}> {
  if (!isMarkdownPath(filePath)) {
    return { text: null, byteSize: 0, status: 'error', error: '仅支持单个 .md 文件' }
  }
  const abs = resolveContextFilePath(dshHome, defaultContextDir, filePath)
  if (!abs) {
    return { text: null, byteSize: 0, status: 'error', error: '路径超出当前 $DSH_HOME 隔离范围' }
  }
  try {
    const linkStat = await lstat(abs)
    const realTarget = await realpath(abs)
    const realRoot = await resolveRealRoot(dshHome)
    if (!isPathWithinRoot(realRoot, realTarget)) {
      return { text: null, byteSize: 0, status: 'error', error: '符号链接目标超出当前 $DSH_HOME 隔离范围' }
    }
    if (!isMarkdownPath(realTarget)) {
      return { text: null, byteSize: 0, status: 'error', error: '符号链接目标不是 .md 文件' }
    }
    const targetStat = linkStat.isSymbolicLink() ? await lstat(realTarget) : linkStat
    if (!targetStat.isFile()) {
      return { text: null, byteSize: 0, status: 'error', error: '路径不是文件' }
    }
    if (targetStat.size > MAX_LOCAL_MARKDOWN_BYTES) {
      return { text: null, byteSize: targetStat.size, status: 'error', error: '文件超过 256 KB 上限' }
    }
    const text = await readFile(realTarget, 'utf8')
    return { text, byteSize: Buffer.byteLength(text, 'utf8'), status: 'ok' }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT') {
      return { text: null, byteSize: 0, status: 'missing', error: '文件不存在' }
    }
    return { text: null, byteSize: 0, status: 'error', error: err instanceof Error ? err.message : String(err) }
  }
}

export async function composeBridgeContext(input: {
  readonly ctx: Context
  readonly agent: Agent
  readonly rawSections: readonly AssembledSection[]
  readonly forwardedTools: readonly McpBridgeToolDescriptor[]
  readonly config: BridgeConfigV1
  readonly dshHome: string
  readonly defaultContextDir: string
  readonly adapters: readonly ThirdPartyBridgeAdapter[]
  readonly supervisor: AdapterSupervisor
  readonly signal?: AbortSignal
}): Promise<BridgeContextAssemblyResult> {
  const bridgedToolNames = new Set(input.forwardedTools.map((t) => t.name))
  const pluginFragments = new Map<string, AdapterContextFragment>()
  const exemptRuntimePrefixes = new Set<string>()
  const exemptCompactionMarkers = new Set<string>()

  const mcpToolsFragment = buildMcpToolsSection(input.forwardedTools)
  if (mcpToolsFragment) pluginFragments.set(mcpToolsFragment.sectionId, mcpToolsFragment)

  const fragmentBatches = await Promise.allSettled(
    input.adapters.map((adapter) =>
      input.supervisor.prepareContextSections(adapter, input.ctx, input.agent, input.rawSections, input.signal),
    ),
  )

  for (let i = 0; i < input.adapters.length; i += 1) {
    const adapter = input.adapters[i]!
    const settled = fragmentBatches[i]
    if (settled?.status === 'fulfilled') {
      for (const frag of settled.value) {
        pluginFragments.set(frag.sectionId, frag)
      }
    }

    const guidance = input.supervisor.buildGuidance(adapter, bridgedToolNames)
    if (guidance) {
      pluginFragments.set(guidance.sectionId, {
        ...guidance,
        sourceLabel: adapter.sourceLabel,
      })
    }

    const adapterHasBridgedTool = (adapter.probeToolNames ?? []).some((n) => bridgedToolNames.has(n))
    if (adapterHasBridgedTool) {
      for (const prefix of adapter.runtimeContextPrefixes ?? []) exemptRuntimePrefixes.add(prefix)
      for (const marker of adapter.compactionExemptMarkers ?? []) exemptCompactionMarkers.add(marker)
    }
  }

  const configuredBySectionId = new Map(
    input.config.context.items
      .filter((item): item is Extract<typeof item, { kind: 'plugin' }> => item.kind === 'plugin')
      .map((item) => [item.sectionId, item]),
  )

  const candidates: ResolvedSectionCandidate[] = []

  // 1. User-configured `.md` files (per `$DSH_HOME`)
  for (const item of input.config.context.items) {
    if (item.kind !== 'file' || !item.enabled) continue
    const loaded = await readLocalMarkdown(input.dshHome, input.defaultContextDir, item.filePath)
    if (loaded.status === 'ok' && loaded.text && loaded.text.trim()) {
      candidates.push({
        id: `dsh:file:${item.id}`,
        order: item.order,
        content: `<dsh_context_file path="${basename(item.filePath)}">\n${loaded.text.trim()}\n</dsh_context_file>`,
      })
    }
  }

  // 2. Plugin context fragments (respecting user `enabled` and `order` overrides)
  for (const [sectionId, frag] of pluginFragments) {
    const override = configuredBySectionId.get(sectionId)
    if (override && !override.enabled) continue
    candidates.push({
      id: sectionId,
      order: override ? override.order : frag.defaultOrder,
      content: frag.content,
    })
  }

  candidates.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))

  const sections: AssembledSection[] = candidates.map((c) => ({
    name: c.id,
    order: c.order,
    text: c.content,
    interpolate: false,
  }))

  return {
    sections,
    exemptRuntimePrefixes: [...exemptRuntimePrefixes],
    exemptCompactionMarkers: [...exemptCompactionMarkers],
  }
}

export async function buildBridgeContextViews(input: {
  readonly config: BridgeConfigV1
  readonly dshHome: string
  readonly defaultContextDir: string
  readonly activeAdapterIds: ReadonlySet<string>
}): Promise<{ readonly items: readonly BridgeContextItemView[]; readonly totalBytes: number }> {
  const views: BridgeContextItemView[] = []
  const seenPluginSections = new Set<string>()

  for (const item of input.config.context.items) {
    if (item.kind === 'file') {
      const loaded = await readLocalMarkdown(input.dshHome, input.defaultContextDir, item.filePath)
      views.push({
        id: item.id,
        kind: 'file',
        enabled: item.enabled,
        order: item.order,
        title: item.label || basename(item.filePath),
        sourceLabel: '本地 .md 文件',
        filePath: item.filePath,
        byteSize: loaded.byteSize,
        status: loaded.status,
        ...(loaded.error ? { error: loaded.error } : {}),
      })
    } else {
      seenPluginSections.add(item.sectionId)
      const known = PLUGIN_SLOT_BY_SECTION_ID.get(item.sectionId)
      const isBuiltinOrActive = item.adapterId === 'dsh-bridge' || input.activeAdapterIds.has(item.adapterId)
      views.push({
        id: item.id,
        kind: 'plugin',
        enabled: item.enabled,
        order: item.order,
        title: known?.title ?? item.sectionId,
        sourceLabel: known?.sourceLabel ?? item.sourceLabel,
        sectionId: item.sectionId,
        adapterId: item.adapterId,
        byteSize: 0,
        status: isBuiltinOrActive ? 'ok' : 'inactive',
      })
    }
  }

  for (const slot of KNOWN_PLUGIN_SLOTS) {
    if (seenPluginSections.has(slot.sectionId)) continue
    const isAvailable = slot.adapterId === 'dsh-bridge' || input.activeAdapterIds.has(slot.adapterId)
    views.push({
      id: `plugin:${slot.sectionId}`,
      kind: 'plugin',
      enabled: true,
      order: slot.order,
      title: slot.title,
      sourceLabel: slot.sourceLabel,
      sectionId: slot.sectionId,
      adapterId: slot.adapterId,
      byteSize: 0,
      status: isAvailable ? 'ok' : 'inactive',
    })
  }

  views.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
  const totalBytes = views.reduce((sum, item) => sum + (item.enabled ? item.byteSize : 0), 0)
  return { items: views, totalBytes }
}
