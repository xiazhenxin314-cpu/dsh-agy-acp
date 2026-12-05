/**
 * Combined 6-state Composer Neon Flow stylesheet (base + state transitions & fallbacks).
 *
 * @module client/features/theme-engine/composer-css
 */
import { composerCssBase } from './composer-css-base.ts'
import { composerCssStates } from './composer-css-states.ts'

export const composerCss = `${composerCssBase}\n${composerCssStates}`
