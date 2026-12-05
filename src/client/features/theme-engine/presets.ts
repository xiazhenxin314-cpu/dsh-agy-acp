/**
 * Crafted optical light/dark palettes for Gemini Optical, Prism Titanium, and Editorial Warm.
 * Every foreground/background pair meets WCAG AA (>= 4.5:1 muted/links, >= 13:1 body ink).
 */
import type { ThemeTokenOverrides } from '@deepseek-ai/dsh-client-ui-theme/client'
import type { ThemePresetId } from '../../../shared/constants.js'

const rows = [
  // Token | Gemini Optical (L, D) | Prism Titanium (L, D) | Editorial Warm (L, D)
  ['--dsw-alias-bg-base', '#f2f6ff', '#070b16', '#f2f5fa', '#0a0b0f', '#f7f4ec', '#131210'],
  ['--dsw-specific-sidebar-fill', '#e7eefc', '#050811', '#e7edf6', '#07080b', '#ede7db', '#0e0d0c'],
  ['--dsw-alias-bg-layer-1', '#ffffff', '#0f1629', '#ffffff', '#12141a', '#fffefb', '#1a1816'],
  ['--dsw-alias-bg-layer-2', '#ebf2fe', '#151f38', '#ebf0f8', '#181b23', '#f2ede2', '#22201c'],
  ['--dsw-alias-bg-layer-3', '#dde8fc', '#1d2a4a', '#dfe7f3', '#202430', '#e7e0d2', '#2b2823'],
  ['--dsw-specific-input-major', '#ffffff', '#0e1528', '#ffffff', '#13151c', '#fffefb', '#1c1a17'],
  ['--dsw-alias-card-fill', '#ffffff', '#10182b', '#ffffff', '#13151b', '#fdfbf6', '#1b1916'],
  ['--dsw-alias-card-fill-hover', '#eff5ff', '#17223c', '#eef3fa', '#1a1e28', '#f5f0e6', '#24211d'],
  ['--dsw-alias-bg-overlay', '#edf3fe', '#18233d', '#eaf0f8', '#1c202b', '#f0eadf', '#25221e'],
  ['--dsw-alias-label-primary', '#0d1526', '#f0f5ff', '#0e1420', '#f3f5f9', '#191714', '#f4f0e8'],
  ['--dsw-alias-label-secondary', '#31415c', '#b7c7ea', '#334155', '#bcc4d4', '#3e3a33', '#d0c9bc'],
  ['--dsw-alias-label-tertiary', '#485a78', '#89a0cf', '#4e5d75', '#8c96ab', '#5e584e', '#a59e91'],
  ['--dsw-alias-link', '#1a52d6', '#72b6ff', '#1d56d8', '#78adff', '#a53f20', '#eb9678'],
  ['--dsw-alias-border-l1', 'rgba(26,82,214,.08)', 'rgba(120,178,255,.09)', 'rgba(15,23,42,.07)', 'rgba(206,220,248,.07)', 'rgba(42,32,20,.07)', 'rgba(246,238,224,.07)'],
  ['--dsw-alias-border-l2', 'rgba(26,82,214,.14)', 'rgba(120,178,255,.16)', 'rgba(15,23,42,.12)', 'rgba(206,220,248,.13)', 'rgba(42,32,20,.12)', 'rgba(246,238,224,.12)'],
  ['--dsw-alias-border-l3', 'rgba(49,134,255,.24)', 'rgba(104,174,255,.28)', 'rgba(37,99,235,.18)', 'rgba(148,188,255,.22)', 'rgba(165,63,32,.18)', 'rgba(235,150,120,.20)'],
  ['--dsw-alias-interactive-bg-hover', 'rgba(49,134,255,.07)', 'rgba(104,174,255,.10)', 'rgba(37,99,235,.06)', 'rgba(180,206,255,.07)', 'rgba(165,63,32,.06)', 'rgba(245,236,220,.07)'],
  ['--dsw-alias-interactive-bg-active', 'rgba(49,134,255,.13)', 'rgba(104,174,255,.18)', 'rgba(37,99,235,.11)', 'rgba(148,188,255,.14)', 'rgba(165,63,32,.10)', 'rgba(235,150,120,.13)'],
  ['--dsw-alias-state-business-primary', '#1c5ee0', '#58a6ff', '#2563eb', '#60a0ff', '#b54925', '#df7e5d'],
  ['--dsw-alias-brand-primary-new-colorprimary-new-color', '#2563eb', '#66b2ff', '#2563eb', '#6aa6ff', '#c96442', '#e28565'],
  ['--dsw-alias-button-info-fill', '#1d5ee0', '#3b88ff', '#2563eb', '#4f91f7', '#b54925', '#d97757'],
  ['--dsw-alias-button-info-hover', '#164cc0', '#63a6ff', '#1d4ed8', '#6da6ff', '#9a3c1d', '#eb9375'],
  ['--dsw-alias-button-elevated-fill', '#ffffff', '#141e36', '#ffffff', '#181c26', '#ffffff', '#211f1b'],
  ['--dsw-alias-trajectory-accent', '#3b82f6', '#72b6ff', '#3b78e7', '#6da6ff', '#c96442', '#eb9678'],
  ['--dsw-specific-bubble', '#e4eeff', '#15223d', '#e8f0fc', '#191f2d', '#f0ebe0', '#23201c'],
  ['--dsw-specific-bubble-highlight', '#cfe1ff', '#1e3158', '#d5e4fa', '#242c40', '#e6ded0', '#2d2924'],
  ['--dsw-alias-markdown-code-block', '#eaf1fd', '#060a14', '#ecf1f8', '#08090d', '#f0eae0', '#0e0d0c'],
  ['--dsw-alias-markdown-code-block-banner', '#e1eaf9', '#0e1526', '#e3ebf5', '#11141c', '#e8e1d3', '#171614'],
  ['--dsw-alias-markdown-inline-code', '#e6effc', '#17233b', '#e7eef7', '#1c202c', '#eee8dc', '#24211d'],
  ['--shiki-token-keyword', '#1d4ed8', '#86bcff', '#2563eb', '#8db8ff', '#9f3a1b', '#ee9e80'],
  ['--shiki-token-function', '#6d28d9', '#c7a6ff', '#6a3fb8', '#d4b4ff', '#7c4b14', '#ecc07a'],
  ['--shiki-token-string', '#157347', '#67dda6', '#1c6b47', '#78cfa2', '#276b49', '#82c89f'],
] as const

function tokensFor(column: 1 | 3 | 5): ThemeTokenOverrides {
  const darkColumn = (column + 1) as 2 | 4 | 6
  return Object.fromEntries(rows.map(row => [row[0], { light: row[column], dark: row[darkColumn] }]))
}

export const presetTokens = {
  'gemini-optical': tokensFor(1),
  'prism-titanium': tokensFor(3),
  'editorial-warm': tokensFor(5),
} satisfies Record<Exclude<ThemePresetId, 'dsh-native'>, ThemeTokenOverrides>
