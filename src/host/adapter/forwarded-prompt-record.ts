/** Log-only record of the DSH-owned prompt material one ACP turn actually forwarded. */
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import { appendPluginRecord } from '../session-record-compat.js'
import { z } from 'zod'

const schema = z.strictObject({
  sectionNames: z.array(z.string()),
  forwardedContexts: z.array(z.string()),
})
export type ForwardedPromptRecord = z.infer<typeof schema>

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap { 'plugin:agy-acp/forwarded-prompt': ForwardedPromptRecord }
}

/** Best-effort trajectory hint: only names are recorded, never prompt text. */
export function recordForwardedPrompt(ctx: Context, session: Session, record: ForwardedPromptRecord): void {
  try { appendPluginRecord(session, 'plugin:agy-acp/forwarded-prompt', schema.parse(record)) }
  catch { ctx.logger.warn('dsh-agy-acp: forwarded prompt hint could not be recorded') }
}
