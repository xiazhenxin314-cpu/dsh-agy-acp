import type { Context } from '@deepseek-ai/cordis'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { PLUGIN_ID } from '../../../shared/constants.js'
import type { EngineStore } from '../../features/engine-toggle/store.js'
import { installSidebarOverflowSync } from '../../features/sidebar-sessions/overflow-sync.js'
import {
  SessionRowEngineHover,
  SessionRowEngineIcon,
  SessionRowEngineMarker,
} from '../../features/sidebar-sessions/SessionEngineBadge.js'
import { LOCALE_NS } from '../../messages.js'

type LeadingProps = PropsRuntime<'sidebar.session.row.leading'>
type TrailingProps = PropsRuntime<'sidebar.session.row.trailing'>
type HoverProps = PropsRuntime<'sidebar.session.row.hover'> & PropsLocale<typeof LOCALE_NS>

export function registerSidebarSessionSlots(ctx: Context, engine: EngineStore) {
  installSidebarOverflowSync(ctx, engine)

  ctx.slots.inject('sidebar.session.row.leading', () => ctx.slots.register({
    name: 'sidebar.session.row.leading',
    id: `${PLUGIN_ID}/session-engine`,
    order: 10,
  }, ({ sessionId }: LeadingProps) => (
    <SessionRowEngineIcon sessionId={sessionId} engine={engine} />
  )))

  ctx.slots.inject('sidebar.session.row.trailing', () => ctx.slots.register({
    name: 'sidebar.session.row.trailing',
    id: `${PLUGIN_ID}/session-engine-marker`,
    order: 999,
  }, ({ sessionId }: TrailingProps) => (
    <SessionRowEngineMarker sessionId={sessionId} engine={engine} />
  )))

  ctx.slots.inject('sidebar.session.row.hover', () => ctx.slots.register({
    name: 'sidebar.session.row.hover',
    id: `${PLUGIN_ID}/session-engine-hover`,
    order: 10,
    locale: LOCALE_NS,
  }, ({ sessionId, t }: HoverProps) => (
    <SessionRowEngineHover sessionId={sessionId} engine={engine} t={t} />
  )))
}
