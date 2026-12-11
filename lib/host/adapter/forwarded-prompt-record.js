import { appendPluginRecord } from '../session-record-compat.js';
import { z } from 'zod';
const schema = z.strictObject({
    sectionNames: z.array(z.string()),
    forwardedContexts: z.array(z.string()),
});
/** Best-effort trajectory hint: only names are recorded, never prompt text. */
export function recordForwardedPrompt(ctx, session, record) {
    try {
        appendPluginRecord(session, 'plugin:agy-acp/forwarded-prompt', schema.parse(record));
    }
    catch {
        ctx.logger.warn('dsh-agy-acp: forwarded prompt hint could not be recorded');
    }
}
//# sourceMappingURL=forwarded-prompt-record.js.map