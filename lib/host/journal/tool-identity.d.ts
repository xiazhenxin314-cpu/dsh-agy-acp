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
import { type AgyToolDisplay } from '../../shared/agy-tools.js';
export type { AgyToolDisplay };
/** One ACP tool-call content item this module reads (protocol `diff` items). */
export interface AgyToolContentLike {
    readonly type: string;
    readonly path?: string;
    readonly oldText?: string | null;
    readonly newText?: string;
}
/**
 * Structural view of one ACP tool call. `MergedAcpToolState` and the journal's
 * `AgyToolCall` both satisfy it, so either can be passed unchanged.
 */
export interface AgyToolCallLike {
    readonly name?: string;
    readonly kind?: string;
    readonly title?: string;
    readonly rawInput?: unknown;
    readonly rawOutput?: unknown;
    readonly locations?: readonly {
        readonly path: string;
        readonly line?: number;
    }[];
    readonly content?: readonly AgyToolContentLike[];
}
/**
 * Name-level view of one wire tool. `display` is what the *registered name* is
 * allowed to express; the authoritative per-call result (and its completeness
 * gate) is {@link resolveAgyToolIdentity}.
 */
export interface ToolEntry {
    readonly display: AgyToolDisplay;
    /** Native DSH tool name; present only when `display === 'native'`. */
    readonly nativeName?: string;
    /** Native-shaped args when the measured shape is complete, else the raw ACP args. */
    readonly args: (call: AgyToolCallLike) => Record<string, unknown>;
}
/**
 * One call's resolved identity: the exact name to write, the args that name
 * takes, and the card expression those args honestly support.
 */
export interface AgyToolIdentity {
    readonly display: AgyToolDisplay;
    readonly name: string;
    readonly nativeName?: string;
    readonly args: Record<string, unknown>;
}
/**
 * Unwraps an MCP-namespaced DSH tool name (e.g. `mcp_dsh_present`) back to its
 * real native name. Identity comes from the ACP tool name alone; `title` is
 * ignored display text. The parameter stays for signature compatibility.
 */
export declare function unwrapMcpToolName(rawName: string | undefined, title?: string, allowedSet?: ReadonlySet<string>): string | undefined;
/**
 * Name-level lookup. Unregistered names keep their own spelling under the
 * generic entry; nothing is prefixed or reshaped.
 */
export declare function toolEntryOf(wireName: string | undefined): ToolEntry;
/**
 * Resolves one call to the identity the journal writes: MCP-bridged DSH tools
 * keep their native name and args, a measured AGY name claims its native card
 * only with a complete measured argument shape, and every other call keeps its
 * ACP name with its raw arguments.
 *
 * A nameless call falls back to the generic `acp_other` name.
 */
export declare function resolveAgyToolIdentity(call: AgyToolCallLike, allowedMcpTools?: ReadonlySet<string>): AgyToolIdentity;
/**
 * Enriches recorded presentation meta with the keys native DSH cards read
 * (`path`, `cwd`, `diffs`, `exitCode`) using only facts this call carried: a
 * declared diff/location path, the caller's own `cwd`, ACP diff items, and the
 * `exit_code` of a command result. Every other key passes through untouched, and
 * an absent fact stays absent rather than being invented.
 */
export declare function buildAgyToolMeta(call: AgyToolCallLike, baseMeta: object): Record<string, unknown>;
