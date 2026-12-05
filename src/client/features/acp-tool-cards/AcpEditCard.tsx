import { CardFrame, FilePaths, ToolOutput } from './card-parts.js'
import { diffPreview } from './diff.js'
import { readPresentation, type AcpCardProps } from './presentation.js'

export function AcpEditCard(props: AcpCardProps) {
  const { openFile, t } = props
  const view = readPresentation(props)
  const diff = view.diff && diffPreview(view.diff.oldText, view.diff.newText)
  const locations = view.diff?.path && !view.locations.some(item => item.path === view.diff?.path)
    ? [{ path: view.diff.path }, ...view.locations] : view.locations
  return <CardFrame view={view} t={t}>
    <FilePaths locations={locations} openFile={openFile} />
    {diff && (diff.lines.length > 0 || diff.truncated) && (
      <details className="agy-acp-tool-detail" open>
        <summary>{t('tool.diff')}</summary>
        {diff.lines.length > 0 && <pre className="agy-acp-tool-code agy-acp-tool-diff"><code>{diff.lines.map((line, i) => (
          <span key={i} data-change={line?.kind ?? 'gap'}>{line === null ? '…' : `${line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '} ${line.text}`}</span>
        ))}</code></pre>}
        {diff.truncated && <small className="agy-acp-tool-truncated">{t('tool.truncated')}</small>}
      </details>
    )}
    <ToolOutput output={view.output} label={t('tool.output')} t={t} />
  </CardFrame>
}
