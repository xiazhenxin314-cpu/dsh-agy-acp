import * as dshSession from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'

export interface PluginRecordView {
  readonly type: string
  readonly data: unknown
}

type AppendPluginRecordFn = (session: Session, type: `plugin:${string}`, data: unknown) => unknown
type PluginRecordOfFn = (event: unknown) => PluginRecordView | undefined

interface SessionRecordModule {
  readonly appendPluginRecord?: AppendPluginRecordFn
  readonly pluginRecordOf?: PluginRecordOfFn
}

async function resolveSessionRecordModule(): Promise<SessionRecordModule> {
  const base = dshSession as unknown as SessionRecordModule
  if (typeof base.appendPluginRecord === 'function' && typeof base.pluginRecordOf === 'function') {
    return base
  }
  try {
    const storePkg = '@deepseek-ai/dsh-session-store'
    const loaded = await import(storePkg) as SessionRecordModule
    return {
      appendPluginRecord: base.appendPluginRecord ?? loaded.appendPluginRecord,
      pluginRecordOf: base.pluginRecordOf ?? loaded.pluginRecordOf,
    }
  } catch {
    return base
  }
}

const resolved = await resolveSessionRecordModule()

export function appendPluginRecord(session: Session, type: `plugin:${string}`, data: unknown): unknown {
  if (typeof resolved.appendPluginRecord !== 'function') {
    throw new Error('DSH runtime does not expose appendPluginRecord')
  }
  return resolved.appendPluginRecord(session, type, data)
}

export function pluginRecordOf(event: unknown): PluginRecordView | undefined {
  if (typeof resolved.pluginRecordOf === 'function') {
    return resolved.pluginRecordOf(event)
  }
  if (!event || typeof event !== 'object') return undefined
  const rec = event as { readonly type?: unknown; readonly data?: unknown }
  if (typeof rec.type === 'string' && rec.type.startsWith('plugin:')) {
    return { type: rec.type, data: rec.data }
  }
  return undefined
}
