import { useEffect, useState, type ReactNode } from 'react'
import type { AgyTranslate } from '../../messages.js'
import {
  PREVIEW_LIMIT,
  type AcpCardProps,
  type AcpToolImageView,
  type AcpToolResourceView,
  type readPresentation,
} from './presentation.js'

type Presentation = ReturnType<typeof readPresentation>

export function CardFrame({ view, t, children }: { view: Presentation; t: AgyTranslate; children: ReactNode }) {
  return <div className="agy-acp-tool-card" data-status={view.status}>
    <header className="agy-acp-tool-header">
      <span className="agy-acp-tool-kind" aria-hidden="true">{view.kind}</span>
      <strong className="agy-acp-tool-title" title={view.title}>{view.title}</strong>
      <span className="agy-acp-tool-status">
        <span className="agy-acp-tool-status-mark" aria-hidden="true" />{t(`tool.${view.status}`)}
      </span>
    </header>
    {children}
  </div>
}

export function FilePaths({ locations, openFile }: { locations: Presentation['locations']; openFile: AcpCardProps['openFile'] }) {
  if (locations.length === 0) return null
  return <div className="agy-acp-tool-paths">
    {locations.map(({ path, line }, i) => <button type="button" key={i} className="agy-acp-tool-path"
      title={path} onClick={() => openFile(path, line === undefined ? undefined : { line })}>
      <code>{path}{line === undefined ? '' : `:${line}`}</code>
    </button>)}
  </div>
}

export function SubagentAndSwarmSummary({ view, t }: { view: Presentation; t: AgyTranslate }) {
  if (!view.subagent && !view.swarm) return null
  if (view.subagent) {
    return (
      <div className="agy-acp-tool-summary" data-kind="subagent">
        {view.subagent.agentType && (
          <span className="agy-acp-tool-badge">{t('tool.subagentBadge', { agent: view.subagent.agentType })}</span>
        )}
        {view.subagent.prompt && (
          <span className="agy-acp-tool-summary-text">{view.subagent.prompt}</span>
        )}
      </div>
    )
  }
  if (!view.swarm) return null
  const label = [view.swarm.action, view.swarm.target].filter(Boolean).join(' · ')
  return (
    <div className="agy-acp-tool-summary" data-kind="swarm">
      {label && <span className="agy-acp-tool-badge">{t('tool.swarmBadge', { label })}</span>}
      {view.swarm.brief && <span className="agy-acp-tool-summary-text">{view.swarm.brief}</span>}
    </div>
  )
}

function ImageThumbnail({
  item,
  loadImage,
  openFile,
  t,
}: {
  item: AcpToolImageView
  loadImage: AcpCardProps['loadImage']
  openFile: AcpCardProps['openFile']
  t: AgyTranslate
}) {
  const peeked = item.attachment && typeof loadImage?.peek === 'function'
    ? loadImage.peek(item.attachment)
    : undefined
  const [src, setSrc] = useState<string | undefined>(peeked ?? item.dataUrl)

  useEffect(() => {
    if (item.dataUrl && !item.attachment) {
      setSrc(item.dataUrl)
      return
    }
    if (!item.attachment || typeof loadImage !== 'function') {
      setSrc(item.dataUrl)
      return
    }
    const cached = loadImage.peek?.(item.attachment)
    if (cached) {
      setSrc(cached)
      return
    }
    setSrc(item.dataUrl)
    let cancelled = false
    void loadImage(item.attachment)
      .then((resolved) => {
        if (!cancelled) setSrc(resolved)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [item.attachment, item.dataUrl, loadImage])

  if (!src && !item.savedPath) return null
  const alt = item.name ?? item.savedPath ?? t('tool.imageAlt')

  if (!src && item.savedPath) {
    return (
      <button
        type="button"
        className="agy-acp-tool-resource-chip"
        title={item.savedPath}
        onClick={() => openFile(item.savedPath!)}
      >
        <span>{alt}</span>
      </button>
    )
  }

  return (
    <button
      type="button"
      className="agy-acp-tool-thumb-btn"
      title={item.savedPath ?? alt}
      onClick={() => {
        if (item.savedPath) openFile(item.savedPath)
      }}
      disabled={!item.savedPath}
    >
      <img className="agy-acp-tool-thumb" src={src} alt={alt} loading="lazy" />
    </button>
  )
}

export function ToolImageGallery({
  images,
  loadImage,
  openFile,
  t,
}: {
  images: readonly AcpToolImageView[]
  loadImage: AcpCardProps['loadImage']
  openFile: AcpCardProps['openFile']
  t: AgyTranslate
}) {
  if (images.length === 0) return null
  return (
    <div className="agy-acp-tool-images">
      {images.map((item, i) => (
        <ImageThumbnail key={item.attachment?.attachmentId ?? item.savedPath ?? i} item={item} loadImage={loadImage} openFile={openFile} t={t} />
      ))}
    </div>
  )
}

export function ToolResources({
  resources,
  openFile,
}: {
  resources: readonly AcpToolResourceView[]
  openFile: AcpCardProps['openFile']
}) {
  if (resources.length === 0) return null
  return (
    <div className="agy-acp-tool-resources">
      {resources.map((res) => {
        if (res.path) {
          return (
            <button
              key={res.uri}
              type="button"
              className="agy-acp-tool-resource-chip"
              title={res.path}
              onClick={() => openFile(res.path!)}
            >
              <span>{res.label}</span>
              {res.mimeType && <span className="agy-acp-tool-resource-mime">{res.mimeType}</span>}
            </button>
          )
        }
        if (/^https?:\/\//i.test(res.uri)) {
          return (
            <a
              key={res.uri}
              className="agy-acp-tool-resource-chip"
              href={res.uri}
              target="_blank"
              rel="noopener noreferrer"
              title={res.uri}
            >
              <span>{res.label}</span>
              {res.mimeType && <span className="agy-acp-tool-resource-mime">{res.mimeType}</span>}
            </a>
          )
        }
        return (
          <span key={res.uri} className="agy-acp-tool-resource-chip" title={res.uri}>
            <span>{res.label}</span>
            {res.mimeType && <span className="agy-acp-tool-resource-mime">{res.mimeType}</span>}
          </span>
        )
      })}
    </div>
  )
}

export function ToolOutput({ output, label, t, open }: { output?: string; label: string; t: AgyTranslate; open?: boolean }) {
  if (!output) return null
  return <details className="agy-acp-tool-detail" open={open}>
    <summary>{label}</summary>
    <pre className="agy-acp-tool-code"><code>{output.slice(0, PREVIEW_LIMIT)}</code></pre>
    {output.length > PREVIEW_LIMIT && <small className="agy-acp-tool-truncated">{t('tool.truncated')}</small>}
  </details>
}
