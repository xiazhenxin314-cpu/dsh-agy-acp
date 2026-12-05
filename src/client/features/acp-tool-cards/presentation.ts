import type { ToolCallOwnerProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { AcpToolPresentationMeta } from '../../../shared/contracts.js'
import type { AgyTranslate } from '../../messages.js'

export type AcpCardProps = ToolCallOwnerProps & { t: AgyTranslate }
export const PREVIEW_LIMIT = 16_000

export function readPresentation({ phase, block, toolName }: ToolCallOwnerProps) {
  const meta = phase === 'result' && block.meta !== null && typeof block.meta === 'object'
    ? block.meta as Partial<AcpToolPresentationMeta> : undefined
  const input = record(meta?.rawInput ?? block.args.value('input'))
  const textContent = () => {
    if (phase !== 'result') return undefined
    let text = ''
    for (const segment of block.content) {
      if (segment.type !== 'text' || !segment.text) continue
      text += (text ? '\n' : '') + segment.text.slice(0, PREVIEW_LIMIT + 1 - text.length)
      if (text.length > PREVIEW_LIMIT) break
    }
    return text || block.error?.reason
  }
  const status: AcpToolPresentationMeta['status'] = phase === 'preparing' ? 'pending' : phase === 'start' ? 'in_progress'
    : block.isError || meta?.status === 'failed' ? 'failed' : 'completed'
  const path = field(input, 'path', 'file_path', 'filePath', 'file')
  const locations: { path: string; line?: number }[] = []
  if (Array.isArray(meta?.locations)) {
    for (const item of meta.locations.slice(0, 20)) {
      if (typeof item?.path === 'string' && item.path) {
        locations.push({ path: item.path, line: validLine(item.line) })
      }
    }
  }
  if (locations.length === 0 && path) locations.push({ path, line: validLine(input?.line) })
  const diff = meta?.diff
  return {
    title: string(meta?.title) ?? (block.args.textPrefix('title', 240)?.trim() || toolName),
    status, locations,
    kind: string(meta?.kind) ?? toolName.replace(/^acp_/, ''),
    command: string(meta?.command) ?? field(input, 'command', 'Command', 'cmd'),
    cwd: string(meta?.cwd) ?? field(input, 'cwd', 'Cwd', 'workdir'),
    output: string(meta?.outputText) ?? string(meta?.rawOutput) ?? textContent(),
    diff: typeof diff?.path === 'string' && typeof diff.newText === 'string'
      ? { path: diff.path, oldText: typeof diff.oldText === 'string' ? diff.oldText : null, newText: diff.newText }
      : undefined,
  }
}

function record(value: unknown) {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : undefined
}

function string(value: unknown) {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function field(object: Record<string, unknown> | undefined, ...keys: string[]) {
  return keys.map(key => string(object?.[key])).find(Boolean)
}

function validLine(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}
