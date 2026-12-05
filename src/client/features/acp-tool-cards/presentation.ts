import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { ToolCallOwnerProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { AcpToolPresentationMeta } from '../../../shared/contracts.js'
import type { AgyTranslate } from '../../messages.js'

export type AcpCardProps = ToolCallOwnerProps & { t: AgyTranslate }
export const PREVIEW_LIMIT = 16_000

export interface AcpToolImageView {
  readonly attachment?: ImageAttachmentRef
  readonly dataUrl?: string
  readonly savedPath?: string
  readonly name?: string
  readonly mimeType?: string
}

export interface AcpToolResourceView {
  readonly uri: string
  readonly label: string
  readonly mimeType?: string
  readonly path?: string
}

export interface AcpSubagentSummaryView {
  readonly agentType?: string
  readonly prompt?: string
}

export interface AcpSwarmSummaryView {
  readonly action?: string
  readonly target?: string
  readonly brief?: string
}

interface ExtendedMeta extends Partial<AcpToolPresentationMeta> {
  readonly toolName?: string
  readonly images?: readonly {
    readonly data?: string
    readonly mimeType?: string
    readonly savedPath?: string
    readonly uri?: string
    readonly name?: string
  }[]
  readonly resources?: readonly {
    readonly uri?: string
    readonly name?: string
    readonly title?: string
    readonly mimeType?: string
    readonly path?: string
  }[]
}

export function readPresentation({ phase, block, toolName }: ToolCallOwnerProps) {
  const meta = phase === 'result' && block.meta !== null && typeof block.meta === 'object'
    ? block.meta as ExtendedMeta : undefined
  const input = record(meta?.rawInput ?? block.args.value('input'))
  const rawOutputObj = record(meta?.rawOutput)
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

  const rawTitle = string(meta?.title) ?? (block.args.textPrefix('title', 240)?.trim() || toolName)
  const acpToolName = string(meta?.toolName)

  const path = field(input, 'path', 'file_path', 'filePath', 'file')
  const locations: { path: string; line?: number }[] = []
  const seenPaths = new Set<string>()
  const pushLocation = (locPath: string | undefined, line?: number) => {
    if (!locPath || seenPaths.has(locPath)) return
    seenPaths.add(locPath)
    locations.push({ path: locPath, ...(line !== undefined ? { line } : {}) })
  }

  if (Array.isArray(meta?.locations)) {
    for (const item of meta.locations.slice(0, 20)) {
      if (typeof item?.path === 'string' && item.path) {
        pushLocation(item.path, validLine(item.line))
      }
    }
  }
  if (locations.length === 0 && path) pushLocation(path, validLine(input?.line))

  // Extract savedTo / artifact file paths from rawOutput when present (e.g. image-gen / subagents).
  const savedToPath = field(rawOutputObj, 'savedTo', 'savedPath', 'imagePath', 'artifactPath')
  if (savedToPath) pushLocation(savedToPath)

  // Extract durable image attachments + fallback base64/path images.
  const images: AcpToolImageView[] = []
  const attachmentRefs: ImageAttachmentRef[] = []
  if (phase === 'result') {
    for (const segment of block.content) {
      if (segment.type === 'image' && segment.attachment) {
        attachmentRefs.push(segment.attachment)
      }
    }
  }
  const metaImages = Array.isArray(meta?.images) ? meta.images : []
  for (const img of metaImages) {
    if (img?.savedPath) pushLocation(img.savedPath)
  }
  if (attachmentRefs.length > 0) {
    attachmentRefs.forEach((attachment, index) => {
      const metaImg = metaImages[index]
      images.push({
        attachment,
        ...(metaImg?.savedPath ? { savedPath: metaImg.savedPath } : {}),
        ...(metaImg?.name ? { name: metaImg.name } : {}),
        mimeType: attachment.mediaType,
      })
    })
  } else {
    for (const img of metaImages) {
      if (!img) continue
      const mimeType = string(img.mimeType) ?? 'image/png'
      const dataUrl = typeof img.data === 'string' && img.data.length > 0
        ? (img.data.startsWith('data:') ? img.data : `data:${mimeType};base64,${img.data}`)
        : undefined
      if (dataUrl || img.savedPath) {
        images.push({
          ...(dataUrl ? { dataUrl } : {}),
          ...(img.savedPath ? { savedPath: img.savedPath } : {}),
          ...(img.name ? { name: img.name } : {}),
          mimeType,
        })
      }
    }
  }

  // Extract resource_link / resource artifacts.
  const resources: AcpToolResourceView[] = []
  const seenUris = new Set<string>()
  const pushResource = (res: AcpToolResourceView) => {
    if (!res.uri || seenUris.has(res.uri)) return
    seenUris.add(res.uri)
    resources.push(res)
  }
  if (Array.isArray(meta?.resources)) {
    for (const res of meta.resources) {
      const uri = string(res?.uri)
      if (!uri) continue
      const resPath = string(res?.path) ?? fileUriToPath(uri)
      const label = string(res?.title) ?? string(res?.name) ?? resPath ?? uri
      pushResource({
        uri,
        label,
        ...(string(res?.mimeType) ? { mimeType: string(res?.mimeType) } : {}),
        ...(resPath ? { path: resPath } : {}),
      })
    }
  }
  if (savedToPath && !seenUris.has(savedToPath) && !seenUris.has(`file://${savedToPath}`)) {
    pushResource({
      uri: `file://${savedToPath}`,
      label: basenameOf(savedToPath),
      path: savedToPath,
    })
  }

  // Extract invoke_subagent & swarm call metadata.
  const subagent = extractSubagentSummary(acpToolName, rawTitle, input)
  const swarm = extractSwarmSummary(acpToolName, rawTitle, input)

  let kind = string(meta?.kind) ?? toolName.replace(/^acp_/, '')
  if (subagent && (kind === 'other' || kind === 'subagent')) {
    kind = subagent.agentType ? `subagent · ${subagent.agentType}` : 'subagent'
  } else if (swarm && (kind === 'other' || kind === 'swarm')) {
    kind = swarm.action ? `swarm · ${swarm.action}` : (acpToolName ?? 'swarm')
  } else if (acpToolName && kind === 'other') {
    kind = acpToolName
  }

  const diff = meta?.diff
  return {
    title: rawTitle,
    status,
    locations,
    kind,
    command: string(meta?.command) ?? field(input, 'command', 'Command', 'cmd'),
    cwd: string(meta?.cwd) ?? field(input, 'cwd', 'Cwd', 'workdir'),
    output: string(meta?.outputText) ?? string(meta?.rawOutput) ?? textContent(),
    diff: typeof diff?.path === 'string' && typeof diff.newText === 'string'
      ? { path: diff.path, oldText: typeof diff.oldText === 'string' ? diff.oldText : null, newText: diff.newText }
      : undefined,
    images,
    resources,
    subagent,
    swarm,
  }
}

function extractSubagentSummary(
  acpToolName: string | undefined,
  title: string,
  input: Record<string, unknown> | undefined,
): AcpSubagentSummaryView | undefined {
  const agentType = field(
    input,
    'TypeName', 'Role', 'SubagentType', 'agentName', 'agent_name',
    'subagentType', 'subagent_type', 'subagent', 'agent', 'type',
  )
  const prompt = field(
    input,
    'Prompt', 'Task', 'prompt', 'task', 'instruction', 'description', 'query', 'message',
  )
  const isSubagent = acpToolName === 'invoke_subagent'
    || title.toLowerCase().includes('invoke_subagent')
    || /\bsubagent\b/i.test(title)
    || Boolean(field(input, 'TypeName', 'Role', 'SubagentType', 'subagent', 'subagentType', 'subagent_type', 'agentName', 'agent_name'))
  if (!isSubagent) return undefined
  return {
    ...(agentType ? { agentType } : {}),
    ...(prompt ? { prompt: truncateInline(prompt, 240) } : {}),
  }
}

function extractSwarmSummary(
  acpToolName: string | undefined,
  title: string,
  input: Record<string, unknown> | undefined,
): AcpSwarmSummaryView | undefined {
  const isSwarmTool = acpToolName === 'swarm'
    || acpToolName === 'post_message'
    || acpToolName === 'read_board'
    || acpToolName === 'swarm_wait'
    || /\bswarm\b/i.test(title)
  if (!isSwarmTool) return undefined
  const action = field(input, 'action') ?? (acpToolName && acpToolName !== 'swarm' ? acpToolName : undefined)
  const target = field(input, 'name', 'title')
  const brief = field(input, 'brief', 'text')
  return {
    ...(action ? { action } : {}),
    ...(target ? { target } : {}),
    ...(brief ? { brief: truncateInline(brief, 240) } : {}),
  }
}

function truncateInline(value: string, maxLen: number): string {
  const normalized = value.replace(/\s+/g, ' ').trim()
  if (normalized.length <= maxLen) return normalized
  return `${normalized.slice(0, maxLen - 1)}…`
}

function fileUriToPath(uri: string): string | undefined {
  if (!uri.startsWith('file://')) return undefined
  try {
    return decodeURIComponent(new URL(uri).pathname)
  } catch {
    return uri.slice('file://'.length)
  }
}

function basenameOf(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) || filePath : filePath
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
