/** One checked conversation root: all parsers for a conversation open share this context. */
export interface BrainConversationContext {
    readonly convId: string;
    readonly root: string;
    readonly dir: string;
    /** Directory identity captured when the context was opened; re-checked on every open. */
    readonly dirDev: number;
    readonly dirIno: number;
}
export declare function isWithinRoot(root: string, target: string): boolean;
/**
 * Resolve one conversation directory under the first configured brain root that
 * actually contains it. The returned `root`/`dir` are canonical (link-free) paths
 * and the directory identity is pinned for later descriptor containment checks.
 */
export declare function openBrainConversation(roots: readonly string[], convId: string): Promise<BrainConversationContext | null>;
/** True while ctx.dir still names the exact directory inode captured at open time. */
export declare function isConversationDirIntact(ctx: BrainConversationContext): Promise<boolean>;
export type ControlledRead = {
    readonly kind: 'ok';
    readonly buffer: Buffer;
} | {
    readonly kind: 'missing';
} | {
    readonly kind: 'forbidden';
};
/** Read bounded bytes from a descriptor verified to sit inside ctx.dir. */
export declare function readConversationBytes(ctx: BrainConversationContext, relPath: string, maxBytes: number): Promise<ControlledRead>;
export type ControlledTail = {
    readonly kind: 'ok';
    readonly text: string;
    readonly truncated: boolean;
    readonly mtimeMs: number;
} | {
    readonly kind: 'missing';
} | {
    readonly kind: 'forbidden';
};
/** Read a bounded tail from a descriptor verified to sit inside ctx.dir. */
export declare function readConversationTailBytes(ctx: BrainConversationContext, relPath: string, maxBytes: number): Promise<ControlledTail>;
