/** Original light/dark palettes, in Gemini / Titanium / Editorial column order. */
import type { ThemeTokenOverrides } from '@deepseek-ai/dsh-client-ui-theme/client'
import type { ThemePresetId } from '../../../shared/constants.js'

const rows = [
  ['--dsw-alias-bg-base', '#f5f8fe', '#0b0f1a', '#f4f7fb', '#0e0e11', '#f6f4ee', '#141413'],
  ['--dsw-specific-sidebar-fill', '#eaf0fb', '#070a12', '#e8eef6', '#09090b', '#ebe6dc', '#10100f'],
  ['--dsw-alias-bg-layer-1', '#ffffff', '#121826', '#ffffff', '#151519', '#ffffff', '#1b1a18'],
  ['--dsw-alias-bg-layer-2', '#eef3fc', '#182033', '#edf2f9', '#1c1c21', '#f1eee5', '#22201d'],
  ['--dsw-alias-bg-layer-3', '#e2eaf8', '#202a42', '#e1e9f4', '#24242b', '#e5e0d3', '#2a2824'],
  ['--dsw-specific-input-major', '#ffffff', '#141b2c', '#ffffff', '#16161b', '#ffffff', '#1d1b19'],
  ['--dsw-alias-card-fill', '#ffffff', '#131a29', '#ffffff', '#151519', '#fcfbf7', '#1c1a18'],
  ['--dsw-alias-card-fill-hover', '#f2f6fd', '#1a2336', '#f0f4fa', '#1c1c22', '#f5f2ea', '#23211e'],
  ['--dsw-alias-bg-overlay', '#eef3fb', '#1c2538', '#e9eff8', '#202028', '#efeae0', '#252320'],
  ['--dsw-alias-label-primary', '#0f172a', '#eef2ff', '#0f172a', '#f2f2f5', '#181715', '#f2efe9'],
  ['--dsw-alias-label-secondary', '#334155', '#b8c4e0', '#334155', '#bdbdc8', '#3c3934', '#cec8bc'],
  ['--dsw-alias-label-tertiary', '#4b5a72', '#8d9ec4', '#4f5e74', '#8f8f9c', '#5c574e', '#a39e93'],
  // Slightly deeper light editorial link: 4.78:1 on its layer-3 fill.
  ['--dsw-alias-link', '#1d4ed8', '#7cb3ff', '#1d4ed8', '#7aa7f8', '#a53f20', '#e59377'],
  ['--dsw-alias-border-l1', 'rgba(15,23,42,.06)', 'rgba(148,180,255,.07)', 'rgba(15,23,42,.06)', 'rgba(255,255,255,.06)', 'rgba(42,32,20,.06)', 'rgba(245,240,230,.06)'],
  ['--dsw-alias-border-l2', 'rgba(15,23,42,.11)', 'rgba(148,180,255,.13)', 'rgba(15,23,42,.11)', 'rgba(255,255,255,.11)', 'rgba(42,32,20,.11)', 'rgba(245,240,230,.11)'],
  ['--dsw-alias-border-l3', 'rgba(29,78,216,.18)', 'rgba(124,179,255,.20)', 'rgba(15,23,42,.15)', 'rgba(255,255,255,.16)', 'rgba(42,32,20,.16)', 'rgba(245,240,230,.16)'],
  ['--dsw-alias-interactive-bg-hover', 'rgba(29,78,216,.06)', 'rgba(124,179,255,.08)', 'rgba(15,23,42,.05)', 'rgba(255,255,255,.06)', 'rgba(42,32,20,.05)', 'rgba(245,240,230,.06)'],
  ['--dsw-alias-interactive-bg-active', 'rgba(29,78,216,.11)', 'rgba(124,179,255,.14)', 'rgba(37,99,235,.09)', 'rgba(255,255,255,.11)', 'rgba(42,32,20,.09)', 'rgba(245,240,230,.10)'],
  ['--dsw-alias-state-business-primary', '#1d5fd6', '#5ea3ff', '#2563eb', '#5b89d6', '#b54925', '#d97757'],
  ['--dsw-alias-brand-primary-new-colorprimary-new-color', '#2563eb', '#66a8ff', '#2563eb', '#669df6', '#c96442', '#d97757'],
  ['--dsw-alias-button-info-fill', '#1d5fd6', '#4c8df6', '#2563eb', '#5b89d6', '#b54925', '#d97757'],
  ['--dsw-alias-button-info-hover', '#174eb3', '#73a8ff', '#1d4ed8', '#7aa4e6', '#9a3c1d', '#e58e71'],
  ['--dsw-alias-button-elevated-fill', '#ffffff', '#182033', '#ffffff', '#191a21', '#ffffff', '#211f1c'],
  ['--dsw-alias-trajectory-accent', '#4c8df6', '#7cb3ff', '#3b78e7', '#669df6', '#c96442', '#e59377'],
  ['--dsw-specific-bubble', '#e7effc', '#162036', '#eaf1fb', '#1b1d24', '#efece2', '#22201d'],
  ['--dsw-specific-bubble-highlight', '#d4e4fb', '#202f4f', '#d8e5f8', '#262a36', '#e5dfd0', '#2c2924'],
  ['--dsw-alias-markdown-code-block', '#edf2fb', '#080c15', '#edf2f9', '#09090b', '#efeae0', '#0f0f0e'],
  ['--dsw-alias-markdown-code-block-banner', '#e5ecf8', '#101625', '#e6ecf5', '#131317', '#e7e1d4', '#181715'],
  ['--dsw-alias-markdown-inline-code', '#e9effa', '#192235', '#e9eef6', '#1e1e24', '#ede8dc', '#23211e'],
  ['--shiki-token-keyword', '#1d4ed8', '#8eb6ff', '#2563eb', '#8fb4ff', '#9f3a1b', '#eb9b7e'],
  ['--shiki-token-function', '#6d28d9', '#c4a5ff', '#6a3fb8', '#d6b4ff', '#7c4b14', '#e8bc78'],
  ['--shiki-token-string', '#157347', '#70d4a4', '#1c6b47', '#7cc9a0', '#276b49', '#7ec49b'],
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
