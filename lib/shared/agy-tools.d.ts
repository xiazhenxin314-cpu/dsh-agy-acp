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
export declare const AGY_WIRE_TOOL: {
    readonly write: "write_file";
    readonly edit: "edit_file";
    readonly read: "read_file";
    readonly command: "run_command";
    readonly grep: "grep_search";
    readonly glob: "find_by_name";
    readonly webSearch: "search_web";
    readonly webFetch: "read_url_content";
    readonly subagent: "invoke_subagent";
};
/** Role of an AGY wire tool: one of `keys(AGY_WIRE_TOOL)`. */
export type AgyWireTool = keyof typeof AGY_WIRE_TOOL;
/** Raw argument keys each wire tool carries (measured, never synthesised). */
export declare const AGY_WIRE_ARG: {
    readonly write: {
        readonly path: "Path";
        readonly content: "Content";
    };
    readonly edit: {
        readonly path: "Path";
        readonly target: "Target";
        readonly replacement: "Replacement";
    };
    readonly read: {
        readonly path: "Path";
    };
    readonly command: {
        readonly commandLine: "CommandLine";
        readonly description: "Description";
        readonly cwd: "Cwd";
    };
    readonly grep: {
        readonly query: "Query";
        readonly pattern: "Pattern";
        readonly searchPath: "SearchPath";
        readonly path: "Path";
    };
    readonly glob: {
        readonly pattern: "Pattern";
        readonly searchDirectory: "SearchDirectory";
        readonly path: "Path";
    };
    readonly webSearch: {
        readonly query: "query";
        readonly queryPascal: "Query";
        readonly queries: "queries";
    };
    readonly webFetch: {
        readonly url: "Url";
        readonly urlLower: "url";
    };
    readonly subagent: {
        readonly prompt: "Prompt";
        readonly role: "Role";
        readonly typeName: "TypeName";
    };
};
/**
 * Which card expression a wire tool may honestly claim: a native DSH toolview
 * (`native`), the plugin's own card while keeping the exact wire name (`own`),
 * or the generic tool card under the untouched wire name (`generic`).
 */
export type AgyToolDisplay = 'native' | 'own' | 'generic';
/** Role text of an `invoke_subagent` call, or undefined when ACP supplied none. */
export declare function agySubagentRole(args: unknown): string | undefined;
/** Subtask prompt of an `invoke_subagent` call, or undefined when ACP supplied none. */
export declare function agySubagentPrompt(args: unknown): string | undefined;
/** Subagent type of an `invoke_subagent` call, or undefined when ACP supplied none. */
export declare function agySubagentTypeName(args: unknown): string | undefined;
