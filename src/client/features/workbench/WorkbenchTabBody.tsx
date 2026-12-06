/**
 * Workbench right-sidebar tab body and the right-sidebar service shape it registers through.
 *
 * @module client/features/workbench/WorkbenchTabBody
 */
import { useCallback } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { EngineStore } from '../engine-toggle/store.js'
import type { WorkbenchTranslate } from './AgentTreeView.js'
import { WorkbenchPanel } from './WorkbenchPanel.js'
import type { LOCALE_NS } from '../../messages.js'

export interface SidebarRightTabsServiceLike {
  register(definition: {
    readonly id: string
    readonly kind: string
    readonly priority?: 'extension' | 'builtin' | 'fallback'
    readonly keepMounted?: boolean
    readonly title: (address: string) => string
    readonly guide?: readonly {
      readonly id: string
      readonly order: number
      readonly title: () => string
      readonly description?: () => string
    }[]
  }): () => void
}

export type ScopedSidebarRightContext = Context & {
  readonly sidebarRightTabs: SidebarRightTabsServiceLike
}

export type WorkbenchTabBodyProps = {
  readonly sessionId: SessionId
  readonly useTabInfo: () => {
    readonly tab: {
      readonly visible: boolean
      readonly actions: { bindCommands(commands: { readonly refresh?: () => void }): () => void }
    }
  }
} & PropsLocale<typeof LOCALE_NS>

export function WorkbenchTabBody({
  sessionId,
  useTabInfo,
  engine,
  t,
}: WorkbenchTabBodyProps & { readonly engine: EngineStore }) {
  const { tab } = useTabInfo()
  const bindRefresh = useCallback((refresh: () => void) => tab.actions.bindCommands({ refresh }), [tab.actions])
  return <WorkbenchPanel sessionId={String(sessionId)} visible={tab.visible} engine={engine} bindRefresh={bindRefresh} t={t as WorkbenchTranslate} />
}
