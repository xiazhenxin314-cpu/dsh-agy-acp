/**
 * Thin slot adapter for the right-sidebar Swarm Workbench tab.
*
* @module client/slots/sidebar-right/register
*/
import type { ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { EngineStore } from '../../features/engine-toggle/store.js'
import type { WorkbenchTranslate } from '../../features/workbench/AgentTreeView.js'
import { isSwarmPluginEnabled } from '../../features/workbench/WorkbenchPanel.js'
import {
  WorkbenchTabBody,
  type ScopedSidebarRightContext,
  type WorkbenchTabBodyProps,
} from '../../features/workbench/WorkbenchTabBody.js'
import { LOCALE_NS } from '../../messages.js'

export const WORKBENCH_TAB_ID = 'agy-swarm-workbench'
export const WORKBENCH_TAB_KIND = 'agy-swarm-workbench'

export function registerWorkbenchRightSidebar(ctx: Context, engine: EngineStore): void {
  const translate: WorkbenchTranslate = typeof ctx.locale?.bind === 'function'
    ? (ctx.locale.bind(LOCALE_NS) as unknown as WorkbenchTranslate)
    : ((key: string) => key)

  ctx.inject(['sidebarRightTabs'], scope => {
    const scopedCtx = scope as ScopedSidebarRightContext

    scopedCtx.effect(() => {
      let disposeTabType: (() => void) | undefined
      const syncTabType = () => {
        const enabled = isSwarmPluginEnabled(engine.getSnapshot())
        if (enabled && !disposeTabType) {
          disposeTabType = scopedCtx.sidebarRightTabs.register({
            id: WORKBENCH_TAB_ID, kind: WORKBENCH_TAB_KIND, priority: 'extension', keepMounted: true,
            title: () => translate('workbench.tabTitle'),
            guide: [{ id: 'workbench', order: 45, title: () => translate('workbench.tabTitle'), description: () => translate('workbench.guideDesc') }],
          })
        } else if (!enabled && disposeTabType) {
          disposeTabType()
          disposeTabType = undefined
        }
      }
      const unsubscribe = engine.subscribe(syncTabType)
      syncTabType()
      return () => { unsubscribe(); disposeTabType?.(); disposeTabType = undefined }
    }, 'agy-acp: workbench tab type')

    const dynamicSlots = scopedCtx.slots as unknown as {
      inject(key: string, callback: () => () => void): () => void
      register<P>(opts: { readonly name: string; readonly key: string; readonly locale: string }, comp: (props: P) => ReactNode): () => void
    }

    scopedCtx.effect(() => dynamicSlots.inject('sidebar.right.pane.tab', () => dynamicSlots.register<WorkbenchTabBodyProps>({
      name: 'sidebar.right.pane.tab', key: WORKBENCH_TAB_ID, locale: LOCALE_NS,
    }, (props) => <WorkbenchTabBody {...props} engine={engine} />)), 'agy-acp: workbench tab body')
  })
}
