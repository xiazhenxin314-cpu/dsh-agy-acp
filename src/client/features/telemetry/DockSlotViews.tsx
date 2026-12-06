/**
 * Antigravity live context occupancy dock view (`conversation.composer.dock`).
 *
 * Activity and total token usage pills stay natively rendered by DSH from our
 * canonical V4 events (`sessionStats` & `tokenUsage`); only the context ring is
 * rendered here because ACP `usage_update` reports exact live context window
 * occupancy separately from cumulative turn `PromptResponse.usage`.
 *
 * @module client/features/telemetry/DockSlotViews
 */
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { AGY_PROJECTION_KEY, AGY_TELEMETRY_PROJECTION_NAME } from '../../../shared/constants.js'
import { projectedFamily } from '../engine-toggle/session.js'
import { AgyContextRing } from './TelemetryDockPills.js'
import { useAgyTelemetry } from './TelemetryPopover.js'
import type { LOCALE_NS } from '../../messages.js'

export type DockProps = PropsRuntime<'conversation.composer.dock'> & PropsLocale<typeof LOCALE_NS>

export function AgyContextDock(props: DockProps) {
  const runtime = props.useProjection(AGY_PROJECTION_KEY)
  const model = props.useProjection('modelSelection')
  const projected = props.useProjection(AGY_TELEMETRY_PROJECTION_NAME)
  const running = props.useSession?.((s) => s.running) ?? false
  const isAgy = projectedFamily(runtime, model) === 'agy-acp'
  const telemetry = useAgyTelemetry(props.sessionId, projected, running, isAgy)
  if (!isAgy) return null
  return <AgyContextRing telemetry={telemetry} useDocumentPortal={props.useDocumentPortal} t={props.t} />
}
