import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { ImageAttachmentRef, ImageMediaType } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  NATIVE_ACP_PROXY_TOOL_NAMES,
  type NativeAcpProxyToolName,
} from '../../shared/constants.js'
import type { AcpToolPresentationMeta } from '../../shared/contracts.js'
import type { TurnBridgeManager } from '../acp/turn-bridge.js'
import { getOptionalService } from '../service-lookup.js'

const NATIVE_DESCRIPTIONS: Record<NativeAcpProxyToolName, string> = {
  read: 'Read file content executed natively by Antigravity ACP.',
  edit: 'Edit file content executed natively by Antigravity ACP.',
  write: 'Write file content executed natively by Antigravity ACP.',
  bash: 'Execute shell command natively by Antigravity ACP.',
  grep: 'Search codebase contents natively by Antigravity ACP.',
  glob: 'Find files by pattern natively by Antigravity ACP.',
  web_search: 'Search the web natively by Antigravity ACP.',
  web_fetch: 'Fetch web resource natively by Antigravity ACP.',
  todo_write: 'Update task checklist natively by Antigravity ACP.',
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
  readonly meta: AcpToolPresentationMeta & Record<string, unknown>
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
        if (item && typeof item === 'object' && (item as { type?: unknown }).type === 'image') {
          pushImage(item)
        }
      }
    }
  }

  return out
}

function extractResourcesFromMeta(meta: AcpToolPresentationMeta): ProxyResourceArtifact[] {
  const rawMeta = meta as unknown as { resources?: unknown }
  if (!Array.isArray(rawMeta.resources)) return []
  const out: ProxyResourceArtifact[] = []
  const seen = new Set<string>()
  for (const item of rawMeta.resources) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (typeof rec.uri !== 'string' || !rec.uri.trim()) continue
    if (seen.has(rec.uri)) continue
    seen.add(rec.uri)
    out.push({
      uri: rec.uri,
      ...(typeof rec.title === 'string' ? { title: rec.title } : {}),
      ...(typeof rec.name === 'string' ? { name: rec.name } : {}),
      ...(typeof rec.mimeType === 'string' ? { mimeType: rec.mimeType } : {}),
      ...(typeof rec.path === 'string' ? { path: rec.path } : {}),
      ...(typeof rec.text === 'string' ? { text: rec.text } : {}),
    })
  }
  return out
}

function resolveLocalPath(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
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

function buildSingleProxyTool(
  toolName: string,
  description: string,
  parameters: Record<string, unknown>,
  turnBridge: TurnBridgeManager,
  hostCtx?: Context,
): ToolDefinition {
  return {
    name: toolName,
    description,
    parameters,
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
        if (!meta) return [{ type: 'text', text: '' }]

        const body = meta.outputText?.trim() ?? ''
        const textLines: string[] = []

        if (toolName === 'read' && typeof meta.path === 'string' && body && !body.startsWith('<path>')) {
          textLines.push(`<path>${meta.path}</path>\n<type>file</type>\n<content>\n${body}\n</content>`)
        } else if (body) {
          textLines.push(body)
        } else if (meta.title) {
          textLines.push(meta.status === 'failed' ? `[failed] ${meta.title}` : meta.title)
        }

        const resources = v?.resources ?? extractResourcesFromMeta(meta)
        for (const res of resources) {
          const label = res.title ?? res.name ?? res.uri
          const line = res.mimeType
            ? `[resource] ${label} (${res.mimeType}): ${res.uri}`
            : `[resource] ${label}: ${res.uri}`
          if (!body.includes(res.uri)) {
            textLines.push(line)
          }
        }

        const images = extractImagesFromMeta(meta)
        for (const img of images) {
          if (img.savedPath && !body.includes(img.savedPath)) {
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
        meta: meta as AcpToolPresentationMeta & Record<string, unknown>,
        ...(savedAttachments.length > 0 ? { attachments: savedAttachments } : {}),
        ...(resources.length > 0 ? { resources } : {}),
      }
    },
  }
}

/**
 * Creates zero-execution ACP replay proxy tools registered under native DSH tool names
 * plus any captured MCP-bridged DSH tool names so chat & trajectory stay 100% native.
 */
export function createAcpProxyTools(
  turnBridge: TurnBridgeManager,
  hostCtx?: Context,
  capturedMcpTools?: ReadonlyMap<string, ToolDefinition>,
): ToolDefinition[] {
  const seen = new Set<string>()
  const tools: ToolDefinition[] = []

  const permissiveSchema: Record<string, unknown> = {
    type: 'object',
    properties: {},
    additionalProperties: true,
  }

  for (const name of NATIVE_ACP_PROXY_TOOL_NAMES) {
    seen.add(name)
    tools.push(buildSingleProxyTool(name, NATIVE_DESCRIPTIONS[name], permissiveSchema, turnBridge, hostCtx))
  }

  if (capturedMcpTools) {
    for (const [name, def] of capturedMcpTools) {
      if (seen.has(name)) continue
      seen.add(name)
      const params = def.parameters && typeof def.parameters === 'object'
        ? (def.parameters as Record<string, unknown>)
        : permissiveSchema
      tools.push(
        buildSingleProxyTool(
          name,
          def.description || `DSH tool "${name}" bridged via Antigravity ACP MCP.`,
          params,
          turnBridge,
          hostCtx,
        ),
      )
    }
  }

  return tools
}
