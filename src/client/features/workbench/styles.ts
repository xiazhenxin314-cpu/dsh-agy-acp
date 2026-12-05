/**
 * Combined Swarm Workbench stylesheet (assembled from layout + graph + view style modules).
 *
 * @module client/features/workbench/styles
 */
import { WORKBENCH_GRAPH_STYLES } from './styles-graph.ts'
import { WORKBENCH_LAYOUT_STYLES } from './styles-layout.ts'
import { WORKBENCH_VIEWS_STYLES } from './styles-views.ts'

export const WORKBENCH_STYLES = `${WORKBENCH_LAYOUT_STYLES}\n${WORKBENCH_GRAPH_STYLES}\n${WORKBENCH_VIEWS_STYLES}`
