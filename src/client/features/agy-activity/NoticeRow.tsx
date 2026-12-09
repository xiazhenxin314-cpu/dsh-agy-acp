/**
 * One rendered resume notice: "Antigravity continued · subagent "x" reported an
 * update · waited 8s". Localized from the recorded facts; the durable host
 * account is the fallback when the notice carries neither a role nor a wait.
 *
 * @module client/features/agy-activity/NoticeRow
 */
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import { formatDurationMs } from '../duration.js'
import { AGY_NOTICE_KIND } from './notice.js'

/** Full props of the registered notice row. */
export type AgyNoticeRowProps =
  PropsRuntime<'conversation.chat.node', typeof AGY_NOTICE_KIND>
  & PropsLocale<'agy-acp'>

/** Four-point sparkle matching the brand mark's silhouette, drawn in currentColor. */
function SparkleIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 1.6c.5 2.3 1.4 3.9 2.7 5.2C12 8.1 13.3 8.8 15 9.2c-1.9.5-3.3 1.3-4.6 2.6C9.2 13.1 8.4 14.3 8 15.5c-.4-1.4-1-2.6-2.2-3.7C4.6 10.6 3.2 9.8 1.5 9.3c1.7-.5 3.1-1.2 4.2-2.4C6.9 5.7 7.6 4.3 8 1.6Z"
        fill="currentColor"
      />
    </svg>
  )
}

/**
 * Render one resume notice.
 * @param props - the typed notice node and localized copy.
 * @returns the one-line notice.
 */
export function AgyNoticeRow({ node, t }: AgyNoticeRowProps) {
  const { summary, role, waitDurationMs } = node.data
  // The title states the measured cause; the trailing text adds only the
  // recorded facts beside it. The tooltip preserves the durable host account.
  const details: string[] = []
  if (role !== undefined) details.push(t('notice.role', { role }))
  if (waitDurationMs !== undefined) {
    details.push(t('notice.wait', { duration: formatDurationMs(waitDurationMs, t) }))
  }
  const text = details.join(' · ')
  return (
    <div className="agy-notice" data-agy-notice="" data-agy-notice-source={AGY_NOTICE_KIND}>
      <span className="agy-notice__icon"><SparkleIcon /></span>
      <span className="agy-notice__title" title={text ? undefined : summary}>{t('notice.resumed')}</span>
      {!text ? null : <><span className="agy-notice__sep" aria-hidden="true" />
        <span className="agy-notice__text" title={summary}>{text}</span></>}
    </div>
  )
}
