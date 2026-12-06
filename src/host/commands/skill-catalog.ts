/**
 * AGY skill-catalog isolation: an AGY session sees only Antigravity's native
 * commands/skills (`available_commands_update`), never `~/.dsh/skills`.
 *
 * Family membership comes from `AcpSessionStore.stateOf` for live agents and
 * from the durable engine row for cold ones; the process-global last-observed
 * command list is only a pre-link preview for the session's own mapping.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AgyProcessPool } from '../acp/process-pool.js'
import type { AcpSessionStore } from '../acp/session-store.js'
import { getOptionalService } from '../service-lookup.js'
import {
  isAgentOnAgy,
  mapAgyCommandsToSkillEntries,
  readDurableEngine,
  resolveSessionCommands,
  type SessionSkillCatalogLike,
  type SkillListEntry,
} from './command-helpers.js'

export interface SkillCatalogIsolationDeps {
  readonly ctx: Context
  readonly pool: AgyProcessPool
  readonly sessionStore: AcpSessionStore
  /** Sessions the runtime projection saw as AGY; observation only, never authoritative. */
  readonly observedAgySessions: ReadonlySet<string>
}

/** Live agent for a session id, from either the command bridge or the host registry. */
function liveAgent(ctx: Context, sessionId: string): Agent | undefined {
  return getOptionalService<{ get?(id: unknown): Agent | undefined }>(ctx, 'agents')?.get?.(sessionId)
}

let warnedUnreadyEngine = false

function warnUnreadyEngine(deps: SkillCatalogIsolationDeps): void {
  if (warnedUnreadyEngine) return
  warnedUnreadyEngine = true
  try {
    deps.ctx.logger.warn('dsh-agy-acp: engine state was not ready; using the projection hint for skill isolation')
  } catch {
    // A logging failure must not change the catalog decision.
  }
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
export function isAgySessionId(deps: SkillCatalogIsolationDeps, sessionId: string): boolean {
  if (!deps.sessionStore.engineReady) {
    warnUnreadyEngine(deps)
    return deps.observedAgySessions.has(sessionId)
  }
  const live = liveAgent(deps.ctx, sessionId)
  if (live) return isAgentOnAgy(live, deps.sessionStore)
  const durable = readDurableEngine(deps.sessionStore, sessionId)
  if (durable) return durable.family === 'agy-acp'
  return deps.observedAgySessions.has(sessionId)
}

async function agySkillEntries(
  deps: SkillCatalogIsolationDeps,
  sessionId: string,
  signal: AbortSignal,
): Promise<SkillListEntry[]> {
  const { pool, sessionStore } = deps
  let commands = resolveSessionCommands(pool, sessionStore, sessionId)
  if (commands.length === 0) {
    try {
      const info = await pool.probeBinary()
      if (info.installed) {
        await pool.discoverModels(process.cwd(), signal)
        commands = resolveSessionCommands(pool, sessionStore, sessionId)
      }
    } catch {
      // Return empty AGY skills rather than leaking ~/.dsh/skills.
    }
  }
  return mapAgyCommandsToSkillEntries(commands)
}

/**
 * Wraps `ctx.sessionSkillCatalog.list` so AGY sessions are answered from the
 * native AGY command list and every other session delegates untouched.
 * Returns the disposer, or undefined when the catalog service is unavailable.
 */
export function installAgySkillCatalogIsolation(
  deps: SkillCatalogIsolationDeps,
): (() => void) | undefined {
  const { ctx } = deps
  const inject = (ctx as {
    inject?: (names: string[], fn: (scopedCtx: Context) => void) => { dispose?: () => void }
  }).inject
  if (typeof inject !== 'function') return undefined
  let disposeWrapper: (() => void) | undefined
  const scope = inject.call(ctx, ['sessionSkillCatalog'], (scopedCtx: Context) => {
    const catalog = getOptionalService<SessionSkillCatalogLike>(scopedCtx, 'sessionSkillCatalog')
    if (!catalog || typeof catalog.list !== 'function') return
    const originalList = catalog.list
    const wrappedList = async function (
      this: unknown,
      request: { readonly sessionId: string },
      signal: AbortSignal,
    ): Promise<{ readonly skills: readonly SkillListEntry[] }> {
      const sessionId = typeof request?.sessionId === 'string' ? request.sessionId : ''
      if (sessionId && isAgySessionId(deps, sessionId)) {
        return { skills: await agySkillEntries(deps, sessionId, signal) }
      }
      return originalList.call(this, request, signal)
    }
    catalog.list = wrappedList as typeof catalog.list
    const restore = (): void => {
      if (catalog.list === wrappedList) catalog.list = originalList
    }
    scopedCtx.effect(() => () => restore(), 'dsh-agy-acp: sessionSkillCatalog wrapper')
    disposeWrapper = restore
  })
  return () => {
    disposeWrapper?.()
    try {
      scope?.dispose?.()
    } catch {
      // ignore
    }
  }
}
