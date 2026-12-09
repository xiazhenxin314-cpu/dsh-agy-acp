/**
 * Thin slot adapter registering AGY subagents into DSH's native top-right
 * Session panel (`conversation.session.panel.*`).
 *
 * The adapter owns everything the feature must not: the registration options
 * (addressed `id`, `order` after change requests and before shared tasks, the
 * localized `label` thunk) and the workbench action. The feature itself imports
 * no slot module, so its only inputs are the panel's owner values, the Session
 * hooks, localized copy and this action.
 *
 * A section that has nothing to show returns null; the panel then draws no
 * title for it, which is the documented list behavior.
 *
 * @module client/slots/session-panel/register
 */
import type { Context } from '@deepseek-ai/cordis'
import { useSyncExternalStore } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { LOCALE_NS } from '../../messages.js'
import {
  AgySubagentsSection,
  AgySubagentsSectionActions,
} from '../../features/session-panel/AgySubagentsSection.js'
import type { AgySubagentsInjected } from '../../features/session-panel/contract.js'
import { WORKBENCH_TAB_KIND } from '../sidebar-right/register.js'

export const AGY_SUBAGENTS_SECTION_ID = 'agy-subagents'

function workbenchAction(ctx: Context): AgySubagentsInjected {
  // These two optional host services are exposed together by ui-sidebar-right.
  const services = ctx as Context & {
    sidebarRight?: { openTabIn(sessionId: string, kind: string): void }
    sidebarRightTabs?: { get(kind: string): unknown; subscribe(listener: () => void): () => void }
  }
  const available = () => Boolean(services.sidebarRight && services.sidebarRightTabs?.get(WORKBENCH_TAB_KIND))
  const subscribe = (listener: () => void) => services.sidebarRightTabs?.subscribe(listener) ?? (() => {})
  return {
    useCanOpenWorkbench: () => useSyncExternalStore(subscribe, available, available),
    openWorkbench: (sessionId) => {
      const sidebar = services.sidebarRight
      if (!sidebar || !available()) return false
      try { sidebar.openTabIn(sessionId, WORKBENCH_TAB_KIND); return true } catch { return false }
    },
  }
}

/**
 * Register the AGY section and its title progress into the Session panel.
 * @param ctx - client root context carrying the slot registry and locale.
 */
export function registerSessionPanelSlots(ctx: Context): void {
  const t = ctx.locale.bind(LOCALE_NS)
  const workbench = workbenchAction(ctx)
  ctx.slots.inject('conversation.session.panel.section', function* () {
    yield ctx.slots.register({
      name: 'conversation.session.panel.section',
      id: AGY_SUBAGENTS_SECTION_ID,
      // After change requests (100), next to native subagents (200), before shared tasks (250).
      order: 210,
      label: () => t('panel.subagents.title'),
      locale: LOCALE_NS,
      inject: () => workbench,
    }, AgySubagentsSection)
    yield ctx.slots.register({
      name: 'conversation.session.panel.section.actions',
      key: AGY_SUBAGENTS_SECTION_ID,
      locale: LOCALE_NS,
    }, AgySubagentsSectionActions)
  })
}
