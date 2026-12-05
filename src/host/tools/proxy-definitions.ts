import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { ImageAttachmentRef, ImageMediaType } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { ACP_PROXY_TOOL_NAMES, type AcpProxyToolName } from '../../shared/constants.js'
import type { AcpToolPresentationMeta } from '../../shared/contracts.js'
import type { TurnBridgeManager } from '../acp/turn-bridge.js'
import { getOptionalService } from '../service-lookup.js'

const DESCRIPTIONS: Record<AcpProxyToolName, string> = {
  acp_read: 'Read-only file inspection executed natively by Antigravity ACP.',
  acp_edit: 'File modification or patch executed natively by Antigravity ACP.',
  acp_execute: 'Shell or process command executed natively by Antigravity ACP.',
  acp_search: 'Codebase or symbol search executed natively by Antigravity ACP.',
  acp_fetch: 'Web or external resource fetch executed natively by Antigravity ACP.',
  acp_think: 'Structured reasoning step executed natively by Antigravity ACP.',
  acp_other: 'General agent action executed natively by Antigravity ACP.',
}

const SUPPORTED_IMAGE_TYPES = new Set<ImageMediaType>([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
])

export interface ProxyImageArtifact {
  readonly data?: string
  readonly mimeType: string
  readonly savedPath?: string
  readonly uri?: string
  readonly name?: string
}

export interface ProxyResourceArtifact {
  readonly uri: string
  readonly title?: string
  readonly name?: string
  readonly mimeType?: string
  readonly path?: string
  readonly text?: string
}

interface ProxyOutputValue {
  readonly ok: boolean
  readonly meta: AcpToolPresentationMeta
  readonly attachments?: readonly ImageAttachmentRef[]
  readonly resources?: readonly ProxyResourceArtifact[]
}

interface AttachmentSaverLike {
  imageLimits?: { readonly mediaTypes?: readonly string[] }
  saveImage?(input: { data: Uint8Array; mediaType: ImageMediaType; name?: string }): Promise<ImageAttachmentRef>
}

interface PresentedFile {
  readonly path: string
  readonly description?: string
}

function normalizeImageMediaType(raw: string | undefined): ImageMediaType {
  const base = (raw ?? 'image/png').split(';')[0]?.trim().toLowerCase() ?? 'image/png'
  if (base === 'image/jpg') return 'image/jpeg'
  if (SUPPORTED_IMAGE_TYPES.has(base as ImageMediaType)) {
    return base as ImageMediaType
  }
  return 'image/png'
}

function decodeBase64Image(raw: string): Uint8Array | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const stripped = trimmed.startsWith('data:')
    ? trimmed.slice(trimmed.indexOf(',') + 1)
    : trimmed
  if (!stripped) return null
  try {
    const buf = Buffer.from(stripped, 'base64')
    return buf.byteLength > 0 ? new Uint8Array(buf) : null
  } catch {
    return null
  }
}

