import type { Context } from '@deepseek-ai/cordis'
import { registerChatFileMentions } from '../../features/chat-file-mentions/register.js'

/**
 * Conversation chat slot wiring:
 * - ACP & MCP tools now emit native DSH tool names, native arguments, and native
 *   `presentationMeta` (`path`, `cwd`, `diffs`, `exitCode`), so DSH's own
 *   `dsh-client-ui-tool` views and `GenericToolCard` render them with 100% native parity.
 * - Registers the `chatFileMentions` wrapper so file paths and `file://` URIs in AGY
 *   assistant prose are clickable with native file context menus.
 */
export function registerToolSlot(ctx: Context): void {
  registerChatFileMentions(ctx)
}
