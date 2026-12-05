import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import { ACP_PROXY_TOOL_NAMES, type AcpProxyToolName } from '../../../shared/constants.js'
import { AcpReadCard } from '../../features/acp-tool-cards/AcpReadCard.js'
import { AcpEditCard } from '../../features/acp-tool-cards/AcpEditCard.js'
import { AcpExecuteCard } from '../../features/acp-tool-cards/AcpExecuteCard.js'
import { AcpOtherCard } from '../../features/acp-tool-cards/AcpOtherCard.js'
import { LOCALE_NS } from '../../messages.js'

const cards = {
  acp_read: AcpReadCard, acp_edit: AcpEditCard, acp_execute: AcpExecuteCard,
  acp_search: AcpOtherCard, acp_fetch: AcpOtherCard, acp_think: AcpOtherCard, acp_other: AcpOtherCard,
} satisfies Record<AcpProxyToolName, typeof AcpOtherCard>

export function registerToolSlot(ctx: Context) {
  ctx.slots.inject('tool.call.toolview', function* () {
    for (const key of ACP_PROXY_TOOL_NAMES) {
      try {
        yield ctx.slots.register({ name: 'tool.call.toolview', key, locale: LOCALE_NS }, cards[key])
      } catch (error) {
        // A conflicting occupant for one keyed slot must not retire the other keys.
        ctx.logger.warn(`agy-acp: could not register ${key}: ${String(error)}`)
      }
    }
  })
}
