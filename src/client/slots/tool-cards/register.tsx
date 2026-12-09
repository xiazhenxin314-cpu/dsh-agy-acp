/**
 * Thin slot adapter for `tool.call.toolview`.
 *
 * Only `invoke_subagent` gets a plugin-owned card, and it keeps the exact wire
 * name (the slot dispatches by wire name, so a typo would silently fall back to
 * the generic row). Every other AGY tool keeps the native card its recorded
 * native name earns, or the generic row.
 *
 * @module client/slots/tool-cards/register
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { AGY_WIRE_TOOL } from '../../../shared/agy-tools.js'
import { AgySubagentCard } from '../../features/agy-tools/SubagentCard.js'
import { LOCALE_NS } from '../../messages.js'

/**
 * Register the plugin's own tool cards.
 * @param ctx - client root context carrying the slot registry and locale.
 */
export function registerToolCardSlots(ctx: Context): void {
  ctx.slots.inject('tool.call.toolview', function* () {
    yield ctx.slots.register({
      name: 'tool.call.toolview',
      key: AGY_WIRE_TOOL.subagent,
      locale: LOCALE_NS,
    }, AgySubagentCard)
  })
}
