import { PLUGIN_ID } from '../shared/constants.js'
import { toolCardCss } from './features/acp-tool-cards/styles.js'
import { engineCss } from './features/engine-toggle/styles.js'
import { surfaceCss } from './features/theme-engine/surface-css.js'
import { themeCss } from './features/theme-engine/styles.js'

/** One stylesheet for both slot elements and content portaled to the document. */
export function mountClientStyles() {
  if (typeof document === 'undefined') return () => {}
  const style = document.createElement('style')
  style.setAttribute('data-plugin-css', `${PLUGIN_ID}/client.css`)
  style.textContent = [engineCss, themeCss, surfaceCss, toolCardCss].join('\n')
  document.head.append(style)
  return () => style.remove()
}
