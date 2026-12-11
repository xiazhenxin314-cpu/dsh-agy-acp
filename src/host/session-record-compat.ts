/**
 * Plugin-record access across the two DSH layouts.
 *
 * 0.2.3-alpha.4 moved `appendPluginRecord` and `pluginRecordOf` out of
 * `@deepseek-ai/dsh-session` and into `@deepseek-ai/dsh-session-store`; every
 * earlier runtime exported both from the session package itself. Both positions
 * are probed at start-up and neither is assumed.
 *
 * The write is class-bound: `appendPluginRecord` reaches the record through the
 * Session class's private commit, so it only accepts a Session built by the very
 * module instance that exported it. A copy of the same version installed at a
 * second path is a different class evaluation and throws, therefore the accessor
 * adopts a candidate only when its `Session` class is the one that built the
 * session it is about to write.
 *
 * @module host/session-record-compat
 */
import * as dshSession from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'

export interface PluginRecordView {
  readonly type: string
  readonly data: unknown
}

export type AppendPluginRecordFn = (session: Session, type: `plugin:${string}`, data: unknown) => unknown
export type PluginRecordOfFn = (event: unknown) => PluginRecordView | undefined

/** The record functions a runtime may expose from either package. */
export interface SessionRecordModule {
  readonly appendPluginRecord?: AppendPluginRecordFn
  readonly pluginRecordOf?: PluginRecordOfFn
  /** The Session class this module evaluates, when it exports one. */
  readonly Session?: unknown
}

// Optional peer on purpose: a tree that never installs the store (every
// pre-alpha.4 one, including this repo's own alpha.3 devDependency line) simply
// fails this import and keeps using the session package. Installing a local
// store copy cannot substitute for the runtime's own instance — see the class
// check below — so the declaration must never be relied on as the source.
const STORE_PACKAGE = '@deepseek-ai/dsh-session-store'

function carriesRecordApi(module: SessionRecordModule): boolean {
  return typeof module.appendPluginRecord === 'function' && typeof module.pluginRecordOf === 'function'
}

/**
 * Choose the module that owns plugin records: the store when it exports the
 * pair, otherwise the session package. A store that cannot be imported — every
 * tree that predates the move — leaves the session package untouched.
 * @param sessionModule - this runtime's `@deepseek-ai/dsh-session` namespace.
 * @param loadStore - importer for `@deepseek-ai/dsh-session-store`, injectable for tests.
 * @returns the module to prefer, never a mix of two implementations.
 */
export async function resolveSessionRecordModule(
  sessionModule: SessionRecordModule,
  loadStore: () => Promise<SessionRecordModule>,
): Promise<SessionRecordModule> {
  let store: SessionRecordModule
  try {
    store = await loadStore()
  } catch {
    return sessionModule
  }
  return carriesRecordApi(store) ? store : sessionModule
}

/** Whether this module's Session class is the one that built the session. */
function acceptsSession(module: SessionRecordModule, session: unknown): boolean {
  const ctor = module.Session
  if (typeof ctor !== 'function') return false
  const built = (session as { constructor?: unknown } | null | undefined)?.constructor
  return ctor === built
}

/**
 * Bind both accessors to resolved candidate modules, so the class check, the
 * missing-runtime error and the manual record fallback stay testable without a
 * live DSH.
 * @param preferred - the store module when it was importable.
 * @param fallback - the session package module, always available.
 * @returns the append and read accessors this plugin uses.
 */
export function createRecordAccess(
  preferred: SessionRecordModule,
  fallback: SessionRecordModule = {},
): {
  readonly appendPluginRecord: AppendPluginRecordFn
  readonly pluginRecordOf: PluginRecordOfFn
} {
  const appendPluginRecord: AppendPluginRecordFn = (session, type, data) => {
    // Prefer the candidate that built this session; when neither exposes a
    // matching class fall back to the legacy module, whose behaviour is what
    // every pre-migration runtime had.
    const chosen = acceptsSession(preferred, session) ? preferred
      : acceptsSession(fallback, session) ? fallback
        : typeof fallback.appendPluginRecord === 'function' ? fallback : preferred
    if (typeof chosen.appendPluginRecord !== 'function') {
      throw new Error('DSH runtime does not expose appendPluginRecord')
    }
    return chosen.appendPluginRecord(session, type, data)
  }
  const pluginRecordOf: PluginRecordOfFn = (event) => {
    // Reading is pure: it inspects the event, never the Session class.
    const reader = preferred.pluginRecordOf ?? fallback.pluginRecordOf
    if (typeof reader === 'function') return reader(event)
    // A runtime without the reader still exposes the grammar: any event typed
    // `plugin:` is an ignorable record, so the owner can read its own writes.
    if (!event || typeof event !== 'object') return undefined
    const rec = event as { readonly type?: unknown; readonly data?: unknown }
    if (typeof rec.type === 'string' && rec.type.startsWith('plugin:')) {
      return { type: rec.type, data: rec.data }
    }
    return undefined
  }
  return { appendPluginRecord, pluginRecordOf }
}

const sessionModule = dshSession as unknown as SessionRecordModule

const resolved = await resolveSessionRecordModule(
  sessionModule,
  () => import(STORE_PACKAGE) as Promise<SessionRecordModule>,
)

const access = createRecordAccess(resolved, sessionModule)

export const appendPluginRecord = access.appendPluginRecord
export const pluginRecordOf = access.pluginRecordOf
