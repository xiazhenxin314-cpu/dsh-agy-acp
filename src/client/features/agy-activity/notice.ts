/**
 * Chat row for the plugin's own resume notice.
 *
 * The host writes the resumed turn's first `user/message` with
 * `source.kind === AGY_NOTICE_SOURCE` (WIRE-FACTS W-9: AGY resumes from a quiet
 * wait, so the notice says only that updates resumed). DSH's own input-message
 * definition would present that event as a generic context injection; claiming
 * the event here replaces it with the plugin's own row instead of imitating a
 * native subagent-settled notice, and keeps the event out of the user bubble.
 *
 * The claim is exclusive so the native definition does not add a second row for
 * the same event. Any other event of that type is untouched.
 *
 * @module client/features/agy-activity/notice
 */
import type { ConversationLocation, ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import {
  isAgyNoticeSource, type AgyNoticeSource,
} from '../../../shared/agy-notices.js'

/** Renderer kind of the resume notice row. */
export const AGY_NOTICE_KIND = 'agy-notice'

/** Payload the notice row renders: the durable account plus its measured facts. */
export interface AgyNoticeNodeData {
  readonly summary: string
  readonly role?: string
  readonly waitDurationMs?: number
}

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'agy-notice': AgyNoticeNodeData
  }
}

/** One claimed notice event: where it sits and what was recorded. */
export interface AgyNoticeState {
  readonly seq: number
  readonly notice: AgyNoticeSource
}

function nodeLocation(context: { start?: { location: ConversationLocation } }): ConversationLocation {
  return context.start?.location ?? { kind: 'unresolved' }
}

/**
 * Build the resume notice Definition.
 * @returns the definition registered through `uiConversation.events`.
 */
export function createAgyNoticeDefinition(): ConversationNodeDefinition<AgyNoticeState> {
  return {
    kind: AGY_NOTICE_KIND,
    target: 'chat',
    match: (event) => {
      if (event.type !== 'user/message') return null
      if (!isAgyNoticeSource(event.data.source)) return null
      return { id: String(event.data.id), role: 'start', exclusive: true }
    },
    start: (_context, match) => {
      if (match.event.type !== 'user/message' || !isAgyNoticeSource(match.event.data.source)) {
        throw new Error('agy-notice start requires the plugin resume notice')
      }
      return { seq: match.event.seq, notice: match.event.data.source }
    },
    update: context => context.state,
    buildViewNode: (context) => {
      const state = context.state
      if (state === undefined) return null
      const { notice } = state
      const data: AgyNoticeNodeData = {
        summary: notice.summary,
        ...(notice.role === undefined ? {} : { role: notice.role }),
        ...(notice.waitDurationMs === undefined ? {} : { waitDurationMs: notice.waitDurationMs }),
      }
      const node: ChatNode<'agy-notice'> = {
        key: context.key,
        kind: AGY_NOTICE_KIND,
        id: context.id,
        target: 'chat',
        anchorSeq: state.seq,
        location: nodeLocation(context),
        visibility: 'visible',
        groupTree: 'input',
        data,
      }
      return node
    },
  }
}
