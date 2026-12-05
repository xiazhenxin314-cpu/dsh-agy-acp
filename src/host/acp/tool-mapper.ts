import { basename } from 'node:path'
import type { ToolCall, ToolCallContent, ToolCallUpdate, ToolKind } from '@agentclientprotocol/sdk'
import type { AcpProxyToolName } from '../../shared/constants.js'
import type { AcpToolPresentationMeta } from '../../shared/contracts.js'

export interface AcpExtractedImage {
  readonly data?: string
  readonly mimeType: string
  readonly savedPath?: string
  readonly uri?: string
  readonly name?: string
}

export interface AcpExtractedResource {
  readonly uri: string
  readonly name?: string
  readonly title?: string
  readonly mimeType?: string
  readonly path?: string
  readonly text?: string
}

export interface ExtendedAcpToolMeta extends AcpToolPresentationMeta {
  readonly toolName?: string
  readonly images?: readonly AcpExtractedImage[]
  readonly resources?: readonly AcpExtractedResource[]
}

export function mapAcpKindToProxyTool(kind: ToolKind | string | undefined | null): AcpProxyToolName {
  switch (kind) {
    case 'read':
      return 'acp_read'
    case 'edit':
    case 'delete':
    case 'move':
      return 'acp_edit'
    case 'execute':
      return 'acp_execute'
    case 'search':
      return 'acp_search'
    case 'fetch':
      return 'acp_fetch'
    case 'think':
      return 'acp_think'
    default:
      return 'acp_other'
  }
}

export interface MergedAcpToolState {
  readonly acpToolCallId: string
  kind: ToolKind | string
  title: string
  name?: string
  status: 'pending' | 'in_progress' | 'completed' | 'failed'
  content: ToolCallContent[]
  locations: { path: string; line?: number }[]
  rawInput?: unknown
  rawOutput?: unknown
}

export function createToolState(tc: ToolCall): MergedAcpToolState {
  return {
    acpToolCallId: tc.toolCallId,
    kind: tc.kind ?? 'other',
    title: tc.title || tc.name || 'ACP Tool',
    ...(tc.name ? { name: tc.name } : {}),
    status: tc.status ?? 'pending',
    content: tc.content ? [...tc.content] : [],
    locations: (tc.locations ?? []).map((l) => ({
      path: l.path,
      ...(l.line != null ? { line: l.line } : {}),
    })),
    ...(tc.rawInput !== undefined ? { rawInput: tc.rawInput } : {}),
    ...(tc.rawOutput !== undefined ? { rawOutput: tc.rawOutput } : {}),
  }
}

export function applyToolUpdate(state: MergedAcpToolState, upd: ToolCallUpdate): void {
  if (upd.kind != null) state.kind = upd.kind
  if (upd.title != null) state.title = upd.title
  if (upd.name != null) state.name = upd.name
  if (upd.status != null) state.status = upd.status
  if (upd.content != null) state.content = [...upd.content]
  if (upd.locations != null) {
    state.locations = upd.locations.map((l) => ({
      path: l.path,
      ...(l.line != null ? { line: l.line } : {}),
    }))
  }
  if (upd.rawInput !== undefined) state.rawInput = upd.rawInput
  if (upd.rawOutput !== undefined) state.rawOutput = upd.rawOutput
}

function extractCommand(rawInput: unknown, title: string): string | undefined {
  if (rawInput && typeof rawInput === 'object') {
    const obj = rawInput as Record<string, unknown>
    for (const k of ['command', 'CommandLine', 'cmd', 'script']) {
      if (typeof obj[k] === 'string' && obj[k].trim()) return obj[k]
    }
  }
  if (title.startsWith('$ ')) return title.slice(2)
  return undefined
}

function extractCwd(rawInput: unknown): string | undefined {
  if (rawInput && typeof rawInput === 'object') {
    const obj = rawInput as Record<string, unknown>
    for (const k of ['cwd', 'Cwd', 'workdir']) {
      if (typeof obj[k] === 'string' && obj[k].trim()) return obj[k]
    }
  }
  return undefined
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg)$/i

function guessImageMime(pathOrUri: string): string {
  const lower = pathOrUri.toLowerCase()
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.svg')) return 'image/svg+xml'
  return 'image/png'
}

function fileUriToPath(uri: string): string | undefined {
  if (!uri.startsWith('file://')) return undefined
  try {
    return decodeURIComponent(new URL(uri).pathname)
  } catch {
    return uri.slice('file://'.length)
  }
}

function isImagePathCandidate(p: string): boolean {
  const trimmed = p.trim()
  if (!trimmed || trimmed.length > 1024) return false
  return IMAGE_EXT_RE.test(trimmed.split('?')[0] ?? trimmed)
}

