/** Localized copy shared by AGY activity rows, cards and the subagents panel. */
export const ACTIVITY_EN = {
  'tool.subagentTitle': 'Spawn subagent',
  'tool.subagentRole': 'Role',
  'tool.subagentType': 'Type',
  'tool.subagentPrompt': 'Task',
  'tool.subagentDispatched': 'Dispatched',
  'tool.subagentWait': 'Antigravity waits for this subagent inside the same reply.',
  'tool.subagentDuration': 'Call {duration}',
  'tool.subagentDetails': 'Subagent call details',
  'tool.inspect': 'Inspect',
  'notice.resumed': 'Antigravity continued',
  'notice.role': 'subagent "{role}" reported an update',
  'notice.wait': 'waited {duration}',
  'duration.seconds': '{seconds}s',
  'duration.minutes': '{minutes}m {seconds}s',
} as const

export const ACTIVITY_ZH = {
  'tool.subagentTitle': '派生子代理',
  'tool.subagentRole': '角色',
  'tool.subagentType': '类型',
  'tool.subagentPrompt': '任务',
  'tool.subagentDispatched': '已派出',
  'tool.subagentWait': 'Antigravity 在同一条回复内等待该子代理返回。',
  'tool.subagentDuration': '调用 {duration}',
  'tool.subagentDetails': '子代理调用详情',
  'tool.inspect': '检视',
  'notice.resumed': 'Antigravity 继续本轮回复',
  'notice.role': '子代理「{role}」有更新',
  'notice.wait': '等待 {duration}',
  'duration.seconds': '{seconds} 秒',
  'duration.minutes': '{minutes} 分 {seconds} 秒',
} satisfies Record<keyof typeof ACTIVITY_EN, string>
