/**
 * The one tool-identity table for AGY ACP tool calls: which name is written to
 * `tool/call` + `tool/result`, which arguments those events carry, and which
 * ACP-supplied facts enrich the recorded presentation meta.
 *
 * Only measured wire facts become native identities (WIRE-FACTS W-6/W-7):
 *   `write_file {Path, Content}`              -> native `write`
 *   `edit_file {Path, Target, Replacement}`   -> native `edit`
 *   `run_command {CommandLine}`               -> native `bash` (with non-empty `description`)
 *   `read_file {Path}`                        -> native `read` (row/grouping/Session Lens; body falls back honestly)
 *   `grep_search {Query|Pattern}`             -> native `grep` (row/grouping; body falls back honestly)
 *   `find_by_name {Pattern}`                  -> native `glob` (row/grouping; body falls back honestly)
 *   `search_web {query|queries}`              -> native `web_search` (row/grouping; body falls back honestly)
 *   `read_url_content {Url|url}`              -> native `web_fetch` (row/link menu/grouping; body falls back honestly)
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
import { CORDIS_MCP_TOOL_NAMES } from '../../shared/constants.js';
import { getActiveBridgeRuntime } from '../bridge-host.js';
import { AGY_WIRE_ARG, AGY_WIRE_TOOL } from '../../shared/agy-tools.js';
const BASE_UNWRAP_TOOL_SET = new Set([
    ...CORDIS_MCP_TOOL_NAMES,
    'present',
]);
function defaultAllowedMcpTools() {
    return getActiveBridgeRuntime()?.getUnwrapToolNames() ?? BASE_UNWRAP_TOOL_SET;
}
const MCP_PREFIX_PATTERNS = [
    /^mcp__dsh__([a-z0-9_]+)$/i,
    /^mcp_dsh_([a-z0-9_]+)$/i,
    /^dsh::([a-z0-9_]+)$/i,
    /^dsh\/([a-z0-9_]+)$/i,
    /^dsh__([a-z0-9_]+)$/i,
];
function asRecord(val) {
    return val && typeof val === 'object' && !Array.isArray(val) ? val : undefined;
}
/** The ACP raw arguments, copied so callers cannot mutate the recorded state. */
function rawArgs(call) {
    const raw = asRecord(call.rawInput);
    return raw ? { ...raw } : {};
}
/** A non-empty string argument; an empty or blank value counts as absent. */
function argString(raw, key) {
    const value = raw?.[key];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
/** First non-empty string across a list of candidate argument keys. */
function firstArgString(raw, keys) {
    for (const key of keys) {
        const value = argString(raw, key);
        if (value !== undefined)
            return value;
    }
    return undefined;
}
/** A string argument where `''` is meaningful (file bodies, replacement text). */
function argText(raw, key) {
    const value = raw?.[key];
    return typeof value === 'string' ? value : undefined;
}
function normalizeLocalPath(raw) {
    if (!raw)
        return undefined;
    const trimmed = raw.trim();
    if (!trimmed)
        return undefined;
    if (trimmed.startsWith('file://')) {
        try {
            return decodeURIComponent(new URL(trimmed).pathname);
        }
        catch {
            return trimmed.slice('file://'.length);
        }
    }
    return trimmed;
}
function firstCommandLine(command) {
    return command.split(/\r?\n/u, 1)[0]?.trim() || command;
}
function stringList(value) {
    if (!Array.isArray(value))
        return undefined;
    const out = value
        .filter((item) => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
    return out.length > 0 ? out : undefined;
}
/**
 * Unwraps an MCP-namespaced DSH tool name (e.g. `mcp_dsh_present`) back to its
 * real native name. Identity comes from the ACP tool name alone; `title` is
 * ignored display text. The parameter stays for signature compatibility.
 */
export function unwrapMcpToolName(rawName, title, allowedSet = defaultAllowedMcpTools()) {
    void title;
    const raw = typeof rawName === 'string' ? rawName.trim() : '';
    if (!raw)
        return undefined;
    if (allowedSet.has(raw))
        return raw;
    for (const pattern of MCP_PREFIX_PATTERNS) {
        const match = pattern.exec(raw);
        if (match?.[1] && allowedSet.has(match[1]))
            return match[1];
    }
    return undefined;
}
const WIRE = AGY_WIRE_TOOL;
const ARG = AGY_WIRE_ARG;
const NATIVE_RECIPES = [
    {
        wireName: WIRE.write,
        nativeName: 'write',
        build: (call) => {
            const raw = asRecord(call.rawInput);
            const filePath = normalizeLocalPath(argString(raw, ARG.write.path));
            const content = argText(raw, ARG.write.content);
            return filePath !== undefined && content !== undefined
                ? { file_path: filePath, content }
                : undefined;
        },
    },
    {
        wireName: WIRE.edit,
        nativeName: 'edit',
        build: (call) => {
            const raw = asRecord(call.rawInput);
            const filePath = normalizeLocalPath(argString(raw, ARG.edit.path));
            const oldString = argText(raw, ARG.edit.target);
            const newString = argText(raw, ARG.edit.replacement);
            return filePath !== undefined && oldString !== undefined && newString !== undefined
                ? { file_path: filePath, old_string: oldString, new_string: newString }
                : undefined;
        },
    },
    {
        wireName: WIRE.command,
        nativeName: 'bash',
        build: (call) => {
            const raw = asRecord(call.rawInput);
            const command = argString(raw, ARG.command.commandLine);
            if (command === undefined)
                return undefined;
            // DSH `shellCall` treats omitted `description` as a persistent shell,
            // which causes `terminalCardModel` to return null after settlement.
            // Derive a truthful description strictly from wire args (never `title`).
            const description = firstArgString(raw, [ARG.command.description, 'description']) ?? firstCommandLine(command);
            const workdir = normalizeLocalPath(firstArgString(raw, [ARG.command.cwd, 'cwd', 'workdir']));
            return {
                command,
                description,
                ...(workdir !== undefined ? { workdir } : {}),
            };
        },
    },
    {
        wireName: WIRE.read,
        nativeName: 'read',
        build: (call) => {
            const raw = asRecord(call.rawInput);
            const filePath = normalizeLocalPath(firstArgString(raw, [ARG.read.path, 'path', 'file_path']));
            return filePath === undefined ? undefined : { file_path: filePath };
        },
    },
    {
        wireName: WIRE.grep,
        nativeName: 'grep',
        build: (call) => {
            const raw = asRecord(call.rawInput);
            const pattern = firstArgString(raw, [ARG.grep.query, ARG.grep.pattern, 'query', 'pattern']);
            if (pattern === undefined)
                return undefined;
            const path = normalizeLocalPath(firstArgString(raw, [ARG.grep.searchPath, ARG.grep.path, 'path']));
            return path === undefined ? { pattern } : { pattern, path };
        },
    },
    {
        wireName: WIRE.glob,
        nativeName: 'glob',
        build: (call) => {
            const raw = asRecord(call.rawInput);
            const pattern = firstArgString(raw, [ARG.glob.pattern, 'pattern']);
            if (pattern === undefined)
                return undefined;
            const path = normalizeLocalPath(firstArgString(raw, [ARG.glob.searchDirectory, ARG.glob.path, 'path']));
            return path === undefined ? { pattern } : { pattern, path };
        },
    },
    {
        wireName: WIRE.webSearch,
        nativeName: 'web_search',
        build: (call) => {
            const raw = asRecord(call.rawInput);
            const queries = stringList(raw?.[ARG.webSearch.queries]);
            if (queries !== undefined)
                return { queries };
            const query = firstArgString(raw, [ARG.webSearch.query, ARG.webSearch.queryPascal]);
            return query === undefined ? undefined : { queries: [query] };
        },
    },
    {
        wireName: WIRE.webFetch,
        nativeName: 'web_fetch',
        build: (call) => {
            const raw = asRecord(call.rawInput);
            const url = firstArgString(raw, [ARG.webFetch.url, ARG.webFetch.urlLower]);
            return url === undefined ? undefined : { url };
        },
    },
];
const GENERIC_ENTRY = { display: 'generic', args: rawArgs };
const OWN_ENTRY = { display: 'own', args: rawArgs };
const REGISTRY = new Map([
    ...NATIVE_RECIPES.map((recipe) => [
        recipe.wireName,
        {
            display: 'native',
            nativeName: recipe.nativeName,
            args: (call) => recipe.build(call) ?? rawArgs(call),
        },
    ]),
    // Kept under its exact wire key: the wire has no child session, report, or wait.
    [WIRE.subagent, OWN_ENTRY],
]);
/**
 * Name-level lookup. Unregistered names keep their own spelling under the
 * generic entry; nothing is prefixed or reshaped.
 */
export function toolEntryOf(wireName) {
    const name = typeof wireName === 'string' ? wireName.trim() : '';
    return (name ? REGISTRY.get(name) : undefined) ?? GENERIC_ENTRY;
}
/**
 * Resolves one call to the identity the journal writes: MCP-bridged DSH tools
 * keep their native name and args, a measured AGY name claims its native card
 * only with a complete measured argument shape, and every other call keeps its
 * ACP name with its raw arguments.
 *
 * A nameless call falls back to the generic `acp_other` name.
 */
export function resolveAgyToolIdentity(call, allowedMcpTools) {
    const wireName = typeof call.name === 'string' ? call.name.trim() : '';
    const mcpName = unwrapMcpToolName(wireName, undefined, allowedMcpTools ?? defaultAllowedMcpTools());
    if (mcpName !== undefined) {
        return { display: 'native', name: mcpName, nativeName: mcpName, args: rawArgs(call) };
    }
    const recipe = NATIVE_RECIPES.find((candidate) => candidate.wireName === wireName);
    if (recipe !== undefined) {
        const nativeArgs = recipe.build(call);
        return nativeArgs !== undefined
            ? { display: 'native', name: recipe.nativeName, nativeName: recipe.nativeName, args: nativeArgs }
            : { display: 'generic', name: wireName, args: rawArgs(call) };
    }
    const entry = toolEntryOf(wireName);
    return { display: entry.display, name: wireName || 'acp_other', args: entry.args(call) };
}
/** The only consumption key ACP's `run_command` result carries (WIRE-FACTS W-7). */
const EXIT_CODE_KEY = 'exit_code';
/** The measured file-path keys (W-6) belong to these three wire tools only. */
const FILE_WIRE_NAMES = new Set([WIRE.write, WIRE.edit, WIRE.read]);
/** The file path the measured `Path` argument carries, for the three file tools. */
function measuredArgPath(call) {
    const wireName = typeof call.name === 'string' ? call.name.trim() : '';
    if (!FILE_WIRE_NAMES.has(wireName))
        return undefined;
    return normalizeLocalPath(firstArgString(asRecord(call.rawInput), [ARG.write.path, 'path', 'file_path']));
}
/** The file ACP itself pointed at: a diff item, a declared location, or a measured `Path`. */
function extractCallPath(call) {
    for (const item of call.content ?? []) {
        if (item?.type !== 'diff')
            continue;
        const path = normalizeLocalPath(item.path);
        if (path !== undefined)
            return path;
    }
    for (const location of call.locations ?? []) {
        const path = normalizeLocalPath(location?.path);
        if (path !== undefined)
            return path;
    }
    return measuredArgPath(call);
}
/** The diff hunks ACP supplied, in order; only complete items are kept. */
function callDiffs(call) {
    const diffs = [];
    for (const item of call.content ?? []) {
        if (item?.type !== 'diff')
            continue;
        const path = normalizeLocalPath(item.path);
        if (path === undefined || typeof item.newText !== 'string')
            continue;
        diffs.push({ path, oldText: item.oldText ?? null, newText: item.newText });
    }
    return diffs;
}
function extractExitCode(rawOutput) {
    const value = asRecord(rawOutput)?.[EXIT_CODE_KEY];
    return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}
/**
 * Enriches recorded presentation meta with the keys native DSH cards read
 * (`path`, `cwd`, `diffs`, `exitCode`) using only facts this call carried: a
 * declared diff/location path, the caller's own `cwd`, ACP diff items, and the
 * `exit_code` of a command result. Every other key passes through untouched, and
 * an absent fact stays absent rather than being invented.
 */
export function buildAgyToolMeta(call, baseMeta) {
    const base = baseMeta;
    const path = extractCallPath(call);
    const cwd = typeof base.cwd === 'string' && base.cwd.trim() ? base.cwd : undefined;
    const diffs = callDiffs(call);
    const exitCode = extractExitCode(call.rawOutput);
    return {
        ...base,
        ...(path !== undefined ? { path } : {}),
        ...(cwd !== undefined ? { cwd } : {}),
        ...(diffs.length > 0 ? { diffs } : {}),
        ...(exitCode !== undefined ? { exitCode } : {}),
    };
}
//# sourceMappingURL=tool-identity.js.map