function isImageGeneratorTool(state: MergedAcpToolState): boolean {
  const name = (state.name ?? '').toLowerCase()
  const title = state.title.toLowerCase()
  if (name.includes('image') || name === 'generate_image' || name === 'generate_images' || name === 'edit_image') {
    return true
  }
  if (name === 'invoke_subagent') {
    const raw = state.rawInput
    if (raw && typeof raw === 'object') {
      const serialized = JSON.stringify(raw).toLowerCase()
      if (serialized.includes('image-generator') || serialized.includes('image_generator')) return true
    }
    if (title.includes('image')) return true
  }
  return title.includes('image-generator') || title.includes('generate_image')
}

function extractImagesAndResources(state: MergedAcpToolState): {
  images: AcpExtractedImage[]
  resources: AcpExtractedResource[]
} {
  const images: AcpExtractedImage[] = []
  const resources: AcpExtractedResource[] = []
  const seenImageKeys = new Set<string>()
  const seenResourceUris = new Set<string>()

  const pushImage = (img: AcpExtractedImage): void => {
    const key = img.savedPath
      ? `path:${img.savedPath}`
      : img.uri
        ? `uri:${img.uri}`
        : img.data
          ? `data:${img.mimeType}:${img.data.slice(0, 64)}:${img.data.length}`
          : ''
    if (!key || seenImageKeys.has(key)) return
    seenImageKeys.add(key)
    images.push(img)
  }

  const pushResource = (res: AcpExtractedResource): void => {
    if (!res.uri || seenResourceUris.has(res.uri)) return
    seenResourceUris.add(res.uri)
    resources.push(res)
  }

  const inspectContentBlock = (block: unknown): void => {
    if (!block || typeof block !== 'object') return
    const b = block as Record<string, unknown>
    if (b.type === 'image' && typeof b.data === 'string' && typeof b.mimeType === 'string') {
      const uri = typeof b.uri === 'string' ? b.uri : undefined
      const savedPath = uri ? fileUriToPath(uri) : undefined
      pushImage({
        data: b.data,
        mimeType: b.mimeType,
        ...(savedPath ? { savedPath } : {}),
        ...(uri ? { uri } : {}),
      })
      return
    }
    if (b.type === 'resource_link' && typeof b.uri === 'string') {
      const mimeType = typeof b.mimeType === 'string' ? b.mimeType : undefined
      const name = typeof b.name === 'string' ? b.name : undefined
      const title = typeof b.title === 'string' ? b.title : undefined
      const resPath = fileUriToPath(b.uri) ?? (b.uri.startsWith('/') ? b.uri : undefined)
      pushResource({
        uri: b.uri,
        ...(name ? { name } : {}),
        ...(title ? { title } : {}),
        ...(mimeType ? { mimeType } : {}),
        ...(resPath ? { path: resPath } : {}),
      })
      if (mimeType?.startsWith('image/') || isImagePathCandidate(b.uri)) {
        const savedPath = fileUriToPath(b.uri) ?? (b.uri.startsWith('/') ? b.uri : undefined)
        pushImage({
          mimeType: mimeType ?? guessImageMime(b.uri),
          uri: b.uri,
          ...(savedPath ? { savedPath } : {}),
          ...(name || title ? { name: title ?? name } : {}),
        })
      }
      return
    }
    if (b.type === 'resource' && b.resource && typeof b.resource === 'object') {
      const r = b.resource as Record<string, unknown>
      if (typeof r.uri !== 'string') return
      const mimeType = typeof r.mimeType === 'string' ? r.mimeType : undefined
      const text = typeof r.text === 'string' ? r.text : undefined
      const resPath = fileUriToPath(r.uri) ?? (r.uri.startsWith('/') ? r.uri : undefined)
      pushResource({
        uri: r.uri,
        ...(mimeType ? { mimeType } : {}),
        ...(resPath ? { path: resPath } : {}),
        ...(text !== undefined ? { text } : {}),
      })
      if (typeof r.blob === 'string' && mimeType?.startsWith('image/')) {
        const savedPath = fileUriToPath(r.uri)
        pushImage({
          data: r.blob,
          mimeType,
          uri: r.uri,
          ...(savedPath ? { savedPath } : {}),
        })
      }
    }
  }

  for (const item of state.content) {
    if (item.type === 'content') {
      inspectContentBlock(item.content)
    } else {
      inspectContentBlock(item)
    }
  }

  const imageGenContext = isImageGeneratorTool(state)
  const inspectRawValue = (val: unknown, depth = 0): void => {
    if (depth > 5 || val == null) return
    if (typeof val === 'string') {
      // Detect markdown images or explicit brain/image artifact paths in tool output text.
      const mdImageRe = /!\[([^\]]*)\]\(([^)\s]+)\)/g
      let m: RegExpExecArray | null
      while ((m = mdImageRe.exec(val)) !== null) {
        const target = m[2] ?? ''
        if (isImagePathCandidate(target)) {
          const savedPath = fileUriToPath(target) ?? (target.startsWith('/') ? target : undefined)
          pushImage({
            mimeType: guessImageMime(target),
            ...(savedPath ? { savedPath } : { uri: target }),
            ...(m[1] ? { name: m[1] } : savedPath ? { name: basename(savedPath) } : {}),
          })
        }
      }
      const absImageRe = /(?:file:\/\/)?(\/[^\s"'`<>()]+?\.(?:png|jpe?g|webp|gif))/gi
      while ((m = absImageRe.exec(val)) !== null) {
        const p = m[1] ?? ''
        if (imageGenContext || p.includes('/.gemini/') || p.includes('/brain/')) {
          pushImage({
            mimeType: guessImageMime(p),
            savedPath: p,
            name: basename(p),
          })
        }
      }
      return
    }
    if (Array.isArray(val)) {
      for (const el of val) inspectRawValue(el, depth + 1)
      return
    }
    if (typeof val === 'object') {
      const obj = val as Record<string, unknown>
      if (obj.type === 'image' || obj.type === 'resource_link' || obj.type === 'resource') {
        inspectContentBlock(obj)
      }
      if (typeof obj.data === 'string' && typeof obj.mimeType === 'string' && obj.mimeType.startsWith('image/')) {
        pushImage({
          data: obj.data,
          mimeType: obj.mimeType,
          ...(typeof obj.savedPath === 'string' ? { savedPath: obj.savedPath } : {}),
          ...(typeof obj.path === 'string' ? { savedPath: obj.path } : {}),
          ...(typeof obj.uri === 'string' ? { uri: obj.uri } : {}),
          ...(typeof obj.name === 'string' ? { name: obj.name } : {}),
        })
      }
      for (const key of ['savedTo', 'savedPath', 'imagePath', 'outputPath', 'artifactPath', 'filePath', 'path']) {
        const candidate = obj[key]
        if (typeof candidate === 'string' && isImagePathCandidate(candidate)) {
          if (imageGenContext || key !== 'path' || candidate.includes('/brain/')) {
            const savedPath = fileUriToPath(candidate) ?? candidate
            pushImage({
              mimeType: guessImageMime(savedPath),
              savedPath,
              name: basename(savedPath),
            })
          }
        }
      }
      for (const childKey of ['content', 'images', 'image', 'artifacts', 'files', 'result', 'output']) {
        if (childKey in obj) inspectRawValue(obj[childKey], depth + 1)
      }
    }
  }

  inspectRawValue(state.rawOutput)

  return { images, resources }
}

