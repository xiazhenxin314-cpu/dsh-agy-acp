/**
 * Keeps sidebar workspace overflow buttons (`overflow:<workspaceId>`) hidden when
 * 0 matching-engine sessions are collapsed.
 *
 * Performance contract:
 * - Never runs synchronously inside MutationObserver callbacks; coalesces bursts
 *   into a single scheduled pass.
 * - Builds one `Set<string>` from a single `querySelectorAll('[data-row-key^="session:"]')`
 *   scan per pass instead of O(N) individual `document.querySelector` calls.
 * - Observes only the renderer's `[data-slot="sidebar"]` anchor, and installs no
 *   observer at all while that anchor is absent: there is no document-wide fallback.
 *
 * @module client/features/sidebar-sessions/overflow-sync
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { AGY_PROVIDER_ID, PLUGIN_ID } from '../../../shared/constants.js'
import type { EngineStore } from '../engine-toggle/store.js'
import { sessionEngineFamily } from '../engine-toggle/view.js'

const OVERFLOW_STYLE_ID = `${PLUGIN_ID}/sidebar-overflow.css`
const SESSION_KEY_PREFIX = 'session:'
const SYNC_COALESCE_MS = 32

function escapeAttr(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value)
  return value.replace(/["\\]/g, '\\$&')
}

function collectRenderedSessionIds(): Set<string> | null {
  if (typeof document === 'undefined') return null
  if (typeof document.querySelectorAll === 'function') {
    const nodes = document.querySelectorAll('[data-row-key^="session:"]')
    const rendered = new Set<string>()
    for (let i = 0; i < nodes.length; i++) {
      const key = nodes[i]?.getAttribute('data-row-key')
      if (key && key.startsWith(SESSION_KEY_PREFIX)) {
        rendered.add(key.slice(SESSION_KEY_PREFIX.length))
      }
    }
    return rendered
  }
  return null
}

function isSessionRenderedFallback(sessionId: string): boolean {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return false
  return document.querySelector(`[data-row-key="session:${escapeAttr(sessionId)}"]`) !== null
}

function shouldHideOverflow(
  sessionIds: readonly string[],
  list: NonNullable<ReturnType<EngineStore['getSnapshot']>['sessionList']>,
  archived: ReadonlySet<string>,
  engine: ReturnType<EngineStore['getSnapshot']>,
  renderedSet: Set<string> | null,
  canQueryDom: boolean,
): boolean {
  const isAgyMode = engine.family === 'agy-acp'
  const matchingIds: string[] = []
  for (const id of sessionIds) {
    const row = list.byId[id as keyof typeof list.byId]
    if (!row || row.blank || archived.has(id)) continue
    // Same authoritative view the row badge renders, so a row can never be
    // filtered by one source while its icon shows the other.
    const isAgySession = sessionEngineFamily(engine, id, list) === AGY_PROVIDER_ID
    if ((isAgyMode && isAgySession) || (!isAgyMode && !isAgySession)) {
      matchingIds.push(id)
    }
  }
  if (matchingIds.length === 0) return true
  if (!canQueryDom) return false
  if (renderedSet) {
    return matchingIds.every((id) => renderedSet.has(id))
  }
  return matchingIds.every(isSessionRenderedFallback)
}

/** The renderer emits `[data-slot="sidebar"]` for the sidebar slot itself. */
function resolveSidebarObserveRoot(): Element | null {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return null
  return document.querySelector('[data-slot="sidebar"]')
}

function mutationsTouchSidebarRows(records: readonly MutationRecord[]): boolean {
  for (let i = 0; i < records.length; i++) {
    const rec = records[i]
    if (!rec) continue
    const target = rec.target as Element | null
    if (target?.getAttribute?.('data-row-key') || target?.closest?.('[data-row-key]')) return true
    for (let j = 0; j < rec.addedNodes.length; j++) {
      const node = rec.addedNodes[j] as Element | null
      if (node?.nodeType === 1 && (node.getAttribute?.('data-row-key') || node.querySelector?.('[data-row-key]'))) {
        return true
      }
    }
    for (let j = 0; j < rec.removedNodes.length; j++) {
      const node = rec.removedNodes[j] as Element | null
      if (node?.nodeType === 1 && (node.getAttribute?.('data-row-key') || node.querySelector?.('[data-row-key]'))) {
        return true
      }
    }
  }
  return false
}

