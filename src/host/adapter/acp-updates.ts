/** Normalize ACP updates to the facts the DSH journal consumes. */
import type { SessionUpdate, ToolCall, ToolCallUpdate } from '@agentclientprotocol/sdk'
import { extractContentText, parseUsageUpdate } from '../acp/turn-helpers.js'

export interface NormalizedDshTodoItem {
  readonly content: string
  readonly status: 'pending' | 'in_progress' | 'completed'
}

function asRecord(val: unknown): Record<string, unknown> | undefined {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : undefined
}

function pickString(obj: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!obj) return undefined
  for (const key of keys) {
    const v = obj[key]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return undefined
}

/**
 * Normalize ACP `plan` / `plan_update` entries or `todo_write` arrays into DSH's
 * closed 3-value `TodoPanel` schema (`pending | in_progress | completed`),
 * deduplicating by trimmed `content`.
 */
export function normalizeTodoList(raw: unknown): NormalizedDshTodoItem[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: NormalizedDshTodoItem[] = []
  for (const item of raw) {
    const rec = asRecord(item)
    if (!rec) continue
    const content = pickString(rec, ['content', 'title', 'text', 'description'])
    if (!content || seen.has(content)) continue
    seen.add(content)
    const rawStatus = typeof rec.status === 'string' ? rec.status.trim().toLowerCase() : 'pending'
    const status: NormalizedDshTodoItem['status'] =
      rawStatus === 'completed' || rawStatus === 'done' || rawStatus === 'cancelled' || rawStatus === 'canceled'
        ? 'completed'
        : rawStatus === 'in_progress' || rawStatus === 'running' || rawStatus === 'active'
          ? 'in_progress'
          : 'pending'
    out.push({ content, status })
  }
  return out
}

export type AcpJournalUpdate =
  | { kind: 'text' | 'reasoning'; text: string }
  | { kind: 'declared'; call: ToolCall }
  | { kind: 'changed'; call: ToolCallUpdate }
  | { kind: 'occupancy'; used: number; size: number }
  | { kind: 'plan'; todos: NormalizedDshTodoItem[] }

export function normalizeAcpUpdate(update: SessionUpdate): AcpJournalUpdate | undefined {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk': return { kind: 'text', text: extractContentText(update.content) }
    case 'agent_thought_chunk': return { kind: 'reasoning', text: extractContentText(update.content) }
    case 'tool_call': return { kind: 'declared', call: update }
    case 'tool_call_update': return { kind: 'changed', call: update }
    case 'usage_update': {
      const occupancy = parseUsageUpdate(update)
      return occupancy && { kind: 'occupancy', ...occupancy }
    }
    default: {
      const plan = update as { sessionUpdate: string; entries?: unknown }
      if (plan.sessionUpdate === 'plan_removed') return { kind: 'plan', todos: [] }
      if ((plan.sessionUpdate === 'plan' || plan.sessionUpdate === 'plan_update') && Array.isArray(plan.entries)) {
        return { kind: 'plan', todos: normalizeTodoList(plan.entries) }
      }
      return undefined
    }
  }
}

/** Existing ACP todo tool commands may carry an explicit replacement list. */
export function todoFromTool(name: string, args: unknown): { todos: NormalizedDshTodoItem[] } | undefined {
  if (name !== 'todo_write') return undefined
  const input = asRecord(args)
  const todos = normalizeTodoList(input?.todos ?? input?.items)
  return todos.length > 0 ? { todos } : undefined
}
