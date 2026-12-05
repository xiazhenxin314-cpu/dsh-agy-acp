import { CardFrame, FilePaths, ToolOutput } from './card-parts.js'
import { readPresentation, type AcpCardProps } from './presentation.js'

export function AcpOtherCard(props: AcpCardProps) {
  const view = readPresentation(props)
  return <CardFrame view={view} t={props.t}>
    <FilePaths locations={view.locations} openFile={props.openFile} />
    <ToolOutput output={view.output} label={props.t('tool.output')} t={props.t} />
  </CardFrame>
}
