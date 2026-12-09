/**
 * The one tool-identity table for AGY ACP tool calls: which name is written to
 * `tool/call` + `tool/result`, which arguments those events carry, and which
 * ACP-supplied facts enrich the recorded presentation meta.
 *
 * Only measured wire facts become native identities (WIRE-FACTS W-6/W-7):
 *   `write_file {Path, Content}`              -> native `write`
 *   `edit_file {Path, Target, Replacement}`   -> native `edit`
 *   `run_command {CommandLine}`               -> native `bash`
 *   `read_file {Path}`                        -> generic (no result fields on the wire)
 *   `invoke_subagent {Prompt, Role}`          -> own card under the exact wire name
 * Everything else keeps its ACP name and raw arguments and renders generic.
 * A measured name whose arguments are incomplete falls back to that generic
 * expression instead of claiming a native card it cannot describe.
 *
 * Identity comes from the wire tool name alone; `title` is peer-authored
 * display text and is never an identity or argument source.
 *
 * @module host/journal/tool-identity
 */

import {
  CORDIS_MCP_TOOL_NAMES,
  IMAGE_GEN_TOOL_NAMES,
  MEMORY_MCP_TOOL_NAMES,
  PRESENT_MCP_TOOL_NAMES,
} from '../../shared/constants.js'
import { AGY_WIRE_ARG, AGY_WIRE_TOOL, type AgyToolDisplay } from '../../shared/agy-tools.js'

export type { AgyToolDisplay }

/** One ACP tool-call content item this module reads (protocol `diff` items). */
export interface AgyToolContentLike {
  readonly type: string
  readonly path?: string
  readonly oldText?: string | null
  readonly newText?: string
}

/**
 * Structural view of one ACP tool call. `MergedAcpToolState` and the journal's
 * `AgyToolCall` both satisfy it, so either can be passed unchanged.
 */
export interface AgyToolCallLike {
  readonly name?: string
  readonly kind?: string
  readonly title?: string
  readonly rawInput?: unknown
  readonly rawOutput?: unknown
  readonly locations?: readonly { readonly path: string; readonly line?: number }[]
  readonly content?: readonly AgyToolContentLike[]
}

/**
 * Name-level view of one wire tool. `display` is what the *registered name* is
 * allowed to express; the authoritative per-call result (and its completeness
 * gate) is {@link resolveAgyToolIdentity}.
 */
export interface ToolEntry {
  readonly display: AgyToolDisplay
  /** Native DSH tool name; present only when `display === 'native'`. */
  readonly nativeName?: string
  /** Native-shaped args when the measured shape is complete, else the raw ACP args. */
  readonly args: (call: AgyToolCallLike) => Record<string, unknown>
}

/**
 * One call's resolved identity: the exact name to write, the args that name
 * takes, and the card expression those args honestly support.
 */
export interface AgyToolIdentity {
  readonly display: AgyToolDisplay
  readonly name: string
  readonly nativeName?: string
  readonly args: Record<string, unknown>
}

