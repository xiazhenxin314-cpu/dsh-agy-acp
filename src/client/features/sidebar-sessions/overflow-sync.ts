/** Keeps sidebar workspace overflow buttons (`overflow:<workspaceId>`) hidden when 0 matching-engine sessions are collapsed. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { PLUGIN_ID } from '../../../shared/constants.js'
import type { EngineStore } from '../engine-toggle/store.js'

const OVERFLOW_STYLE_ID = `${PLUGIN_ID}/sidebar-overflow.css`

function escapeAttr(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value)
  return value.replace(/["\\]/g, '\\$&')
}

function isSessionRendered(sessionId: string): boolean {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return false
  return document.querySelector(`[data-row-key="session:${escapeAttr(sessionId)}"]`) !== null
}

function shouldHideOverflow(
  sessionIds: readonly string[],
  byId: Readonly<Record<string, { readonly blank?: boolean } | undefined>>,
  archived: ReadonlySet<string>,
  engine: ReturnType<EngineStore['getSnapshot']>,
  canQueryDom: boolean,
): boolean {
  const isAgyMode = engine.family === 'agy-acp'
  const matchingIds: string[] = []
  for (const id of sessionIds) {
    const row = byId[id]
    if (!row || row.blank || archived.has(id)) continue
    const isAgySession = engine.agySessionIds.has(String(id))
      || (engine.sessionId === id && engine.runtime?.locked === true && engine.runtime.family === 'agy-acp')
    if ((isAgyMode && isAgySession) || (!isAgyMode && !isAgySession)) {
      matchingIds.push(id)
    }
  }
  if (matchingIds.length === 0) return true
  if (!canQueryDom) return false
  return matchingIds.every(isSessionRendered)
}

export function installSidebarOverflowSync(ctx: Context, engine: EngineStore) {
  ctx.inject(['workspaces', 'sessions'], scope => {
    scope.effect(() => {
      if (typeof document === 'undefined') return () => {}
      const workspaces = scope.workspaces as {
        list?: { getSnapshot: () => { items: readonly { workspaceId: string; sessionIds: readonly string[] }[]; archivedSessionIds?: readonly string[] }; subscribe?: (fn: () => void) => () => void }
      }
      const sessions = scope.sessions as {
        list?: { getSnapshot: () => { byId: Readonly<Record<string, { readonly blank?: boolean } | undefined>> }; subscribe?: (fn: () => void) => () => void }
      }
      const style = document.createElement('style')
      style.setAttribute('data-plugin-css', OVERFLOW_STYLE_ID)
      style.textContent = ''
      document.head.append(style)

      const canQueryDom = typeof document.querySelector === 'function'
      let disposed = false
      let scheduled: ReturnType<typeof setTimeout> | undefined

      const sync = () => {
        if (disposed) return
        const snap = engine.getSnapshot()
        if (snap.status?.filterSidebarByEngine === false) {
          if (style.textContent !== '') style.textContent = ''
          return
        }
        const wsSnap = workspaces.list?.getSnapshot?.()
        const sessSnap = sessions.list?.getSnapshot?.()
        if (!wsSnap || !sessSnap) return

        const archived = new Set<string>(wsSnap.archivedSessionIds ?? [])
        const accounted = new Set<string>()
        const rules: string[] = []

        for (const ws of wsSnap.items) {
          for (const id of ws.sessionIds) accounted.add(id)
          if (shouldHideOverflow(ws.sessionIds, sessSnap.byId, archived, snap, canQueryDom)) {
            rules.push(`[data-row-key="overflow:${escapeAttr(ws.workspaceId)}"] { display: none !important; }`)
          }
        }

        const ungroupedIds = Object.keys(sessSnap.byId).filter(id => !accounted.has(id))
        if (shouldHideOverflow(ungroupedIds, sessSnap.byId, archived, snap, canQueryDom)) {
          rules.push('[data-row-key="overflow:"] { display: none !important; }')
          rules.push('[data-row-key="overflow:ungrouped"] { display: none !important; }')
        }

        const nextCss = rules.join('\n')
        if (style.textContent !== nextCss) style.textContent = nextCss
      }

      const schedule = () => {
        if (disposed) return
        sync()
        if (scheduled === undefined) {
          scheduled = setTimeout(() => {
            scheduled = undefined
            sync()
          }, 0)
        }
      }

      const unsubEngine = engine.subscribe(schedule)
      const unsubWs = workspaces.list?.subscribe?.(schedule)
      const unsubSess = sessions.list?.subscribe?.(schedule)
      let observer: MutationObserver | undefined
      if (typeof MutationObserver === 'function' && document.body) {
        observer = new MutationObserver(schedule)
        observer.observe(document.body, { childList: true, subtree: true })
      }
      sync()

      return () => {
        disposed = true
        if (scheduled !== undefined) clearTimeout(scheduled)
        unsubEngine()
        unsubWs?.()
        unsubSess?.()
        observer?.disconnect()
        style.remove()
      }
    }, 'agy-acp: sidebar overflow sync')
  })
}
