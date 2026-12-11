import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { registerAgySkills } from './features/agy-skills/register.js'
import { installClientPromptGate } from './features/engine-toggle/prompt-gate.js'
import { createEngineStore } from './features/engine-toggle/store.js'
import { createAuthStore } from './features/settings-panel/auth-store.js'
import { createProviderController } from './features/dsh-provider/controller.js'
import { createSubagentsController } from './features/dsh-subagents/controller.js'
import { createThemeController } from './features/theme-engine/controller.js'
import { installMessages } from './messages.js'
import { registerConversationChatSlot } from './slots/conversation-chat/register.js'
import { registerConversationDockSlot } from './slots/conversation-dock/register.js'
import { registerHeroSlot } from './slots/conversation-hero/register.js'
import { registerInputSlot } from './slots/conversation-input/register.js'
import { registerSettingsSlot } from './slots/settings/register.js'
import { registerToolCardSlots } from './slots/tool-cards/register.js'
import { registerWorkbenchRightSidebar } from './slots/sidebar-right/register.js'
import { registerSidebarSlot } from './slots/sidebar-session/register.js'
import { registerSidebarSessionSlots } from './slots/sidebar-sessions/register.js'
import { mountClientStyles } from './style.js'

export const inject = ['slots', 'locale'] as const

export function apply(ctx: Context): void {
  installMessages(ctx)
  ctx.effect(mountClientStyles, 'agy-acp: client stylesheet')
  const engine = createEngineStore(ctx)
  installClientPromptGate(ctx, engine.awaitSessionReady)
  const themes = createThemeController(ctx, engine)
  const auth = createAuthStore(ctx, engine)
  const provider = createProviderController(ctx)
  const subagents = createSubagentsController(ctx)
  registerSidebarSlot(ctx, engine, themes)
  registerSidebarSessionSlots(ctx, engine)
  registerHeroSlot(ctx, engine, themes)
  registerConversationChatSlot(ctx)
  registerToolCardSlots(ctx)
  registerInputSlot(ctx, themes, engine, provider)
  registerAgySkills(ctx, engine)
  registerConversationDockSlot(ctx, engine)
  registerWorkbenchRightSidebar(ctx, engine)
  registerSettingsSlot(ctx, engine, themes, auth, provider, subagents)
}
