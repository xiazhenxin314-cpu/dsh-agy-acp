import type { ReactNode } from 'react'
import type { AgyTranslate } from '../../messages.js'
import { PREVIEW_LIMIT, type AcpCardProps, type readPresentation } from './presentation.js'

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

export function ToolOutput({ output, label, t, open }: { output?: string; label: string; t: AgyTranslate; open?: boolean }) {
  if (!output) return null
  return <details className="agy-acp-tool-detail" open={open}>
    <summary>{label}</summary>
    <pre className="agy-acp-tool-code"><code>{output.slice(0, PREVIEW_LIMIT)}</code></pre>
    {output.length > PREVIEW_LIMIT && <small className="agy-acp-tool-truncated">{t('tool.truncated')}</small>}
  </details>
}
