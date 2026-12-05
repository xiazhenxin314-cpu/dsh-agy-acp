import { PLUGIN_ID } from '../shared/constants.js'
import { toolCardCss } from './features/acp-tool-cards/styles.js'
import { engineCss } from './features/engine-toggle/styles.js'
import { heroCordisCss } from './features/hero-cordis/styles.js'
import { modelSelectorCss } from './features/model-selector/styles.js'
import { settingsPanelCss } from './features/settings-panel/styles.js'
import { sidebarSessionsCss } from './features/sidebar-sessions/styles.js'
import { telemetryCss } from './features/telemetry/styles.js'
import { surfaceCss } from './features/theme-engine/surface-css.js'
import { themeCss } from './features/theme-engine/styles.js'
import { WORKBENCH_STYLES } from './features/workbench/styles.js'

/** One stylesheet for both slot elements and content portaled to the document. */
export function mountClientStyles() {
  if (typeof document === 'undefined') return () => {}
  const style = document.createElement('style')
  style.setAttribute('data-plugin-css', `${PLUGIN_ID}/client.css`)
  style.textContent = [
    engineCss,
    themeCss,
    surfaceCss,
    toolCardCss,
    heroCordisCss,
    sidebarSessionsCss,
    modelSelectorCss,
    settingsPanelCss,
    telemetryCss,
    WORKBENCH_STYLES,
  ].join('\n')
  document.head.append(style)
  return () => style.remove()
}
