import type { Session } from '@deepseek-ai/dsh-session';
export interface PluginRecordView {
    readonly type: string;
    readonly data: unknown;
}
export type AppendPluginRecordFn = (session: Session, type: `plugin:${string}`, data: unknown) => unknown;
export type PluginRecordOfFn = (event: unknown) => PluginRecordView | undefined;
/** The record functions a runtime may expose from either package. */
export interface SessionRecordModule {
    readonly appendPluginRecord?: AppendPluginRecordFn;
    readonly pluginRecordOf?: PluginRecordOfFn;
    /** The Session class this module evaluates, when it exports one. */
    readonly Session?: unknown;
}
/**
 * Choose the module that owns plugin records: the store when it exports the
 * pair, otherwise the session package. A store that cannot be imported — every
 * tree that predates the move — leaves the session package untouched.
 * @param sessionModule - this runtime's `@deepseek-ai/dsh-session` namespace.
 * @param loadStore - importer for `@deepseek-ai/dsh-session-store`, injectable for tests.
 * @returns the module to prefer, never a mix of two implementations.
 */
export declare function resolveSessionRecordModule(sessionModule: SessionRecordModule, loadStore: () => Promise<SessionRecordModule>): Promise<SessionRecordModule>;
/**
 * Bind both accessors to resolved candidate modules, so the class check, the
 * missing-runtime error and the manual record fallback stay testable without a
 * live DSH.
 * @param preferred - the store module when it was importable.
 * @param fallback - the session package module, always available.
 * @returns the append and read accessors this plugin uses.
 */
export declare function createRecordAccess(preferred: SessionRecordModule, fallback?: SessionRecordModule): {
    readonly appendPluginRecord: AppendPluginRecordFn;
    readonly pluginRecordOf: PluginRecordOfFn;
};
export declare const appendPluginRecord: AppendPluginRecordFn;
export declare const pluginRecordOf: PluginRecordOfFn;
