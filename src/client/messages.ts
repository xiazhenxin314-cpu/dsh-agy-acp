import type { Context } from '@deepseek-ai/cordis'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'

export const LOCALE_NS = 'agy-acp'

const en = {
  'engine.useAgy': 'Use AGY for this session',
  'engine.locked': 'Locked to {current} · Start a new {target} session',
  'engine.confirmTitle': 'Session locked to {current}',
  'engine.confirmDesc': 'Cross-engine switching is locked after Turn 1. Start a fresh {target} session?',
  'engine.confirmCancel': 'Stay here',
  'engine.confirmStart': 'New {target} session',
  'engine.currentLocked': 'Engine locked to {current}',
  'engine.current': 'Engine: {current}',
  'engine.unavailable': 'Engine switching isn’t available in this session.',
  'engine.noModel': 'No default model is available for the other engine.',
  'engine.noWorkspace': 'Open a workspace session to start a new session with the other engine.',
  'engine.navigationChanged': 'The active session changed before the switch completed.',
  'engine.switchFailed': 'Couldn’t switch engines. Check the model selection and try again.',
  'engine.statusFailed': 'Couldn’t load AGY status.',
  'theme.title': 'AGY appearance',
  'theme.preset': 'Preset',
  'theme.choose': 'Choose theme · {theme}',
  'theme.autoLink': 'Link theme to AGY sessions',
  'theme.autoPreset': 'AGY linked preset',
  'theme.follow': 'Follow theme rules',
  'theme.unavailable': 'Theme overrides aren’t available in this profile.',
  'theme.saveFailed': 'Theme wasn’t saved. Restored the previous setting.',
  'theme.dsh-native': 'DSH native',
  'theme.gemini-optical': 'Gemini Optical',
  'theme.prism-titanium': 'Prism Titanium',
  'theme.editorial-warm': 'Editorial Warm',
  'short.dsh-native': 'Native',
  'short.gemini-optical': 'Optical',
  'short.prism-titanium': 'Titanium',
  'short.editorial-warm': 'Editorial',
  'tool.pending': 'Preparing',
  'tool.in_progress': 'Running',
  'tool.completed': 'Completed',
  'tool.failed': 'Failed',
  'tool.preview': 'Preview',
  'tool.diff': 'File changes',
  'tool.output': 'Output',
  'tool.truncated': 'Preview truncated',
} as const

const zh = {
  'engine.useAgy': '此会话使用 AGY',
  'engine.locked': '已锁定为 {current} · 新建 {target} 会话',
  'engine.confirmTitle': '当前会话已锁定为 {current}',
  'engine.confirmDesc': '首轮发出后禁止跨阵营切换模型，是否用 {target} 开启新会话？',
  'engine.confirmCancel': '留在此处',
  'engine.confirmStart': '新建 {target} 会话',
  'engine.currentLocked': '引擎已锁定为 {current}',
  'engine.current': '引擎：{current}',
  'engine.unavailable': '此会话不支持切换引擎。',
  'engine.noModel': '另一引擎暂无可用的默认模型。',
  'engine.noWorkspace': '请先打开工作区会话，再用另一引擎新建会话。',
  'engine.navigationChanged': '切换完成前，当前会话已变更。',
  'engine.switchFailed': '无法切换引擎。请检查模型选择后重试。',
  'engine.statusFailed': '无法加载 AGY 状态。',
  'theme.title': 'AGY 外观',
  'theme.preset': '主题预设',
  'theme.choose': '选择主题 · {theme}',
  'theme.autoLink': '随 AGY 会话切换主题',
  'theme.autoPreset': 'AGY 联动主题',
  'theme.follow': '按主题规则显示',
  'theme.unavailable': '当前配置不支持覆盖主题。',
  'theme.saveFailed': '未能保存主题，已恢复上一项设置。',
  'theme.dsh-native': 'DSH 原生',
  'theme.gemini-optical': '双子光学',
  'theme.prism-titanium': '钛色棱镜',
  'theme.editorial-warm': '暖纸编辑',
  'short.dsh-native': '原生',
  'short.gemini-optical': '光学',
  'short.prism-titanium': '棱镜',
  'short.editorial-warm': '暖纸',
  'tool.pending': '准备中',
  'tool.in_progress': '运行中',
  'tool.completed': '已完成',
  'tool.failed': '失败',
  'tool.preview': '预览',
  'tool.diff': '文件改动',
  'tool.output': '输出',
  'tool.truncated': '预览已截断',
} satisfies Record<keyof typeof en, string>

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'agy-acp': keyof typeof en }
}

export type AgyTranslate = TranslateNS<typeof LOCALE_NS>

export function installMessages(ctx: Context) {
  ctx.effect(() => ctx.locale.register(LOCALE_NS, 'en', en), 'agy-acp: English messages')
  ctx.effect(() => ctx.locale.register(LOCALE_NS, 'zh', zh), 'agy-acp: Chinese messages')
}
