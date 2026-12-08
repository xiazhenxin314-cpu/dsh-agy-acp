/**
 * Optional Cordis wiring for the AGY `/` skill source and stock `ui-skill` gate.
 * Degrades cleanly to a no-op when `inputTriggers` or `sessions` is absent.
 *
 * @module client/features/agy-skills/register
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { InputTriggerServiceContract } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { AGY_PROVIDER_ID } from '../../../shared/constants.js'
import { LOCALE_NS } from '../../messages.js'
import type { EngineStore } from '../engine-toggle/store.js'
import { createAgySkillSource } from './source.js'
import { AgySkillStore } from './store.js'
import { installUiSkillGate, type InputTriggersInternalLike } from './ui-skill-gate.js'

interface SessionsLookupLike {
  subagentAddress?(id: SessionId): unknown
}

export function registerAgySkills(ctx: Context, engine: EngineStore): void {
  ctx.inject(['inputTriggers', 'sessions'], (scoped) => {
    const getSvc = (scoped as { get?: (name: string) => unknown }).get
    const inputTriggers = (typeof getSvc === 'function'
      ? getSvc.call(scoped, 'inputTriggers')
      : (scoped as unknown as Record<string, unknown>).inputTriggers) as
      | (InputTriggerServiceContract & InputTriggersInternalLike)
      | undefined
    const sessions = (typeof getSvc === 'function'
      ? getSvc.call(scoped, 'sessions')
      : (scoped as unknown as Record<string, unknown>).sessions) as SessionsLookupLike | undefined

    if (!inputTriggers || typeof inputTriggers.registerSource !== 'function') return

    scoped.effect(() => {
      const gate = installUiSkillGate(
        inputTriggers,
        (sessionId) => engine.viewOf(sessionId).family === AGY_PROVIDER_ID,
      )
      const store = new AgySkillStore({
        engine,
        onLeaveAgySession: (sessionId) => gate.warmStockIfNonAgy(sessionId),
      })
      const localeSvc = ctx.locale as { bind?: (ns: string) => (key: string) => string } | undefined
      const t = localeSvc?.bind?.(LOCALE_NS)
      const getSectionTitle = () => {
        const translated = t ? t('skill.groupTitle') : 'skill.groupTitle'
        return translated === 'skill.groupTitle' ? 'Antigravity Skills' : translated
      }
      const unregisterSource = inputTriggers.registerSource(createAgySkillSource({
        store,
        isSubagent: (sessionId) => sessions?.subagentAddress?.(sessionId) !== undefined,
        getSectionTitle,
      }))
      return () => {
        gate.dispose()
        unregisterSource()
        store.dispose()
      }
    }, 'agy-acp: agy-skill trigger source')
  })
}
