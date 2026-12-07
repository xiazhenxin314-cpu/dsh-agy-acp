/** Durable engine model, plus a read-only classifier for projection and legacy history. */
import type { Session } from '@deepseek-ai/dsh-session'
import { appendPluginRecord } from '../session-record-compat.js'
import { z } from 'zod'
import { AGY_ENGINE_EVENT_TYPE, AGY_PROVIDER_ID } from '../../shared/constants.js'
import { familyOfProvider } from '../../shared/family.js'

export const ENGINE_RECORD = 'plugin:agy-acp/engine' as const
const engine = z.enum(['dsh', AGY_PROVIDER_ID])
const text = z.string().trim().min(1)
export const engineStateSchema = z.strictObject({
  family: engine, turnStarted: z.boolean(), provider: text.optional(), model: text.optional(), reasoningEffort: text.optional(),
}).refine(value => !value.provider || familyOfProvider(value.provider) === value.family)
export type EngineState = z.infer<typeof engineStateSchema>
export interface EngineChange { readonly engine: EngineState['family']; readonly model?: string; readonly provider?: string; readonly reasoningEffort?: string | null }
const legacySchema = z.strictObject({ engine, model: text.optional(), reasoningEffort: text.optional() })
const selectionSchema = z.object({ provider: text, model: text, reasoningEffort: text.optional() })

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap { 'plugin:agy-acp/engine': EngineState }
}

export interface EngineEvent { readonly type: string; readonly data: unknown; readonly ignorable?: true }
export type EngineHistory = { readonly kind: 'compatible'; readonly state?: EngineState }
  | { readonly kind: 'incompatible-v4' | 'invalid-engine-history'; readonly state?: never }

export function readEngineHint(event: EngineEvent): EngineState | undefined {
  if (event.ignorable !== true || (event.type !== ENGINE_RECORD && event.type !== AGY_ENGINE_EVENT_TYPE)) return
  if (event.type === ENGINE_RECORD) {
    const exact = engineStateSchema.safeParse(event.data)
    if (exact.success) return exact.data
  }
  const legacy = legacySchema.safeParse(event.data)
  if (legacy.success) {
    const { engine: family, ...choice } = legacy.data
    return { ...choice, family, turnStarted: false }
  }
}

export function publishEngineHint(session: Session, value: EngineState): void {
  appendPluginRecord(session, ENGINE_RECORD, engineStateSchema.parse(value))
}

/**
 * Fold engine events into one view of the session.
 *
 * Evidence is ranked, never "last record wins": an executed `request/header`
 * outranks a started turn, which outranks an unexecuted engine choice. A
 * pending `turnStarted: false` hint (or a durable row built from one) is a
 * desire, so it must never outvote a real turn that ran on the other engine.
 * Only the legacy required session event refuses the log; an ignorable hint the
 * owner cannot read degrades to "no hint" so a damaged record never closes the
 * session itself.
 */
export function classifyEngineHistory(
  events: Iterable<EngineEvent>,
  warn?: (message: string) => void,
): EngineHistory {
  let fact: EngineState | undefined
  let hint: EngineState | undefined
  let selection: EngineState | undefined
  let turnStarted = false
  for (const event of events) {
    if (event.type === AGY_ENGINE_EVENT_TYPE || event.type === ENGINE_RECORD) {
      if (event.ignorable !== true) {
        // The V4 reader rejects this legacy required event, so the engine state
        // cannot be trusted either; only a durable row can still open the session.
        if (event.type === AGY_ENGINE_EVENT_TYPE) return { kind: 'incompatible-v4' }
        warn?.(`dsh-agy-acp: ignored a required engine record without an ignorable marker (${event.type})`)
        continue
      }
      const next = readEngineHint(event)
      if (!next) {
        warn?.(`dsh-agy-acp: ignored an unreadable engine hint (${event.type})`)
        continue
      }
      // A choice recorded after execution cannot rewrite the engine that ran.
      if (fact && fact.family !== next.family) continue
      // Once a turn started, a new choice may update the model but never the
      // family the turn was admitted under (a hint or a selection fixed it).
      const admittedFamily = hint?.family ?? selection?.family
      if (!fact && turnStarted && admittedFamily && admittedFamily !== next.family) continue
      hint = next
      turnStarted = turnStarted || next.turnStarted
    } else if (event.type === 'turn/start') {
      turnStarted = true
    } else if (event.type === 'model/selection' || event.type === 'request/header') {
      const data = event.type === 'model/selection' ? event.data
        : (event.data as { header?: { config?: unknown } } | null)?.header?.config
      const choice = selectionSchema.safeParse(data)
      if (!choice.success) continue // current-format payload validity belongs to DSH
      const family = familyOfProvider(choice.data.provider)
      if (event.type === 'request/header') {
        fact = { ...choice.data, family, turnStarted: true }
        continue
      }
      // Legacy sessions recorded only selections: the last pre-turn choice wins.
      // An explicit engine choice, a started turn, or an executed header all
      // outrank a selector, so it cannot change a family they established.
      if (fact || hint || turnStarted) continue
      selection = { ...choice.data, family, turnStarted: false }
    }
  }
  const state = fact ?? hint ?? selection
  if (!state) return turnStarted
    ? { kind: 'compatible', state: { family: 'dsh', turnStarted: true } }
    : { kind: 'compatible' }
  return { kind: 'compatible', state: { ...state, turnStarted: turnStarted || state.turnStarted } }
}
