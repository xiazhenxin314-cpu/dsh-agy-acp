import type { Context } from '@deepseek-ai/cordis'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { ReactNode } from 'react'
import { PLUGIN_ID } from '../../../shared/constants.js'
import { EngineToggleBar } from '../../features/engine-toggle/EngineToggleBar.js'
import { mainSessionId } from '../../features/engine-toggle/session.js'
import type { EngineStore } from '../../features/engine-toggle/store.js'
import type { ThemeController } from '../../features/theme-engine/controller.js'
import { LOCALE_NS } from '../../messages.js'

type Runtime = PropsRuntime<'sidebar.session.action'>
type Props = Omit<Runtime, 'useSessions' | 'useDocumentPortal'> & Partial<Pick<Runtime, 'useSessions' | 'useDocumentPortal'>>
  & PropsLocale<typeof LOCALE_NS> & { children: ReactNode }

export function registerSidebarSlot(ctx: Context, engine: EngineStore, themes: ThemeController) {
  function WithSession({ useSessions, ...props }: Pick<Props, 'useDocumentPortal' | 'wide' | 't'> & Pick<Runtime, 'useSessions'>) {
    const sessionId = useSessions(mainSessionId)
    return <EngineToggleBar engine={engine} themes={themes} sessionId={sessionId} {...props} />
  }
  function SidebarAction({ children, useSessions, useDocumentPortal, wide, t }: Props) {
    return <div className="agy-acp-engine-slot">
      <div className="agy-acp-engine-owner" data-wide={wide}>{children}</div>
      {useSessions ? <WithSession {...{ useSessions, useDocumentPortal, wide, t }} />
        : <EngineToggleBar engine={engine} themes={themes} {...{ useDocumentPortal, wide, t }} />}
    </div>
  }

  ctx.slots.inject('sidebar.session.action', () => ctx.slots.register({
    name: 'sidebar.session.action', id: `${PLUGIN_ID}/engine`, order: -100, locale: LOCALE_NS,
  }, SidebarAction))
}
