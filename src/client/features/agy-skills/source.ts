/**
 * InputTriggerSource for Antigravity (`agy-acp`) slash skills.
 * Uses `showGroupTitle: false` + per-candidate `section` so localized titles
 * come from `@xiaoxia/dsh-agy-acp` without mutating the `'slash.menu'` locale namespace.
 *
 * @module client/features/agy-skills/source
 */
import type {
  InputTriggerCandidate,
  InputTriggerSource,
} from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { AGY_SKILL_TRIGGER_SOURCE_NAME } from '../../../shared/constants.js'
import type { AgySkillStore } from './store.js'

export interface AgySkillSourceDeps {
  readonly store: AgySkillStore
  readonly isSubagent: (sessionId: SessionId) => boolean
  readonly getSectionTitle: () => string
}

export function createAgySkillSource(deps: AgySkillSourceDeps): InputTriggerSource {
  const { store, isSubagent, getSectionTitle } = deps
  return {
    trigger: '/',
    name: AGY_SKILL_TRIGGER_SOURCE_NAME,
    order: 2,
    showGroupTitle: false,
    async candidates(session, req): Promise<readonly InputTriggerCandidate[]> {
      if (isSubagent(session.sessionId)) return []
      const items = await store.candidates(session.sessionId, req.query, req.signal)
      if (req.signal.aborted || items.length === 0) return []
      const section = getSectionTitle()
      return items.map((item) => ({
        name: item.name,
        description: item.description,
        section,
      }))
    },
    warm(session): void {
      if (isSubagent(session.sessionId)) return
      store.warm(session.sessionId)
    },
    lexicon(session): readonly string[] | undefined {
      if (isSubagent(session.sessionId)) return undefined
      return store.lexicon(session.sessionId)
    },
    subscribeLexicon(session, listener): () => void {
      if (isSubagent(session.sessionId)) return () => {}
      return store.subscribeLexicon(session.sessionId, listener)
    },
    onPick({ candidate }) {
      return { text: `/${candidate.name} ` }
    },
  }
}
