import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AgyArtifactRef, AgyTranscriptEntry } from '../../../shared/contracts.js'
import {
  buildWorkbenchArtifactUrl,
  fetchWorkbenchTranscript,
  formatShortTime,
  isImageArtifact,
  statusLabelKey,
  type WorkbenchAgentNode,
} from './api.js'
import type { WorkbenchTranslate } from './AgentTreeView.js'

export interface TranscriptDrawerProps {
  readonly node: WorkbenchAgentNode
  readonly visible: boolean
  readonly onBack: () => void
  readonly t: WorkbenchTranslate
}

interface LightboxState {
  readonly url: string
  readonly name: string
}

function roleLabelKey(type: AgyTranscriptEntry['type']): string {
  switch (type) {
    case 'user':
      return 'workbench.roleUser'
    case 'planner':
      return 'workbench.rolePlanner'
    case 'thought':
      return 'workbench.roleThinking'
    case 'tool_call':
      return 'workbench.roleToolCall'
    case 'tool_result':
      return 'workbench.roleToolResult'
    case 'error':
      return 'workbench.roleError'
    case 'system':
      return 'workbench.roleSystem'
  }
}

function safeFormatJson(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function ArtifactThumbnails({
  convId,
  artifacts,
  onOpenImage,
  t,
}: {
  convId: string | null
  artifacts: readonly AgyArtifactRef[]
  onOpenImage: (item: LightboxState) => void
  t: WorkbenchTranslate
}) {
  if (artifacts.length === 0) return null
  return (
    <div className="agy-wb-artifact-grid">
      {artifacts.map((art) => {
        const url = buildWorkbenchArtifactUrl(convId, art)
        const isImg = isImageArtifact(art)
        if (isImg && url) {
          return (
            <button
              type="button"
              key={art.id || art.name}
              className="agy-wb-artifact-thumb"
              onClick={() => onOpenImage({ url, name: art.name })}
              title={`${t('workbench.openImage')}: ${art.name}`}
            >
              <img
                src={url}
                alt={art.name}
                className="agy-wb-artifact-img"
                loading="lazy"
              />
              <span className="agy-wb-artifact-name">{art.name}</span>
            </button>
          )
        }
        return (
          <div
            key={art.id || art.name}
            className="agy-wb-artifact-thumb"
            title={art.path || art.name}
          >
            <span className="agy-wb-artifact-name">{art.name}</span>
          </div>
        )
      })}
    </div>
  )
}

export function TranscriptDrawer({ node, visible, onBack, t }: TranscriptDrawerProps) {
  const [entries, setEntries] = useState<readonly AgyTranscriptEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [lightbox, setLightbox] = useState<LightboxState | null>(null)

  const convId = node.conversationId

  const loadTranscript = useCallback(
    async (signal?: AbortSignal) => {
      if (!convId) {
        setEntries([])
        setError(null)
        return
      }
      setLoading(true)
      setError(null)
      try {
        const list = await fetchWorkbenchTranscript(convId, signal)
        if (!signal?.aborted) {
          setEntries(list)
        }
      } catch (err) {
        if (!signal?.aborted) {
          setError(err instanceof Error ? err.message : t('workbench.drawerError'))
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false)
        }
      }
    },
    [convId, t],
  )

  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    void loadTranscript(controller.signal)
    return () => controller.abort()
  }, [loadTranscript, visible, node.stepCount, node.statusTone])

  useEffect(() => {
    if (!lightbox) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLightbox(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [lightbox])

  const combinedArtifacts = useMemo(() => {
    const map = new Map<string, AgyArtifactRef>()
    for (const art of node.artifacts) {
      map.set(art.id || art.path || art.name, art)
    }
    for (const entry of entries) {
      if (!entry.artifacts) continue
      for (const art of entry.artifacts) {
        map.set(art.id || art.path || art.name, art)
      }
    }
    return [...map.values()]
  }, [node.artifacts, entries])

  return (
    <div className="agy-wb-drawer">
      <div className="agy-wb-drawer-head">
        <button type="button" className="agy-wb-back-btn" onClick={onBack}>
          <span aria-hidden="true">←</span>
          <span>{t('workbench.drawerBack')}</span>
        </button>
        <span className="agy-wb-drawer-title" title={node.title}>
          {node.name}
        </span>
        <span className="agy-wb-pill" data-tone={node.statusTone}>
          <span className="agy-wb-dot" aria-hidden="true" />
          <span>{t(statusLabelKey(node.statusTone))}</span>
        </span>
        {convId && (
          <button
            type="button"
            className="agy-wb-icon-btn"
            onClick={() => void loadTranscript()}
            disabled={loading}
            title={t('workbench.refresh')}
            aria-label={t('workbench.refresh')}
          >
            ↻
          </button>
        )}
      </div>

      <div className="agy-wb-scroll">
        {(node.role || node.model || convId) && (
          <div className="agy-wb-card-meta">
            {node.role && <span className="agy-wb-tag">{node.role}</span>}
            {node.model && <span className="agy-wb-tag">{node.model}</span>}
            {convId && (
              <span className="agy-wb-tag" title={convId}>
                #{convId.slice(0, 8)}
              </span>
            )}
          </div>
        )}

        {node.error && <div className="agy-wb-banner">{node.error}</div>}

        {combinedArtifacts.length > 0 && (
          <div className="agy-wb-section-card">
            <span className="agy-wb-section-title">{t('workbench.artifactsSection')}</span>
            <ArtifactThumbnails
              convId={convId}
              artifacts={combinedArtifacts}
              onOpenImage={setLightbox}
              t={t}
            />
          </div>
        )}

        {!convId ? (
          <div className="agy-wb-empty">
            <p className="agy-wb-empty-desc">{t('workbench.drawerNoConv')}</p>
            {node.lastActivity && (
              <p className="agy-wb-empty-desc">{node.lastActivity}</p>
            )}
          </div>
        ) : error ? (
          <div className="agy-wb-banner">
            <span>{t('workbench.drawerError')}</span>
            <button
              type="button"
              className="agy-wb-text-btn"
              onClick={() => void loadTranscript()}
            >
              {t('workbench.retry')}
            </button>
          </div>
        ) : loading && entries.length === 0 ? (
          <div className="agy-wb-empty">
            <p className="agy-wb-empty-desc">{t('workbench.drawerLoading')}</p>
          </div>
        ) : entries.length === 0 ? (
          <div className="agy-wb-empty">
            <p className="agy-wb-empty-desc">{t('workbench.drawerEmpty')}</p>
          </div>
        ) : (
          <div className="agy-wb-entry-list">
            {entries.map((entry) => {
              const argsText = safeFormatJson(entry.args)
              const resultText = safeFormatJson(entry.result)
              const entryArtifacts = entry.artifacts ?? []
              return (
                <div
                  className="agy-wb-entry"
                  data-kind={entry.type}
                  key={`${entry.index}:${entry.type}`}
                >
                  <div className="agy-wb-entry-head">
                    <span className="agy-wb-entry-role">
                      {t(roleLabelKey(entry.type))}
                      {entry.toolName ? ` · ${entry.toolName}` : ''}
                      {entry.status ? ` (${entry.status})` : ''}
                    </span>
                    {entry.timestamp !== undefined && entry.timestamp !== null && (
                      <span className="agy-wb-time">{formatShortTime(entry.timestamp)}</span>
                    )}
                  </div>

                  {entry.text && <div className="agy-wb-entry-text">{entry.text}</div>}

                  {entry.thinking && (
                    <details className="agy-wb-details">
                      <summary>{t('workbench.roleThinking')}</summary>
                      <pre className="agy-wb-code">{entry.thinking}</pre>
                    </details>
                  )}

                  {argsText && (
                    <details className="agy-wb-details">
                      <summary>{t('workbench.showRawArgs')}</summary>
                      <pre className="agy-wb-code">{argsText}</pre>
                    </details>
                  )}

                  {resultText && (
                    <details className="agy-wb-details">
                      <summary>{t('workbench.showRawResult')}</summary>
                      <pre className="agy-wb-code">{resultText}</pre>
                    </details>
                  )}

                  {entryArtifacts.length > 0 && (
                    <ArtifactThumbnails
                      convId={convId}
                      artifacts={entryArtifacts}
                      onOpenImage={setLightbox}
                      t={t}
                    />
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {lightbox && (
        <div
          className="agy-wb-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={lightbox.name}
          onClick={() => setLightbox(null)}
        >
          <img
            src={lightbox.url}
            alt={lightbox.name}
            className="agy-wb-lightbox-img"
            onClick={(e) => e.stopPropagation()}
          />
          <div className="agy-wb-lightbox-bar" onClick={(e) => e.stopPropagation()}>
            <span>{lightbox.name}</span>
            <button
              type="button"
              className="agy-wb-text-btn"
              onClick={() => setLightbox(null)}
            >
              {t('workbench.closeLightbox')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
