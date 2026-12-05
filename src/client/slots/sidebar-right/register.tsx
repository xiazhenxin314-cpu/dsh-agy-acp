/**
 * Thin slot adapter for right-sidebar Swarm Workbench tab and header launcher.
 *
 * @module client/slots/sidebar-right/register
 */
import type { ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { PLUGIN_ID } from '../../../shared/constants.js'
import type { EngineStore } from '../../features/engine-toggle/store.js'
import type { WorkbenchTranslate } from '../../features/workbench/AgentTreeView.js'
import { isSwarmPluginEnabled } from '../../features/workbench/WorkbenchPanel.js'
import {
  WorkbenchHeaderLauncher,
  WorkbenchTabBody,
  type ScopedSidebarRightContext,
  type WorkbenchHeaderActionProps,
  type WorkbenchTabBodyProps,
} from '../../features/workbench/WorkbenchLauncher.js'
import { LOCALE_NS } from '../../messages.js'

export const WORKBENCH_TAB_ID = 'agy-swarm-workbench'
export const WORKBENCH_TAB_KIND = 'agy-swarm-workbench'

export function registerWorkbenchRightSidebar(ctx: Context, engine: EngineStore): void {
  const translate: WorkbenchTranslate = typeof ctx.locale?.bind === 'function'
    ? (ctx.locale.bind(LOCALE_NS) as unknown as WorkbenchTranslate)
    : ((key: string) => key)

  const injectOptional = ctx.inject as unknown as (
    deps: readonly string[],
    callback: (scopedCtx: ScopedSidebarRightContext) => void,
  ) => () => void

  injectOptional(['sidebarRight', 'sidebarRightTabs'], (scopedCtx) => {
    const openWorkbench = (sessionId: WorkbenchHeaderActionProps['sessionId']) => {
      const sr = scopedCtx.sidebarRight
      if (sr.mounted.getSnapshot() !== sessionId && typeof sr.openTabIn === 'function') {
        sr.openTabIn(sessionId, WORKBENCH_TAB_KIND)
        return
      }
      sr.openTab(WORKBENCH_TAB_KIND)
    }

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

    scopedCtx.effect(() => scopedCtx.slots.inject('conversation.session.header.actions', () => scopedCtx.slots.register({
      name: 'conversation.session.header.actions', id: `${PLUGIN_ID}/workbench-launcher`, order: 40, locale: LOCALE_NS,
    }, (props: WorkbenchHeaderActionProps) => <WorkbenchHeaderLauncher props={props} engine={engine} onOpen={openWorkbench} />)), 'agy-acp: workbench header launcher')
  })
}