const KNOWN_MCP_TOOL_SET: ReadonlySet<string> = new Set<string>([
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
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : undefined
}

/** The ACP raw arguments, copied so callers cannot mutate the recorded state. */
function rawArgs(call: AgyToolCallLike): Record<string, unknown> {
  const raw = asRecord(call.rawInput)
  return raw ? { ...raw } : {}
}

/** A non-empty string argument; an empty or blank value counts as absent. */
function argString(raw: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = raw?.[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** A string argument where `''` is meaningful (file bodies, replacement text). */
function argText(raw: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = raw?.[key]
  return typeof value === 'string' ? value : undefined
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
 * Unwraps an MCP-namespaced DSH tool name (e.g. `mcp_dsh_present`) back to its
 * real native name. Identity comes from the ACP tool name alone; `title` is
 * ignored display text. The parameter stays for signature compatibility.
 */
export function unwrapMcpToolName(
  rawName: string | undefined,
  title?: string,
  allowedSet: ReadonlySet<string> = KNOWN_MCP_TOOL_SET,
): string | undefined {
  void title
  const raw = typeof rawName === 'string' ? rawName.trim() : ''
  if (!raw) return undefined
  if (allowedSet.has(raw)) return raw
  for (const pattern of MCP_PREFIX_PATTERNS) {
    const match = pattern.exec(raw)
    if (match?.[1] && allowedSet.has(match[1])) return match[1]
  }
  return undefined
}

/** One measured wire tool that may claim a native DSH toolview. */
interface NativeRecipe {
  readonly wireName: string
  readonly nativeName: string
  /** Native args, or undefined when the call lacks a measured required key. */
  readonly build: (call: AgyToolCallLike) => Record<string, unknown> | undefined
}

const WIRE = AGY_WIRE_TOOL
const ARG = AGY_WIRE_ARG

const NATIVE_RECIPES: readonly NativeRecipe[] = [
  {
    wireName: WIRE.write,
    nativeName: 'write',
    build: (call) => {
      const raw = asRecord(call.rawInput)
      const filePath = normalizeLocalPath(argString(raw, ARG.write.path))
      const content = argText(raw, ARG.write.content)
      return filePath !== undefined && content !== undefined
        ? { file_path: filePath, content }
        : undefined
    },
  },
  {
    wireName: WIRE.edit,
    nativeName: 'edit',
    build: (call) => {
      const raw = asRecord(call.rawInput)
      const filePath = normalizeLocalPath(argString(raw, ARG.edit.path))
      const oldString = argText(raw, ARG.edit.target)
      const newString = argText(raw, ARG.edit.replacement)
      return filePath !== undefined && oldString !== undefined && newString !== undefined
        ? { file_path: filePath, old_string: oldString, new_string: newString }
        : undefined
    },
  },
  {
    wireName: WIRE.command,
    nativeName: 'bash',
    build: (call) => {
      const command = argString(asRecord(call.rawInput), ARG.command.commandLine)
      return command === undefined ? undefined : { command }
    },
  },
]

const GENERIC_ENTRY: ToolEntry = { display: 'generic', args: rawArgs }
const OWN_ENTRY: ToolEntry = { display: 'own', args: rawArgs }

const REGISTRY: ReadonlyMap<string, ToolEntry> = new Map<string, ToolEntry>([
  ...NATIVE_RECIPES.map((recipe): [string, ToolEntry] => [
    recipe.wireName,
    {
      display: 'native',
      nativeName: recipe.nativeName,
      args: (call) => recipe.build(call) ?? rawArgs(call),
    },
  ]),
  // Measured, but the native read card needs result fields the wire never carries.
  [WIRE.read, GENERIC_ENTRY],
  // Kept under its exact wire key: the wire has no child session, report, or wait.
  [WIRE.subagent, OWN_ENTRY],
])

/**
 * Name-level lookup. Unregistered names keep their own spelling under the
 * generic entry; nothing is prefixed or reshaped.
 */
export function toolEntryOf(wireName: string | undefined): ToolEntry {
  const name = typeof wireName === 'string' ? wireName.trim() : ''
  return (name ? REGISTRY.get(name) : undefined) ?? GENERIC_ENTRY
}

/**
 * Resolves one call to the identity the journal writes: MCP-bridged DSH tools
 * keep their native name and args, a measured AGY name claims its native card
 * only with a complete measured argument shape, and every other call keeps its
 * ACP name with its raw arguments.
 *
 * A nameless call falls back to the generic `acp_other` name.
 */
export function resolveAgyToolIdentity(
  call: AgyToolCallLike,
  allowedMcpTools?: ReadonlySet<string>,
): AgyToolIdentity {
  const wireName = typeof call.name === 'string' ? call.name.trim() : ''
  const mcpName = unwrapMcpToolName(wireName, undefined, allowedMcpTools ?? KNOWN_MCP_TOOL_SET)
  if (mcpName !== undefined) {
    return { display: 'native', name: mcpName, nativeName: mcpName, args: rawArgs(call) }
  }
  const recipe = NATIVE_RECIPES.find((candidate) => candidate.wireName === wireName)
  if (recipe !== undefined) {
    const nativeArgs = recipe.build(call)
    return nativeArgs !== undefined
      ? { display: 'native', name: recipe.nativeName, nativeName: recipe.nativeName, args: nativeArgs }
      : { display: 'generic', name: wireName, args: rawArgs(call) }
  }
  const entry = toolEntryOf(wireName)
  return { display: entry.display, name: wireName || 'acp_other', args: entry.args(call) }
}

/** The only consumption key ACP's `run_command` result carries (WIRE-FACTS W-7). */
const EXIT_CODE_KEY = 'exit_code'

/** The measured file-path keys (W-6) belong to these three wire tools only. */
const FILE_WIRE_NAMES: ReadonlySet<string> = new Set<string>([WIRE.write, WIRE.edit, WIRE.read])

/** The file path the measured `Path` argument carries, for the three file tools. */
function measuredArgPath(call: AgyToolCallLike): string | undefined {
  const wireName = typeof call.name === 'string' ? call.name.trim() : ''
  if (!FILE_WIRE_NAMES.has(wireName)) return undefined
  return normalizeLocalPath(argString(asRecord(call.rawInput), ARG.write.path))
}

/** The file ACP itself pointed at: a diff item, a declared location, or a measured `Path`. */
function extractCallPath(call: AgyToolCallLike): string | undefined {
  for (const item of call.content ?? []) {
    if (item?.type !== 'diff') continue
    const path = normalizeLocalPath(item.path)
    if (path !== undefined) return path
  }
  for (const location of call.locations ?? []) {
    const path = normalizeLocalPath(location?.path)
    if (path !== undefined) return path
  }
  return measuredArgPath(call)
}

/** The diff hunks ACP supplied, in order; only complete items are kept. */
function callDiffs(call: AgyToolCallLike): { path: string; oldText: string | null; newText: string }[] {
  const diffs: { path: string; oldText: string | null; newText: string }[] = []
  for (const item of call.content ?? []) {
    if (item?.type !== 'diff') continue
    const path = normalizeLocalPath(item.path)
    if (path === undefined || typeof item.newText !== 'string') continue
    diffs.push({ path, oldText: item.oldText ?? null, newText: item.newText })
  }
  return diffs
}

function extractExitCode(rawOutput: unknown): number | undefined {
  const value = asRecord(rawOutput)?.[EXIT_CODE_KEY]
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined
}

/**
 * Enriches recorded presentation meta with the keys native DSH cards read
 * (`path`, `cwd`, `diffs`, `exitCode`) using only facts this call carried: a
 * declared diff/location path, the caller's own `cwd`, ACP diff items, and the
 * `exit_code` of a command result. Every other key passes through untouched, and
 * an absent fact stays absent rather than being invented.
 */
export function buildAgyToolMeta(
  call: AgyToolCallLike,
  baseMeta: object,
): Record<string, unknown> {
  const base = baseMeta as Record<string, unknown>
  const path = extractCallPath(call)
  const cwd = typeof base.cwd === 'string' && base.cwd.trim() ? base.cwd : undefined
  const diffs = callDiffs(call)
  const exitCode = extractExitCode(call.rawOutput)
  return {
    ...base,
    ...(path !== undefined ? { path } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
    ...(diffs.length > 0 ? { diffs } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
  }
}