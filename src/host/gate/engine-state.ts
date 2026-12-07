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
 * Fold engine hints into one view of the session. Only the legacy required
 * session event refuses the log; an ignorable hint the owner cannot read
 * degrades to "no hint" so a damaged record never closes the session itself.
 */
export function classifyEngineHistory(
  events: Iterable<EngineEvent>,
  warn?: (message: string) => void,
): EngineHistory {
  let state: EngineState | undefined
  let hasEngineHint = false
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
      if (state && (state.turnStarted || turnStarted) && state.family !== next.family) return { kind: 'invalid-engine-history' }
      hasEngineHint = true
      turnStarted = turnStarted || next.turnStarted
      state = { ...next, turnStarted }
    } else if (event.type === 'turn/start') {
      turnStarted = true
      if (state) state = { ...state, turnStarted: true }
    } else if (event.type === 'model/selection' || event.type === 'request/header') {
      const data = event.type === 'model/selection' ? event.data
        : (event.data as { header?: { config?: unknown } } | null)?.header?.config
      const selection = selectionSchema.safeParse(data)
      if (!selection.success) continue // current-format payload validity belongs to DSH
      const family = familyOfProvider(selection.data.provider)
      if (state && state.family !== family) {
        if (event.type === 'request/header') return { kind: 'invalid-engine-history' }
        // Legacy sessions recorded only selections: the last pre-turn choice wins.
        // Once a readable engine hint or a turn exists, a selector cannot change its family.
        if (hasEngineHint || turnStarted) continue
      }
      if (state?.turnStarted && state.model && event.type === 'model/selection') continue
      turnStarted = turnStarted || event.type === 'request/header'
      state = { ...selection.data, family, turnStarted }
    }
  }
  if (!state && turnStarted) state = { family: 'dsh', turnStarted: true }
  return state ? { kind: 'compatible', state } : { kind: 'compatible' }
}