function extractImagesFromMeta(meta: AcpToolPresentationMeta): ProxyImageArtifact[] {
  const rawMeta = meta as unknown as { images?: unknown; rawOutput?: unknown }
  const out: ProxyImageArtifact[] = []
  const seen = new Set<string>()

  const pushImage = (item: unknown): void => {
    if (!item || typeof item !== 'object') return
    const rec = item as Record<string, unknown>
    const data = typeof rec.data === 'string' ? rec.data : undefined
    const mimeRaw = typeof rec.mimeType === 'string'
      ? rec.mimeType
      : typeof rec.mediaType === 'string'
        ? rec.mediaType
        : undefined
    const savedPath = typeof rec.savedPath === 'string'
      ? rec.savedPath
      : typeof rec.path === 'string'
        ? rec.path
        : undefined
    const uri = typeof rec.uri === 'string' ? rec.uri : undefined
    const name = typeof rec.name === 'string' ? rec.name : undefined
    if (!data && !savedPath && !uri) return
    const mimeType = normalizeImageMediaType(mimeRaw)
    const key = `${savedPath ?? uri ?? ''}|${mimeType}|${data ? data.slice(0, 64) : ''}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({
      ...(data ? { data } : {}),
      mimeType,
      ...(savedPath ? { savedPath } : {}),
      ...(uri ? { uri } : {}),
      ...(name ? { name } : {}),
    })
  }

  if (Array.isArray(rawMeta.images)) {
    for (const item of rawMeta.images) pushImage(item)
  }

  const rawOutput = rawMeta.rawOutput
  if (rawOutput && typeof rawOutput === 'object' && !Array.isArray(rawOutput)) {
    const ro = rawOutput as Record<string, unknown>
    if (Array.isArray(ro.images)) {
      for (const item of ro.images) pushImage(item)
    }
    if (Array.isArray(ro.content)) {
      for (const item of ro.content) {
        if (item && typeof item === 'object' && (item as Record<string, unknown>).type === 'image') {
          pushImage(item)
        }
      }
    }
  }

  return out
}

function extractResourcesFromMeta(meta: AcpToolPresentationMeta): ProxyResourceArtifact[] {
  const rawMeta = meta as unknown as { resources?: unknown; rawOutput?: unknown }
  const out: ProxyResourceArtifact[] = []
  const seen = new Set<string>()

  const pushResource = (item: unknown): void => {
    if (!item || typeof item !== 'object') return
    const rec = item as Record<string, unknown>
    const nested = rec.resource && typeof rec.resource === 'object'
      ? rec.resource as Record<string, unknown>
      : undefined
    const uri = typeof rec.uri === 'string'
      ? rec.uri
      : typeof nested?.uri === 'string'
        ? nested.uri
        : undefined
    if (!uri) return
    const title = typeof rec.title === 'string' ? rec.title : undefined
    const name = typeof rec.name === 'string' ? rec.name : undefined
    const mimeType = typeof rec.mimeType === 'string'
      ? rec.mimeType
      : typeof nested?.mimeType === 'string'
        ? nested.mimeType
        : undefined
    const path = typeof rec.path === 'string' ? rec.path : undefined
    const text = typeof rec.text === 'string'
      ? rec.text
      : typeof nested?.text === 'string'
        ? nested.text
        : undefined
    if (seen.has(uri)) return
    seen.add(uri)
    out.push({
      uri,
      ...(title ? { title } : {}),
      ...(name ? { name } : {}),
      ...(mimeType ? { mimeType } : {}),
      ...(path ? { path } : {}),
      ...(text ? { text } : {}),
    })
  }

  if (Array.isArray(rawMeta.resources)) {
    for (const item of rawMeta.resources) pushResource(item)
  }

  const rawOutput = rawMeta.rawOutput
  if (rawOutput && typeof rawOutput === 'object' && !Array.isArray(rawOutput)) {
    const ro = rawOutput as Record<string, unknown>
    if (Array.isArray(ro.resources)) {
      for (const item of ro.resources) pushResource(item)
    }
    if (Array.isArray(ro.content)) {
      for (const item of ro.content) {
        if (!item || typeof item !== 'object') continue
        const t = (item as Record<string, unknown>).type
        if (t === 'resource_link' || t === 'resource') {
          pushResource(item)
        }
      }
    }
  }

  return out
}

function resolveLocalPath(uriOrPath: string | undefined): string | undefined {
  if (!uriOrPath) return undefined
  const trimmed = uriOrPath.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('file://')) {
    try {
      return fileURLToPath(trimmed)
    } catch {
      return undefined
    }
  }
  if (trimmed.startsWith('/')) return trimmed
  return undefined
}

function maybeAppendDeliverables(
  hostCtx: Context | undefined,
  agent: { id: string; session?: unknown } | undefined,
  callId: ToolCallId,
  images: readonly ProxyImageArtifact[],
  resources: readonly ProxyResourceArtifact[],
): void {
  if (!agent?.session) return

  const files: PresentedFile[] = []
  const seenPaths = new Set<string>()
  const addFile = (rawPath: string | undefined, description?: string): void => {
    const path = resolveLocalPath(rawPath)
    if (!path || seenPaths.has(path)) return
    seenPaths.add(path)
    files.push(description ? { path, description } : { path })
  }

  for (const img of images) {
    addFile(img.savedPath ?? img.uri, img.name)
  }
  for (const res of resources) {
    addFile(res.path ?? res.uri, res.title ?? res.name)
  }
  if (files.length === 0) return

  const session = agent.session as {
    append?: (type: string, data: unknown) => unknown
    snapshotEvents?: () => readonly { type?: string; data?: { callId?: unknown } }[]
  }
  if (typeof session.append !== 'function') return

  if (typeof session.snapshotEvents === 'function') {
    try {
      const alreadyRecorded = session.snapshotEvents().some(
        (evt) => evt.type === 'deliverables/presented' && evt.data?.callId === callId,
      )
      if (alreadyRecorded) return
    } catch {
      // Proceed to append if snapshot read fails.
    }
  }

  const agentsSvc = getOptionalService<{
    turnBoundaryOf?: (s: unknown) => { lastTurn?: number } | undefined
  }>(hostCtx, 'agents')
  const turn = agentsSvc?.turnBoundaryOf?.(agent.session)?.lastTurn ?? 1

  try {
    session.append('deliverables/presented', {
      turn,
      callId,
      files,
    })
  } catch {
    // Do not fail tool settlement if session append rejects optional deliverable metadata.
  }
}

export function createAcpProxyTools(
  turnBridge: TurnBridgeManager,
  hostCtx?: Context,
): ToolDefinition[] {
  return ACP_PROXY_TOOL_NAMES.map((toolName): ToolDefinition => ({
    name: toolName,
    description: DESCRIPTIONS[toolName],
    parameters: {
      type: 'object',
      properties: {
        acpToolCallId: { type: 'string', description: 'ACP toolCallId correlation id.' },
        title: { type: 'string', description: 'Human-readable action summary.' },
        input: { description: 'Raw input payload from ACP tool_call.' },
      },
      required: ['acpToolCallId'],
      additionalProperties: true,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          meta: { type: 'object', additionalProperties: true },
          attachments: { type: 'array', items: { type: 'object', additionalProperties: true } },
          resources: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
        required: ['ok', 'meta'],
        additionalProperties: true,
      },
      render(_args, value) {
        const v = value as unknown as ProxyOutputValue | undefined
        const meta = v?.meta
        if (!meta) return [{ type: 'text', text: `[${toolName}] settled` }]

        const statusPrefix = meta.status === 'failed' ? '[failed] ' : ''
        const header = `${statusPrefix}${meta.title}`
        const body = meta.outputText?.trim()
        const textLines: string[] = [body ? `${header}\n${body}` : header]

        const resources = v?.resources ?? extractResourcesFromMeta(meta)
        for (const res of resources) {
          const label = res.title ?? res.name ?? res.uri
          const line = res.mimeType
            ? `[resource] ${label} (${res.mimeType}): ${res.uri}`
            : `[resource] ${label}: ${res.uri}`
          if (!body?.includes(res.uri)) {
            textLines.push(line)
          }
        }

        const images = extractImagesFromMeta(meta)
        for (const img of images) {
          if (img.savedPath && !body?.includes(img.savedPath)) {
            textLines.push(`[image saved] ${img.savedPath}`)
          }
        }

        const blocks: ContentBlock[] = [{ type: 'text', text: textLines.join('\n') }]
        if (Array.isArray(v?.attachments)) {
          for (const attachment of v.attachments) {
            if (attachment && typeof attachment === 'object' && 'attachmentId' in attachment) {
              blocks.push({ type: 'image', attachment })
            }
          }
        }
        return blocks
      },
      presentationMeta(_args, value) {
        const v = value as unknown as ProxyOutputValue | undefined
        return (v?.meta ?? {}) as unknown as JsonValue
      },
    },
    isConcurrencySafe() {
      return true
    },
    async execute(args, exec): Promise<ProxyOutputValue> {
      if (!exec.agent) {
        throw new Error(`ACP proxy tool "${toolName}" requires an active agent context`)
      }
      const parsed = (args && typeof args === 'object' ? args : {}) as { acpToolCallId?: string }
      const acpToolCallId = typeof parsed.acpToolCallId === 'string' ? parsed.acpToolCallId : String(exec.callId)
      const meta = await turnBridge.awaitToolSettlement(exec.agent.id, acpToolCallId, exec.signal)

      const images = extractImagesFromMeta(meta)
      const resources = extractResourcesFromMeta(meta)
      const attachmentsSvc =
        getOptionalService<AttachmentSaverLike>(exec.agent.ctx, 'attachments')
        ?? getOptionalService<AttachmentSaverLike>(hostCtx, 'attachments')

      const savedAttachments: ImageAttachmentRef[] = []
      if (images.length > 0 && typeof attachmentsSvc?.saveImage === 'function') {
        const allowedTypes = attachmentsSvc.imageLimits?.mediaTypes
        for (const img of images) {
          if (!img.data) continue
          const bytes = decodeBase64Image(img.data)
          if (!bytes) continue
          if (Array.isArray(allowedTypes) && !allowedTypes.includes(img.mimeType)) {
            continue
          }
          try {
            const ref = await attachmentsSvc.saveImage({
              data: bytes,
              mediaType: normalizeImageMediaType(img.mimeType),
              ...(img.name ? { name: img.name } : {}),
            })
            savedAttachments.push(ref)
          } catch {
            // Preserve text/path output even if attachment persistence fails.
          }
        }
      }

      if (meta.status !== 'failed') {
        maybeAppendDeliverables(hostCtx, exec.agent, exec.callId, images, resources)
      }

      return {
        ok: meta.status !== 'failed',
        meta,
        ...(savedAttachments.length > 0 ? { attachments: savedAttachments } : {}),
        ...(resources.length > 0 ? { resources } : {}),
      }
    },
  }))
}
