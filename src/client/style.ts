/**
 * Mounts client stylesheets into `<head>` with lightweight whitespace/comment minification.
 *
 * @module client/style
 */
import { PLUGIN_ID } from '../shared/constants.js'
import { AGY_ACTIVITY_CSS } from './features/agy-activity/styles.js'
import { AGY_TOOLS_CSS } from './features/agy-tools/styles.js'
import { engineCss } from './features/engine-toggle/styles.js'
import { heroCordisCss } from './features/hero-cordis/styles.js'
import { modelSelectorCss } from './features/model-selector/styles.js'
import { settingsPanelCss } from './features/settings-panel/styles.js'
import { sidebarSessionsCss } from './features/sidebar-sessions/styles.js'
import { AGY_SUBAGENTS_CSS } from './features/session-panel/styles.js'
import { telemetryCss } from './features/telemetry/styles.js'
import { composerCss } from './features/theme-engine/composer-css.js'
import { glyphCss } from './features/theme-engine/glyph-css.js'
import { surfaceCss } from './features/theme-engine/surface-css.js'
import { themeCss } from './features/theme-engine/styles.js'
import { WORKBENCH_STYLES } from './features/workbench/styles.js'

/** One stylesheet for both slot elements and content portaled to the document. */
export function mountClientStyles() {
  if (typeof document === 'undefined') return () => {}
  const style = document.createElement('style')
  style.setAttribute('data-plugin', 'true')
  style.setAttribute('data-path', `${PLUGIN_ID}/client.css`)
  style.setAttribute('data-plugin-css', `${PLUGIN_ID}/client.css`)
  style.textContent = [
    engineCss,
    themeCss,
    surfaceCss,
    composerCss,
    glyphCss,
    heroCordisCss,
    sidebarSessionsCss,
    modelSelectorCss,
    settingsPanelCss,
    telemetryCss,
    AGY_SUBAGENTS_CSS,
    AGY_TOOLS_CSS,
    AGY_ACTIVITY_CSS,
    WORKBENCH_STYLES,
  ].join('\n')
  document.head.append(style)
  return () => style.remove()
}