export function installSidebarOverflowSync(ctx: Context, engine: EngineStore) {
  ctx.inject(['workspaces', 'sessions'], scope => {
    scope.effect(() => {
      if (typeof document === 'undefined') return () => {}
      const workspaces = scope.workspaces as {
        list?: {
          getSnapshot: () => {
            items: readonly { workspaceId: string; sessionIds: readonly string[] }[]
            archivedSessionIds?: readonly string[]
          }
          subscribe?: (fn: () => void) => () => void
        }
      }
      const sessions = scope.sessions
      const style = document.createElement('style')
      style.setAttribute('data-plugin-css', OVERFLOW_STYLE_ID)
      style.textContent = ''
      document.head.append(style)

      const canQueryDom = typeof document.querySelector === 'function' || typeof document.querySelectorAll === 'function'
      let disposed = false
      let scheduled: ReturnType<typeof setTimeout> | undefined
      let microtaskScheduled = false
      let observer: MutationObserver | undefined
      let observedRoot: Element | null = null
      /** Attach to the sidebar anchor once it exists; rebind if the sidebar node detaches. */
      const ensureObserver = () => {
        if (typeof MutationObserver !== 'function') return
        if (observer !== undefined && observedRoot && observedRoot.isConnected !== false) return
        if (observer !== undefined) {
          observer.disconnect()
          observer = undefined
          observedRoot = null
        }
        const root = resolveSidebarObserveRoot()
        if (!root || root.isConnected === false) return
        observer = new MutationObserver((records) => {
          if (mutationsTouchSidebarRows(records)) scheduleCoalesced()
        })
        observer.observe(root, { childList: true, subtree: true })
        observedRoot = root
      }

      const sync = () => {
        if (disposed) return
        // The sidebar anchor may mount or remount after this effect runs; recheck here
        // instead of falling back to a document-wide observer.
        ensureObserver()
        const snap = engine.getSnapshot()
        if (snap.status?.filterSidebarByEngine !== true) {
          if (style.textContent !== '') style.textContent = ''
          return
        }
        const wsSnap = workspaces.list?.getSnapshot?.()
        const sessSnap = sessions.list?.getSnapshot?.()
        if (!wsSnap || !sessSnap) return

        const renderedSet = collectRenderedSessionIds()
        const archived = new Set<string>(wsSnap.archivedSessionIds ?? [])
        const accounted = new Set<string>()
        const rules: string[] = []

        for (const ws of wsSnap.items) {
          for (const id of ws.sessionIds) accounted.add(id)
          if (shouldHideOverflow(ws.sessionIds, sessSnap, archived, snap, renderedSet, canQueryDom)) {
            rules.push(`[data-row-key="overflow:${escapeAttr(ws.workspaceId)}"] { display: none !important; }`)
          }
        }

        const ungroupedIds = Object.keys(sessSnap.byId).filter(id => !accounted.has(id))
        if (shouldHideOverflow(ungroupedIds, sessSnap, archived, snap, renderedSet, canQueryDom)) {
          rules.push('[data-row-key="overflow:"] { display: none !important; }')
          rules.push('[data-row-key="overflow:ungrouped"] { display: none !important; }')
        }

        const nextCss = rules.join('\n')
        if (style.textContent !== nextCss) style.textContent = nextCss
      }

      const scheduleCoalesced = () => {
        if (disposed || scheduled !== undefined || microtaskScheduled) return
        scheduled = setTimeout(() => {
          scheduled = undefined
          sync()
        }, SYNC_COALESCE_MS)
      }

      const onStoreChange = () => {
        if (disposed || microtaskScheduled) return
        microtaskScheduled = true
        Promise.resolve().then(() => {
          microtaskScheduled = false
          if (disposed) return
          if (scheduled !== undefined) {
            clearTimeout(scheduled)
            scheduled = undefined
          }
          sync()
        })
      }

      // EngineStore already publishes list updates; coalesce bursts into one pass.
      const unsubEngine = engine.subscribe(onStoreChange)
      const unsubWs = workspaces.list?.subscribe?.(onStoreChange)

      sync()

      return () => {
        disposed = true
        microtaskScheduled = false
        if (scheduled !== undefined) clearTimeout(scheduled)
        unsubEngine()
        unsubWs?.()
        observer?.disconnect()
        observer = undefined
        observedRoot = null
        style.remove()
      }
    }, 'agy-acp: sidebar overflow sync')
  })
}
