import type { ToolCall, ToolCallContent, ToolCallUpdate, ToolKind } from '@agentclientprotocol/sdk'
import type { AcpProxyToolName } from '../../shared/constants.js'
import type { AcpToolPresentationMeta } from '../../shared/contracts.js'

export function mapAcpKindToProxyTool(kind: ToolKind | string | undefined | null): AcpProxyToolName {
  switch (kind) {
    case 'read':
      return 'acp_read'
    case 'edit':
    case 'delete':
    case 'move':
      return 'acp_edit'
    case 'execute':
      return 'acp_execute'
    case 'search':
      return 'acp_search'
    case 'fetch':
      return 'acp_fetch'
    case 'think':
      return 'acp_think'
    default:
      return 'acp_other'
  }
}

export interface MergedAcpToolState {
  readonly acpToolCallId: string
  kind: ToolKind | string
  title: string
  name?: string
  status: 'pending' | 'in_progress' | 'completed' | 'failed'
  content: ToolCallContent[]
  locations: { path: string; line?: number }[]
  rawInput?: unknown
  rawOutput?: unknown
}

export function createToolState(tc: ToolCall): MergedAcpToolState {
  return {
    acpToolCallId: tc.toolCallId,
    kind: tc.kind ?? 'other',
    title: tc.title || tc.name || 'ACP Tool',
    ...(tc.name ? { name: tc.name } : {}),
    status: tc.status ?? 'pending',
    content: tc.content ? [...tc.content] : [],
    locations: (tc.locations ?? []).map((l) => ({
      path: l.path,
      ...(l.line != null ? { line: l.line } : {}),
    })),
    ...(tc.rawInput !== undefined ? { rawInput: tc.rawInput } : {}),
    ...(tc.rawOutput !== undefined ? { rawOutput: tc.rawOutput } : {}),
  }
}

export function applyToolUpdate(state: MergedAcpToolState, upd: ToolCallUpdate): void {
  if (upd.kind != null) state.kind = upd.kind
  if (upd.title != null) state.title = upd.title
  if (upd.name != null) state.name = upd.name
  if (upd.status != null) state.status = upd.status
  if (upd.content != null) state.content = [...upd.content]
  if (upd.locations != null) {
    state.locations = upd.locations.map((l) => ({
      path: l.path,
      ...(l.line != null ? { line: l.line } : {}),
    }))
  }
  if (upd.rawInput !== undefined) state.rawInput = upd.rawInput
  if (upd.rawOutput !== undefined) state.rawOutput = upd.rawOutput
}

function extractCommand(rawInput: unknown, title: string): string | undefined {
  if (rawInput && typeof rawInput === 'object') {
    const obj = rawInput as Record<string, unknown>
    for (const k of ['command', 'CommandLine', 'cmd', 'script']) {
      if (typeof obj[k] === 'string' && obj[k].trim()) return obj[k]
    }
  }
  if (title.startsWith('$ ')) return title.slice(2)
  return undefined
}

function extractCwd(rawInput: unknown): string | undefined {
  if (rawInput && typeof rawInput === 'object') {
    const obj = rawInput as Record<string, unknown>
    for (const k of ['cwd', 'Cwd', 'workdir']) {
      if (typeof obj[k] === 'string' && obj[k].trim()) return obj[k]
    }
  }
  return undefined
}

function extractTextFromContent(content: readonly ToolCallContent[], rawOutput: unknown): string {
  const parts: string[] = []
  for (const item of content) {
    if (item.type === 'content' && item.content.type === 'text') {
      parts.push(item.content.text)
    } else if (item.type === 'diff') {
      parts.push(`Modified ${item.path}`)
    } else if (item.type === 'terminal') {
      parts.push(`[terminal:${item.terminalId}]`)
    }
  }
  if (parts.length > 0) return parts.join('\n')
  if (typeof rawOutput === 'string') return rawOutput
  if (rawOutput !== undefined) {
    try {
      return JSON.stringify(rawOutput, null, 2)
    } catch {
      return String(rawOutput)
    }
  }
  return ''
}

function extractDiff(content: readonly ToolCallContent[]): AcpToolPresentationMeta['diff'] | undefined {
  for (const item of content) {
    if (item.type === 'diff') {
      return {
        path: item.path,
        oldText: item.oldText ?? null,
        newText: item.newText,
      }
    }
  }
  return undefined
}

export function buildPresentationMeta(state: MergedAcpToolState): AcpToolPresentationMeta {
  const proxyTool = mapAcpKindToProxyTool(state.kind)
  const command = extractCommand(state.rawInput, state.title)
  const cwd = extractCwd(state.rawInput)
  const diff = extractDiff(state.content)
  const outputText = extractTextFromContent(state.content, state.rawOutput)

  return {
    proxyTool,
    acpToolCallId: state.acpToolCallId,
    kind: String(state.kind),
    title: state.title,
    status: state.status,
    ...(command ? { command } : {}),
    ...(cwd ? { cwd } : {}),
    ...(state.locations.length > 0 ? { locations: state.locations } : {}),
    ...(diff ? { diff } : {}),
    ...(outputText ? { outputText } : {}),
    ...(state.rawInput !== undefined ? { rawInput: state.rawInput } : {}),
    ...(state.rawOutput !== undefined ? { rawOutput: state.rawOutput } : {}),
  }
}
