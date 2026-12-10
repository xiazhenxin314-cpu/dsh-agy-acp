/**
 * AGY wire tool contract shared by the host journal and the plugin's own tool
 * cards: the exact tool names and raw argument keys AGY 1.5.27 puts on the ACP
 * wire (`实证/agy-wire-probe/WIRE-FACTS.md` W-6).
 *
 * Nothing here invents a field the wire did not carry: a card that needs a
 * value the wire omits must render its absence instead of synthesising one.
 *
 * @module shared/agy-tools
 */

/** Exact AGY wire tool names, keyed by the role each one plays. */
export const AGY_WIRE_TOOL = {
  write: 'write_file',
  edit: 'edit_file',
  read: 'read_file',
  command: 'run_command',
  grep: 'grep_search',
  glob: 'find_by_name',
  webSearch: 'search_web',
  webFetch: 'read_url_content',
  subagent: 'invoke_subagent',
} as const

/** Role of an AGY wire tool: one of `keys(AGY_WIRE_TOOL)`. */
export type AgyWireTool = keyof typeof AGY_WIRE_TOOL

/** Raw argument keys each wire tool carries (measured, never synthesised). */
export const AGY_WIRE_ARG = {
  write: { path: 'Path', content: 'Content' },
  edit: { path: 'Path', target: 'Target', replacement: 'Replacement' },
  read: { path: 'Path' },
  command: { commandLine: 'CommandLine', description: 'Description', cwd: 'Cwd' },
  grep: { query: 'Query', pattern: 'Pattern', searchPath: 'SearchPath', path: 'Path' },
  glob: { pattern: 'Pattern', searchDirectory: 'SearchDirectory', path: 'Path' },
  webSearch: { query: 'query', queryPascal: 'Query', queries: 'queries' },
  webFetch: { url: 'Url', urlLower: 'url' },
  subagent: { prompt: 'Prompt', role: 'Role', typeName: 'TypeName' },
} as const

/**
 * Which card expression a wire tool may honestly claim: a native DSH toolview
 * (`native`), the plugin's own card while keeping the exact wire name (`own`),
 * or the generic tool card under the untouched wire name (`generic`).
 */
export type AgyToolDisplay = 'native' | 'own' | 'generic'

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function wireString(args: unknown, key: string): string | undefined {
  const raw = asRecord(args)?.[key]
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined
}

/** Role text of an `invoke_subagent` call, or undefined when ACP supplied none. */
export function agySubagentRole(args: unknown): string | undefined {
  return wireString(args, AGY_WIRE_ARG.subagent.role)
}

/** Subtask prompt of an `invoke_subagent` call, or undefined when ACP supplied none. */
export function agySubagentPrompt(args: unknown): string | undefined {
  return wireString(args, AGY_WIRE_ARG.subagent.prompt)
}

/** Subagent type of an `invoke_subagent` call, or undefined when ACP supplied none. */
export function agySubagentTypeName(args: unknown): string | undefined {
  return wireString(args, AGY_WIRE_ARG.subagent.typeName)
}
