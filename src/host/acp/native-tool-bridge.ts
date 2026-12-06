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

function pickNonNegativeInt(obj: Record<string, unknown> | undefined, keys: readonly string[]): number | undefined {
  if (!obj) return undefined
  for (const key of keys) {
    const v = obj[key]
    if (typeof v === 'number' && Number.isInteger(v) && v >= 0) return v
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
 *
 * Identity comes from the ACP tool name alone. `title` is human display text a peer
 * agent can author freely, so it is deliberately ignored: a title that happens to
 * read like a privileged tool name must never rename (or re-argue) the call. The
 * parameter stays for signature compatibility.
 *
 * @param rawName - the ACP tool name.
 * @param title - ignored display text, retained for API compatibility.
 * @param allowedSet - native names this bridge is allowed to resolve to.
 * @returns the unwrapped native name, or undefined when the name is not one.
 */
export function unwrapMcpToolName(
  rawName: string | undefined,
  title?: string,
  allowedSet: ReadonlySet<string> = KNOWN_MCP_TOOL_SET,
): string | undefined {
  const raw = typeof rawName === 'string' ? rawName.trim() : ''
  if (!raw) return undefined
  if (allowedSet.has(raw)) return raw
  for (const pattern of MCP_PREFIX_PATTERNS) {
    const m = pattern.exec(raw)
    if (m?.[1] && allowedSet.has(m[1])) {
      return m[1]
    }
  }
  return undefined
}

/** ACP tool names for destructive filesystem operations that DSH has no native tool for. */
const DESTRUCTIVE_ACP_TOOL_NAMES = new Set([
  'delete', 'delete_file', 'delete_directory', 'delete_path',
  'move', 'move_file', 'move_directory', 'move_path',
  'rename', 'rename_file', 'rename_path', 'remove_file', 'remove_path',
])

/**
 * Resolves an ACP tool call to a native DSH tool name so chat, trajectory,
 * and `dsh-client-ui-tool` render it identically to native DSH tools.
 *
 * The ACP tool name (then the ACP kind, for name-less calls) is the only identity
 * source; `state.title` never contributes. Destructive calls stay generic because
 * the pinned DSH registry defines no move/delete tool.
 */
export function resolveNativeToolName(
  state: MergedAcpToolState,
  allowedMcpTools?: ReadonlySet<string>,
): string {
  const unwrapped = unwrapMcpToolName(state.name, undefined, allowedMcpTools ?? KNOWN_MCP_TOOL_SET)
  if (unwrapped) return unwrapped

  const nameLower = (state.name ?? '').trim().toLowerCase()
  const kindLower = typeof state.kind === 'string' ? state.kind.trim().toLowerCase() : ''
  const raw = asRecord(state.rawInput)

  if (nameLower === 'todo_write' || nameLower === 'todowrite') return 'todo_write'

  // The pinned registry has no move/delete/rename tool (`packages/fs/tool-fs` exposes
  // read, write, edit, apply_patch, read_image; `packages/fs/tool-fs-search` exposes
  // glob and grep). Relabelling a destructive ACP call as `write`/`edit` would render
  // a false native mutation card, so it keeps a generic identity and
  // `dsh-client-ui-tool` falls back to its generic card (ToolCallTree.tsx).
  if (DESTRUCTIVE_ACP_TOOL_NAMES.has(nameLower) || kindLower === 'move' || kindLower === 'delete') {
    return 'acp_other'
  }

  switch (state.kind) {
    case 'read':
      return 'read'
    case 'edit': {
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
 *
 * Arguments come from what ACP actually supplied (`rawInput`, `locations`, diff
 * content). The human `title` is never an argument source: when ACP supplied none,
 * the argument is omitted rather than invented from display text.
 */
export function buildNativeToolArgs(
  toolName: string,
  state: MergedAcpToolState,
): Record<string, unknown> {
  const raw = asRecord(state.rawInput)

  if (KNOWN_MCP_TOOL_SET.has(toolName)) {
    return raw ? { ...raw } : {}
  }

  const filePath = extractPrimaryFilePath(state)

  switch (toolName) {
    case 'read': {
      const offset = pickPositiveInt(raw, ['offset', 'StartLine', 'start_line'])
      const limit = pickPositiveInt(raw, ['limit', 'line_count'])
      return {
        ...(filePath !== undefined ? { file_path: filePath } : {}),
        ...(offset !== undefined ? { offset } : {}),
        ...(limit !== undefined ? { limit } : {}),
      }
    }
    case 'edit': {
      const oldStr = pickString(raw, ['old_string', 'old_str', 'TargetContent'])
      const newStr = pickString(raw, ['new_string', 'new_str', 'ReplacementContent'])
      return {
        ...(filePath !== undefined ? { file_path: filePath } : {}),
        ...(oldStr !== undefined ? { old_string: oldStr } : {}),
        ...(newStr !== undefined ? { new_string: newStr } : {}),
      }
    }
    case 'write': {
      const content = typeof raw?.content === 'string'
        ? raw.content
        : typeof raw?.CodeContent === 'string'
          ? raw.CodeContent
          : undefined
      return {
        ...(filePath !== undefined ? { file_path: filePath } : {}),
        ...(content !== undefined ? { content } : {}),
      }
    }
    case 'bash': {
      const command = pickString(raw, ['command', 'CommandLine', 'cmd', 'script'])
      const workdir = pickString(raw, ['workdir', 'cwd', 'Cwd'])
      const description = pickString(raw, ['description', 'explanation'])
      return {
        ...(command !== undefined ? { command } : {}),
        ...(workdir ? { workdir } : {}),
        ...(description ? { description } : {}),
      }
    }
    case 'grep': {
      const pattern = pickString(raw, ['pattern', 'Query', 'query'])
      const path = pickString(raw, ['path', 'SearchPath', 'directory'])
      return {
        ...(pattern !== undefined ? { pattern } : {}),
        ...(path ? { path } : {}),
      }
    }
    case 'glob': {
      const pattern = pickString(raw, ['pattern', 'Pattern', 'glob'])
      const path = pickString(raw, ['path', 'SearchDirectory', 'directory'])
      return {
        ...(pattern !== undefined ? { pattern } : {}),
        ...(path ? { path } : {}),
      }
    }
    case 'web_search': {
      const query = pickString(raw, ['query', 'Query'])
      return query !== undefined ? { query } : {}
    }
    case 'web_fetch': {
      const url = pickString(raw, ['url', 'Url', 'uri'])
      return url !== undefined ? { url } : {}
    }
    default: {
      return raw ? { ...raw } : {}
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

/** Native DSH tool names this bridge may claim as a card identity. */
const NATIVE_DSH_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
  'read', 'write', 'edit', 'bash', 'grep', 'glob', 'web_search', 'web_fetch', 'todo_write',
  ...KNOWN_MCP_TOOL_SET,
])

/** Native tools whose result card reads structured fields back from `presentationMeta`. */
const NATIVE_RESULT_CARD_TOOLS: ReadonlySet<string> = new Set([
  'read', 'grep', 'glob', 'web_search', 'web_fetch',
])

/** The one call argument each native card needs; a missing one makes the card a lie. */
const REQUIRED_NATIVE_ARG: Readonly<Record<string, string>> = {
  read: 'file_path',
  write: 'file_path',
  edit: 'file_path',
  bash: 'command',
  grep: 'pattern',
  glob: 'pattern',
  web_search: 'query',
  web_fetch: 'url',
  todo_write: 'todos',
}

function readLineItems(value: unknown, totalLines: number): { number: number; text: string }[] | undefined {
  if (!Array.isArray(value)) return undefined
  const lines: { number: number; text: string }[] = []
  let previous = 0
  for (const item of value) {
    const rec = asRecord(item)
    const number = pickPositiveInt(rec, ['number'])
    const text = rec?.text
    if (number === undefined || number <= previous || number > totalLines || typeof text !== 'string') return undefined
    previous = number
    lines.push({ number, text })
  }
  return lines
}

function readFileGroups(value: unknown): { path: string; matches: { lineNumber: number; line: string }[] }[] | undefined {
  if (!Array.isArray(value)) return undefined
  const files: { path: string; matches: { lineNumber: number; line: string }[] }[] = []
  for (const item of value) {
    const rec = asRecord(item)
    const path = pickString(rec, ['path'])
    if (path === undefined || !Array.isArray(rec?.matches)) return undefined
    const matches: { lineNumber: number; line: string }[] = []
    for (const raw of rec.matches) {
      const match = asRecord(raw)
      const lineNumber = pickNonNegativeInt(match, ['lineNumber'])
      const line = match?.line
      if (lineNumber === undefined || typeof line !== 'string') return undefined
      matches.push({ lineNumber, line })
    }
    files.push({ path, matches })
  }
  return files
}

function webSourceItems(value: unknown): { url: string; title?: string; snippet?: string; publishedAt?: string }[] | undefined {
  if (!Array.isArray(value)) return undefined
  const sources: { url: string; title?: string; snippet?: string; publishedAt?: string }[] = []
  for (const item of value) {
    const rec = asRecord(item)
    const url = pickString(rec, ['url'])
    if (url === undefined) return undefined
    const title = pickString(rec, ['title'])
    const snippet = pickString(rec, ['snippet'])
    const publishedAt = pickString(rec, ['publishedAt'])
    sources.push({
      url,
      ...(title ? { title } : {}),
      ...(snippet ? { snippet } : {}),
      ...(publishedAt ? { publishedAt } : {}),
    })
  }
  return sources
}

/**
 * Projects the structured result fields a native card reads back on replay
 * (`packages/core/tools/src/presentation.ts`: ReadResultView, SearchResultView,
 * WebSearchResultView, WebFetchResultView) — but only when ACP supplied the complete
 * set. An incomplete set yields undefined: the card must never show a field ACP
 * omitted, and the identity then stays generic.
 */
function projectNativeResultFields(toolName: string, rawOutput: unknown): Record<string, unknown> | undefined {
  const obj = asRecord(rawOutput)
  if (!obj) return undefined
  switch (toolName) {
    case 'read': {
      const path = pickString(obj, ['path'])
      const offset = pickPositiveInt(obj, ['offset'])
      const totalLines = pickNonNegativeInt(obj, ['totalLines'])
      const lines = totalLines === undefined ? undefined : readLineItems(obj.lines, totalLines)
      if (path === undefined || offset === undefined || totalLines === undefined || lines === undefined) return undefined
      const lang = pickString(obj, ['lang'])
      return { path, offset, lines, totalLines, ...(lang ? { lang } : {}) }
    }
    case 'grep': {
      const total = pickNonNegativeInt(obj, ['total'])
      const files = readFileGroups(obj.files)
      if (obj.shape !== 'matches' || typeof obj.truncated !== 'boolean' || total === undefined || files === undefined) {
        return undefined
      }
      return { shape: 'matches', files, truncated: obj.truncated, total }
    }
    case 'glob': {
      const total = pickNonNegativeInt(obj, ['total'])
      if (obj.shape !== 'paths' || typeof obj.truncated !== 'boolean' || total === undefined || !Array.isArray(obj.paths)) {
        return undefined
      }
      if (!obj.paths.every((p): p is string => typeof p === 'string')) return undefined
      return { shape: 'paths', paths: obj.paths, truncated: obj.truncated, total }
    }
    case 'web_search': {
      const sources = webSourceItems(obj.sources)
      if (typeof obj.truncated !== 'boolean' || sources === undefined) return undefined
      const answer = pickString(obj, ['answer'])
      return { sources, truncated: obj.truncated, ...(answer ? { answer } : {}) }
    }
    case 'web_fetch': {
      const url = pickString(obj, ['url'])
      const statusCode = pickNonNegativeInt(obj, ['statusCode'])
      if (url === undefined || statusCode === undefined || typeof obj.truncated !== 'boolean') return undefined
      return { url, statusCode, truncated: obj.truncated }
    }
    default:
      return undefined
  }
}

/**
 * Whether `toolName` may honestly claim its native card identity: a real DSH native
 * name, its required call argument present, and — for result-card tools — the
 * complete structured result fields ACP supplied.
 */
function isNativeCardIdentityHonest(toolName: string, args: Record<string, unknown>, resultFields: Record<string, unknown> | undefined): boolean {
  if (!NATIVE_DSH_TOOL_NAMES.has(toolName)) return false
  const requiredArg = REQUIRED_NATIVE_ARG[toolName]
  if (requiredArg !== undefined && args[requiredArg] === undefined) return false
  return !NATIVE_RESULT_CARD_TOOLS.has(toolName) || resultFields !== undefined
}

/**
 * Enriches `presentationMeta` with DSH-native keys (`path`, `cwd`, `diffs`, `exitCode`)
 * consumed by `dsh-client-ui-tool` (`recordedAbsolutePath`, `diffCardModel`, `terminalCardModel`)
 * and `chatFileMentions`.
 *
 * Only fields ACP actually provided are populated, and `nativeToolName` is withheld
 * when the pinned native card contract cannot be met (missing required argument or
 * structured result fields), so no downstream card claims a native identity it
 * cannot honestly render.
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

  const resultFields = projectNativeResultFields(toolName, state.rawOutput)
  const identityHonest = isNativeCardIdentityHonest(toolName, buildNativeToolArgs(toolName, state), resultFields)

  return {
    ...baseMeta,
    ...(identityHonest ? { nativeToolName: toolName } : {}),
    ...(path ? { path } : {}),
    ...(cwd ? { cwd } : {}),
    ...(diffs.length > 0 ? { diffs } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(resultFields ?? {}),
  }
}
