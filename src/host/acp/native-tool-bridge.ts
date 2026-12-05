/**
 * Maps ACP tool calls and MCP-bridged DSH tool callbacks to native DSH tool names,
 * native argument shapes, and native presentationMeta (`path`, `cwd`, `diffs`, `exitCode`).
 *
 * @module host/acp/native-tool-bridge
 */

import {
  CORDIS_MCP_TOOL_NAMES,
  IMAGE_GEN_TOOL_NAMES,
  MEMORY_MCP_TOOL_NAMES,
  PRESENT_MCP_TOOL_NAMES,
} from '../../shared/constants.js'
import type { ExtendedAcpToolMeta, MergedAcpToolState } from './tool-mapper.js'

const KNOWN_MCP_TOOL_SET = new Set<string>([
  ...MEMORY_MCP_TOOL_NAMES,
  ...CORDIS_MCP_TOOL_NAMES,
  ...PRESENT_MCP_TOOL_NAMES,
  ...IMAGE_GEN_TOOL_NAMES,
])

const MCP_PREFIX_PATTERNS = [
  /^mcp__dsh__([a-z0-9_]+)$/i,
  /^mcp_dsh_([a-z0-9_]+)$/i,
  /^dsh::([a-z0-9_]+)$/i,
  /^dsh\/([a-z0-9_]+)$/i,
  /^dsh__([a-z0-9_]+)$/i,
] as const

function asRecord(val: unknown): Record<string, unknown> | undefined {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    return val as Record<string, unknown>
  }
  return undefined
}

function pickString(obj: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!obj) return undefined
  for (const key of keys) {
    const v = obj[key]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return undefined
}

function pickPositiveInt(obj: Record<string, unknown> | undefined, keys: readonly string[]): number | undefined {
  if (!obj) return undefined
  for (const key of keys) {
    const v = obj[key]
    if (typeof v === 'number' && Number.isInteger(v) && v >= 1) return v
  }
  return undefined
}

function normalizeLocalPath(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('file://')) {
    try {
      return decodeURIComponent(new URL(trimmed).pathname)
    } catch {
      return trimmed.slice('file://'.length)
    }
  }
  return trimmed
}

/**
 * Unwraps an MCP-namespaced DSH tool name (e.g. `mcp_dsh_present`, `mcp__dsh__memory_recall`,
 * `dsh::present`) back to its real native DSH tool name.
 */
export function unwrapMcpToolName(
  rawName: string | undefined,
  title?: string,
  allowedSet: ReadonlySet<string> = KNOWN_MCP_TOOL_SET,
): string | undefined {
  const candidates = [rawName, title].filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
  for (const raw of candidates) {
    const trimmed = raw.trim()
    if (allowedSet.has(trimmed)) return trimmed
    for (const pattern of MCP_PREFIX_PATTERNS) {
      const m = pattern.exec(trimmed)
      if (m?.[1] && allowedSet.has(m[1])) {
        return m[1]
      }
    }
    // Also handle titles like "Call mcp_dsh_present" or "mcp_dsh_memory_recall(...)"
    const embedded = /\b(?:mcp__dsh__|mcp_dsh_|dsh::)([a-z0-9_]+)\b/i.exec(trimmed)
    if (embedded?.[1] && allowedSet.has(embedded[1])) {
      return embedded[1]
    }
  }
  return undefined
}

/**
 * Resolves an ACP tool call to a native DSH tool name so chat, trajectory,
 * and `dsh-client-ui-tool` render it identically to native DSH tools.
 */
export function resolveNativeToolName(
  state: MergedAcpToolState,
  allowedMcpTools?: ReadonlySet<string>,
): string {
  const unwrapped = unwrapMcpToolName(state.name, state.title, allowedMcpTools ?? KNOWN_MCP_TOOL_SET)
  if (unwrapped) return unwrapped

  const nameLower = (state.name ?? '').trim().toLowerCase()
  const raw = asRecord(state.rawInput)

  if (nameLower === 'todo_write' || nameLower === 'todowrite') return 'todo_write'

  switch (state.kind) {
    case 'read':
      return 'read'
    case 'edit':
    case 'delete':
    case 'move': {
      const isWrite =
        nameLower === 'write'
        || nameLower === 'write_to_file'
        || nameLower === 'create_file'
        || (raw !== undefined
          && (typeof raw.content === 'string' || typeof raw.CodeContent === 'string')
          && raw.old_string === undefined
          && raw.old_str === undefined
          && raw.TargetContent === undefined
          && raw.ReplacementChunks === undefined)
      return isWrite ? 'write' : 'edit'
    }
    case 'execute':
      return 'bash'
    case 'search': {
      const isGlob =
        nameLower === 'glob'
        || nameLower === 'find_by_name'
        || nameLower === 'list_dir'
        || nameLower === 'list_files'
      return isGlob ? 'glob' : 'grep'
    }
    case 'fetch': {
      const isWebSearch =
        nameLower === 'web_search'
        || nameLower === 'search_web'
        || (raw !== undefined && typeof raw.query === 'string' && raw.url === undefined && raw.Url === undefined)
      return isWebSearch ? 'web_search' : 'web_fetch'
    }
    default: {
      if (nameLower === 'read' || nameLower === 'view_file' || nameLower === 'read_file') return 'read'
      if (nameLower === 'bash' || nameLower === 'run_command' || nameLower === 'execute_bash') return 'bash'
      if (nameLower === 'grep' || nameLower === 'grep_search') return 'grep'
      if (nameLower === 'glob' || nameLower === 'find_by_name') return 'glob'
      if (nameLower === 'web_search' || nameLower === 'search_web') return 'web_search'
      if (nameLower === 'web_fetch' || nameLower === 'read_url_content') return 'web_fetch'
      return 'acp_other'
    }
  }
}

