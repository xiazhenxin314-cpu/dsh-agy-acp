import {
  CardFrame,
  FilePaths,
  SubagentAndSwarmSummary,
  ToolImageGallery,
  ToolOutput,
  ToolResources,
} from './card-parts.js'
import { readPresentation, type AcpCardProps } from './presentation.js'

export function AcpOtherCard(props: AcpCardProps) {
  const view = readPresentation(props)
  return <CardFrame view={view} t={props.t}>
    <SubagentAndSwarmSummary view={view} t={props.t} />
    <FilePaths locations={view.locations} openFile={props.openFile} />
    <ToolImageGallery images={view.images} loadImage={props.loadImage} openFile={props.openFile} t={props.t} />
    <ToolResources resources={view.resources} openFile={props.openFile} />
    <ToolOutput output={view.output} label={props.t('tool.output')} t={props.t} />
  </CardFrame>
}
