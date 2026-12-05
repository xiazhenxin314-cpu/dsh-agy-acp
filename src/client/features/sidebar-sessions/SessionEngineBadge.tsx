import { useSyncExternalStore } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { AgyTranslate } from '../../messages.js'
import { DeepSeekWhaleIcon, GeminiAuroraIcon } from '../brand-marks/BrandIcons.js'
import type { EngineStore } from '../engine-toggle/store.js'

interface RowProps {
  sessionId: SessionId
  engine: EngineStore
}

export function SessionRowEngineIcon({ sessionId, engine }: RowProps) {
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const isAgy = snap.agySessionIds.has(String(sessionId))
    || (snap.sessionId === sessionId && snap.runtime?.locked === true && snap.runtime.family === 'agy-acp')
  return (
    <span
      className="agy-acp-row-engine"
      data-session-engine={isAgy ? 'agy-acp' : 'dsh'}
      aria-hidden="true"
    >
      {isAgy ? <GeminiAuroraIcon size={13} /> : <DeepSeekWhaleIcon size={14} />}
    </span>
  )
}

/**
 * Always-mounted marker in `sidebar.session.row.trailing` so running/pending sessions
 * (where DSH swaps `leading` for a status dot) still expose their engine family to CSS filtering.
 */
export function SessionRowEngineMarker({ sessionId, engine }: RowProps) {
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const isAgy = snap.agySessionIds.has(String(sessionId))
    || (snap.sessionId === sessionId && snap.runtime?.locked === true && snap.runtime.family === 'agy-acp')
  return <span className="agy-acp-row-engine-marker" data-session-engine={isAgy ? 'agy-acp' : 'dsh'} aria-hidden="true" />
}

export function SessionRowEngineHover({ sessionId, engine, t }: RowProps & { t: AgyTranslate }) {
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const isAgy = snap.agySessionIds.has(String(sessionId))
    || (snap.sessionId === sessionId && snap.runtime?.locked === true && snap.runtime.family === 'agy-acp')
  return (
    <div className="agy-acp-row-hover-engine" data-session-engine={isAgy ? 'agy-acp' : 'dsh'}>
      {isAgy ? <GeminiAuroraIcon size={13} /> : <DeepSeekWhaleIcon size={14} />}
      <span>{t(isAgy ? 'sidebar.engineAgy' : 'sidebar.engineDsh')}</span>
    </div>
  )
}