function extractTextFromContent(content: readonly ToolCallContent[], rawOutput: unknown): string {
  const parts: string[] = []
  const fallbackParts: string[] = []
  for (const item of content) {
    if (item.type === 'content') {
      if (item.content.type === 'text') {
        parts.push(item.content.text)
      } else if (item.content.type === 'resource_link') {
        fallbackParts.push(`[resource: ${item.content.title ?? item.content.name ?? item.content.uri}]`)
      } else if (item.content.type === 'resource') {
        if ('text' in item.content.resource) {
          parts.push(item.content.resource.text)
        } else {
          fallbackParts.push(`[resource: ${item.content.resource.uri}]`)
        }
      } else if (item.content.type === 'image') {
        fallbackParts.push(`[image: ${item.content.mimeType}]`)
      }
    } else if (item.type === 'diff') {
      parts.push(`Modified ${item.path}`)
    } else if (item.type === 'terminal') {
      parts.push(`[terminal:${item.terminalId}]`)
    }
  }
  if (parts.length > 0) return parts.join('\n')
  if (typeof rawOutput === 'string') return rawOutput
  if (rawOutput !== undefined) {
    try {
      return JSON.stringify(rawOutput, null, 2)
    } catch {
      return String(rawOutput)
    }
  }
  if (fallbackParts.length > 0) return fallbackParts.join('\n')
  return ''
}

function extractDiff(content: readonly ToolCallContent[]): AcpToolPresentationMeta['diff'] | undefined {
  for (const item of content) {
    if (item.type === 'diff') {
      return {
        path: item.path,
        oldText: item.oldText ?? null,
        newText: item.newText,
      }
    }
  }
  return undefined
}

export function buildPresentationMeta(state: MergedAcpToolState): ExtendedAcpToolMeta {
  const proxyTool = mapAcpKindToProxyTool(state.kind)
  const command = extractCommand(state.rawInput, state.title)
  const cwd = extractCwd(state.rawInput)
  const diff = extractDiff(state.content)
  const outputText = extractTextFromContent(state.content, state.rawOutput)
  const { images, resources } = extractImagesAndResources(state)

  return {
    proxyTool,
    acpToolCallId: state.acpToolCallId,
    kind: String(state.kind),
    title: state.title,
    status: state.status,
    ...(state.name ? { toolName: state.name } : {}),
    ...(command ? { command } : {}),
    ...(cwd ? { cwd } : {}),
    ...(state.locations.length > 0 ? { locations: state.locations } : {}),
    ...(diff ? { diff } : {}),
    ...(outputText ? { outputText } : {}),
    ...(state.rawInput !== undefined ? { rawInput: state.rawInput } : {}),
    ...(state.rawOutput !== undefined ? { rawOutput: state.rawOutput } : {}),
    ...(images.length > 0 ? { images } : {}),
    ...(resources.length > 0 ? { resources } : {}),
  }
}
