/** Log-only record of the DSH-owned prompt material one ACP turn actually forwarded. */
import type { Context } from '@deepseek-ai/cordis';
import type { Session } from '@deepseek-ai/dsh-session';
import { z } from 'zod';
declare const schema: z.ZodObject<{
    sectionNames: z.ZodArray<z.ZodString>;
    forwardedContexts: z.ZodArray<z.ZodString>;
}, z.core.$strict>;
export type ForwardedPromptRecord = z.infer<typeof schema>;
declare module '@deepseek-ai/dsh-session/types' {
    interface PluginRecordMap {
        'plugin:agy-acp/forwarded-prompt': ForwardedPromptRecord;
    }
}
/** Best-effort trajectory hint: only names are recorded, never prompt text. */
export declare function recordForwardedPrompt(ctx: Context, session: Session, record: ForwardedPromptRecord): void;
export {};
