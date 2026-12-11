import type { Context } from '@deepseek-ai/cordis';
import type { Session } from '@deepseek-ai/dsh-session';
import { type EngineState } from '../gate/engine-state.js';
export interface AcpSessionRecord {
    readonly acpSessionId: string;
    readonly cwd: string;
    readonly syncedMessageCount: number;
    readonly lastSurfaceReplaceGeneration: number;
    readonly currentModel?: string;
    readonly currentEffort?: string;
    /**
     * Identity of the ACP link (one spawned `agy` process) that owned
     * {@link acpSessionId}. The live-reuse path, engine fencing and bridged
     * (isolated-HOME) links still require an exact match with the current link.
     *
     * A bare process-v4 UUID marks a native link (`randomUUID()` in the process
     * pool). Native sessions persist in the shared HOME, so for such a row the
     * driver may attempt the agent's supported `session/load` on a *new* native
     * process. A refused load falls back to a fresh session; a successful load
     * rebinds the recorded identity before the next prompt.
     *
     * Absent means the row predates domain version 3 and recorded no identity:
     * such a row is never reused, whatever the link. Fail closed.
     */
    readonly linkIdentity?: string;
}
export declare class EngineStoreUnavailable extends Error {
}
export declare class IncompatibleEngineHistory extends Error {
}
/**
 * Durable DSH sessionId -> ACP session mapping and engine row, backed by
 * `ctx.storageDomain`. `init()` fails closed when no durable domain exists, so a
 * plugin-managed store is never silently downgraded to process memory; the
 * in-memory map only serves stores a minimal host never opened.
 */
export declare class AcpSessionStore {
    private readonly memory;
    private domain;
    private table;
    private engineDomain;
    private engineTable;
    private readonly classified;
    private readonly lanes;
    private readonly changing;
    private closed;
    private openPromise;
    private readonly ctx;
    constructor(ctx: Context);
    init(targetCtx?: Context): Promise<void>;
    get(dshSessionId: string): AcpSessionRecord | undefined;
    get engineReady(): boolean;
    readEngine(id: string): EngineState | undefined;
    stateOf(session: Session): EngineState;
    private engineHistory;
    hydrateEngine(session: Session): Promise<void>;
    saveEngine(session: Session, state: EngineState): Promise<void>;
    /**
     * Run `operation` while holding the session's lane. A nested call made by an
     * operation that already holds the lane runs inline instead of queueing behind
     * the very lock it inherits, so a transition can update the mapping row inside
     * its own lane without deadlocking.
     * @param sessionId - DSH session id the lane belongs to.
     * @param operation - work that must not interleave with another lane holder.
     * @returns the operation's own result or failure.
     */
    serialize<T>(sessionId: string, operation: () => Promise<T>): Promise<T>;
    listAgyEngineIds(): string[];
    /** Drop an engine row; the log becomes the only remaining evidence. */
    deleteEngine(id: string): Promise<void>;
    isChanging(id: string): boolean;
    waitForPendingChange(id: string, signal?: AbortSignal, timeoutMs?: number): Promise<boolean>;
    mutateEngine<T>(id: string, operation: () => Promise<T>): Promise<T>;
    private requireEngineTable;
    listSessionIds(): string[];
    set(dshSessionId: string, record: AcpSessionRecord): Promise<void>;
    delete(dshSessionId: string): Promise<void>;
    close(): Promise<void>;
}
