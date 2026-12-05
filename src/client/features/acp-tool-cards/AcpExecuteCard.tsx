import { CardFrame, ToolOutput } from './card-parts.js'
import { PREVIEW_LIMIT, readPresentation, type AcpCardProps } from './presentation.js'

export function AcpExecuteCard(props: AcpCardProps) {
  const view = readPresentation(props)
  return <CardFrame view={view} t={props.t}>
    {(view.command || view.cwd) && <div className="agy-acp-tool-command">
      {view.cwd && <code className="agy-acp-tool-cwd">{view.cwd}</code>}
      {view.command && <pre className="agy-acp-tool-code"><code><span aria-hidden="true">$ </span>{view.command.slice(0, PREVIEW_LIMIT)}</code></pre>}
    </div>}
    <ToolOutput output={view.output} label={props.t('tool.output')} t={props.t} open />
  </CardFrame>
}
