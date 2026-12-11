// Supplemental EN/ZH copy for collapsible model/tool drawers and quota threshold helpers.
export type QuotaLevel = 'ok' | 'warn' | 'low'

/**
 * Color threshold for remaining quota text:
 * - `> 50%`: `'ok'` (keep default neutral styling)
 * - `25% < pct <= 50%`: `'warn'` (amber/yellow)
 * - `0% <= pct <= 25%`: `'low'` (red)
 */
export function quotaLevelForPct(pct: number): QuotaLevel {
  if (pct > 50) return 'ok'
  if (pct > 25) return 'warn'
  return 'low'
}

export const SETTINGS_UX_MESSAGES_EN = {
  'settings.models.filterPlaceholder': 'Filter models or providers…',
  'settings.models.filterAll': 'All',
  'settings.models.filterEnabled': 'Enabled',
  'settings.models.noMatches': 'No models match “{query}”.',
  'settings.models.noEnabled': 'No DSH models are enabled yet.',
  'settings.models.clearFilter': 'Clear filter',
  'settings.models.configure': 'Configure',
  'settings.models.collapse': 'Collapse',
  'settings.models.save': 'Save',
  'settings.models.cancel': 'Cancel',
  'settings.models.selectedSummary': '{enabled}/{total} selected',
  'settings.models.availableCount': '{count} models',
} as const

export const SETTINGS_UX_MESSAGES_ZH = {
  'settings.models.filterPlaceholder': '筛选模型或供应商…',
  'settings.models.filterAll': '全部',
  'settings.models.filterEnabled': '已开启',
  'settings.models.noMatches': '没有匹配「{query}」的模型。',
  'settings.models.noEnabled': '当前尚未开启任何 DSH 模型。',
  'settings.models.clearFilter': '清空筛选',
  'settings.models.configure': '配置',
  'settings.models.collapse': '收起',
  'settings.models.save': '保存',
  'settings.models.cancel': '取消',
  'settings.models.selectedSummary': '已选 {enabled} / {total}',
  'settings.models.availableCount': '{count} 个可用模型',
} satisfies Record<keyof typeof SETTINGS_UX_MESSAGES_EN, string>
