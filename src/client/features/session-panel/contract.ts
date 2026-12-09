/**
 * Local mirror of the pinned DSH Session-panel slot declarations
 * (DSH 0.2.3-alpha.3, packages/client/ui-session-panel/src/client/slots.ts).
 *
 * The plugin does not depend on `@deepseek-ai/dsh-client-ui-session-panel`, so
 * its SlotMap rows are not in scope here. Declaring the two rows this feature
 * registers keeps `ctx.slots.inject/register` fully typed without a cast, and
 * when the package becomes a dependency this module can be deleted as-is.
 *
 * @module client/features/session-panel/contract
 */
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'

/** How the Session panel currently shows, as the panel tells every section. */
export type SessionPanelPresentation = 'docked' | 'overlay'

/** Owner values the panel passes to every section. */
export interface SessionPanelSectionOwnerProps {
  readonly presentation: SessionPanelPresentation
  readonly dismissOverlay: () => void
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** Sections of the Session panel: `id` addresses, `order` sorts, `label` titles. */
    'conversation.session.panel.section': {
      kind: 'list'
      scope: 'session'
      owner: SessionPanelSectionOwnerProps
    }
    /** Trailing content of one section title, keyed by the section id. */
    'conversation.session.panel.section.actions': { kind: 'keyed'; scope: 'session' }
  }
}

/** Full props of one section body entry. */
export type SessionSectionProps =
  PropsRuntime<'conversation.session.panel.section'>
  & PropsLocale<'agy-acp'>

/** Full props of one section title's trailing content. */
export type SessionSectionActionsProps =
  PropsRuntime<'conversation.session.panel.section.actions'>
  & PropsLocale<'agy-acp'>

/** Panel-facing actions the slot adapter supplies, never the feature itself. */
export interface AgySubagentsInjected {
  readonly useCanOpenWorkbench: () => boolean
  /** Reveal the Antigravity workbench, where the recorded subagent work is readable. */
  readonly openWorkbench: (sessionId: string) => boolean
}
