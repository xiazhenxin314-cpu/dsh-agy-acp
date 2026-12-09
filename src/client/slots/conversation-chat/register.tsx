/**
 * Conversation Chat wiring: file mentions in assistant prose, and the plugin's
 * own resume notice.
 *
 * The notice rides DSH's own extension point, not a look-alike: a Conversation
 * event Definition claims the host-written `user/message` exclusively and
 * publishes its own Chat node kind, which this adapter renders through
 * `conversation.chat.node`. The native input-message Definition therefore adds
 * no second row for that event, and no native user bubble exists to duplicate
 * (the source kind is the plugin's, not `user`).
 *
 * @module client/slots/conversation-chat/register
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { registerChatFileMentions } from '../../features/chat-file-mentions/register.js'
import { AgyNoticeRow } from '../../features/agy-activity/NoticeRow.js'
import { AGY_NOTICE_KIND, createAgyNoticeDefinition } from '../../features/agy-activity/notice.js'
import { LOCALE_NS } from '../../messages.js'

/** Register the notice row renderer; the Definition registration adds it to the transcript. */
function registerAgyNotice(ctx: Context): void {
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: AGY_NOTICE_KIND,
    locale: LOCALE_NS,
  }, AgyNoticeRow))

  // An exclusive Chat definition exists only when its Conversation registry is mounted.
  ctx.inject(['uiConversation'], (scope) => {
    scope.effect(
      () => scope.uiConversation.events.register(createAgyNoticeDefinition()),
      'agy-acp: resume notice definition',
    )
  })
}

/**
 * Register the Chat contributions.
 * @param ctx - client root context carrying the slot registry and locale.
 */
export function registerConversationChatSlot(ctx: Context): void {
  registerChatFileMentions(ctx)
  registerAgyNotice(ctx)
}
