/**
 * AGY skill-catalog isolation: an AGY session sees only Antigravity's native
 * commands/skills (`available_commands_update`), never `~/.dsh/skills`.
 *
 * Family membership comes from `AcpSessionStore.stateOf` for live agents and
 * from the durable engine row for cold ones; the process-global last-observed
 * command list is only a pre-link preview for the session's own mapping.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { AgyProcessPool } from '../acp/process-pool.js';
import type { AcpSessionStore } from '../acp/session-store.js';
export interface SkillCatalogIsolationDeps {
    readonly ctx: Context;
    readonly pool: AgyProcessPool;
    readonly sessionStore: AcpSessionStore;
    /** Sessions the runtime projection saw as AGY; observation only, never authoritative. */
    readonly observedAgySessions: ReadonlySet<string>;
}
/**
 * Whether this session belongs to the AGY engine. Resolution order: unready table
 * -> live agent (`stateOf`) -> durable engine row -> observed projection hint ->
 * DSH default. The DSH default mirrors `AcpSessionStore.stateOf`: a session with
 * no row and no readable hint is a brand-new DSH session, so it keeps DSH's own
 * skills. An unready engine table answers for neither a live nor a cold session,
 * so it is checked first: the projection hint answers and the unreadable state is
 * warned about once, whichever branch would otherwise have run.
 */
export declare function isAgySessionId(deps: SkillCatalogIsolationDeps, sessionId: string): boolean;
/**
 * Wraps `ctx.sessionSkillCatalog.list` so AGY sessions return an empty DSH
 * skill catalog (served separately by `@xiaoxia/dsh-agy-acp`'s `/` source)
 * while every other session delegates untouched.
 */
export declare function installAgySkillCatalogIsolation(deps: SkillCatalogIsolationDeps): (() => void) | undefined;