function extractPrimaryFilePath(state: MergedAcpToolState): string | undefined {
  for (const item of state.content) {
    if (item.type === 'diff' && item.path) {
      return normalizeLocalPath(item.path)
    }
  }
  if (state.locations[0]?.path) {
    return normalizeLocalPath(state.locations[0].path)
  }
  const raw = asRecord(state.rawInput)
  const fromInput = pickString(raw, [
    'file_path', 'path', 'AbsolutePath', 'TargetFile', 'filePath', 'filename', 'target_file',
  ])
  if (fromInput) return normalizeLocalPath(fromInput)
  return undefined
}

/**
 * Builds clean, native-shaped DSH tool arguments (zero synthetic `acpToolCallId` wrapper)
 * so both DSH native toolviews and the conversation transcript match native DSH.
 */
export function buildNativeToolArgs(
  toolName: string,
  state: MergedAcpToolState,
): Record<string, unknown> {
  const raw = asRecord(state.rawInput)

  if (KNOWN_MCP_TOOL_SET.has(toolName)) {
    return raw ? { ...raw } : {}
  }

  switch (toolName) {
    case 'read': {
      const filePath = extractPrimaryFilePath(state) ?? state.title
      const offset = pickPositiveInt(raw, ['offset', 'StartLine', 'start_line'])
      const limit = pickPositiveInt(raw, ['limit', 'line_count'])
      return {
        file_path: filePath,
        ...(offset !== undefined ? { offset } : {}),
        ...(limit !== undefined ? { limit } : {}),
      }
    }
    case 'edit': {
      const filePath = extractPrimaryFilePath(state) ?? state.title
      const oldStr = pickString(raw, ['old_string', 'old_str', 'TargetContent'])
      const newStr = pickString(raw, ['new_string', 'new_str', 'ReplacementContent'])
      return {
        file_path: filePath,
        ...(oldStr !== undefined ? { old_string: oldStr } : {}),
        ...(newStr !== undefined ? { new_string: newStr } : {}),
      }
    }
    case 'write': {
      const filePath = extractPrimaryFilePath(state) ?? state.title
      const content = typeof raw?.content === 'string'
        ? raw.content
        : typeof raw?.CodeContent === 'string'
          ? raw.CodeContent
          : undefined
      return {
        file_path: filePath,
        ...(content !== undefined ? { content } : {}),
      }
    }
    case 'bash': {
      const command =
        pickString(raw, ['command', 'CommandLine', 'cmd', 'script'])
        ?? (state.title.startsWith('$ ') ? state.title.slice(2) : state.title)
      const workdir = pickString(raw, ['workdir', 'cwd', 'Cwd'])
      const description = pickString(raw, ['description', 'explanation'])
      return {
        command,
        ...(workdir ? { workdir } : {}),
        ...(description ? { description } : {}),
      }
    }
    case 'grep': {
      const pattern = pickString(raw, ['pattern', 'Query', 'query']) ?? state.title
      const path = pickString(raw, ['path', 'SearchPath', 'directory'])
      return {
        pattern,
        ...(path ? { path } : {}),
      }
    }
    case 'glob': {
      const pattern = pickString(raw, ['pattern', 'Pattern', 'glob']) ?? state.title
      const path = pickString(raw, ['path', 'SearchDirectory', 'directory'])
      return {
        pattern,
        ...(path ? { path } : {}),
      }
    }
    case 'web_search': {
      const query = pickString(raw, ['query', 'Query']) ?? state.title
      return { query }
    }
    case 'web_fetch': {
      const url = pickString(raw, ['url', 'Url', 'uri']) ?? state.title
      return { url }
    }
    default: {
      if (raw && Object.keys(raw).length > 0) return { ...raw }
      return state.title ? { description: state.title } : {}
    }
  }
}

function extractExitCode(rawOutput: unknown): number | undefined {
  const obj = asRecord(rawOutput)
  if (!obj) return undefined
  for (const key of ['exitCode', 'exit_code', 'code', 'returnCode']) {
    const v = obj[key]
    if (typeof v === 'number' && Number.isInteger(v)) return v
  }
  return undefined
}

/**
 * Enriches `presentationMeta` with DSH-native keys (`path`, `cwd`, `diffs`, `exitCode`)
 * consumed by `dsh-client-ui-tool` (`recordedAbsolutePath`, `diffCardModel`, `terminalCardModel`)
 * and `chatFileMentions`.
 */
export function buildNativePresentationMeta(
  toolName: string,
  state: MergedAcpToolState,
  baseMeta: ExtendedAcpToolMeta,
): Record<string, unknown> {
  const path = extractPrimaryFilePath(state)
  const cwd = baseMeta.cwd ?? pickString(asRecord(state.rawInput), ['cwd', 'Cwd', 'workdir'])
  const exitCode = extractExitCode(state.rawOutput)

  const diffs: Array<{ path: string; oldText: string | null; newText: string }> = []
  for (const item of state.content) {
    if (item.type === 'diff') {
      diffs.push({
        path: normalizeLocalPath(item.path) ?? item.path,
        oldText: item.oldText ?? null,
        newText: item.newText,
      })
    }
  }

  return {
    ...baseMeta,
    nativeToolName: toolName,
    ...(path ? { path } : {}),
    ...(cwd ? { cwd } : {}),
    ...(diffs.length > 0 ? { diffs } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
  }
}
