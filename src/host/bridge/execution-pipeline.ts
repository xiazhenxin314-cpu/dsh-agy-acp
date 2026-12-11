/**
 * Unified tool execution and multimodal output decoding pipeline for
 * `@xiaoxia/dsh-agy-acp/bridge`.
 *
 * Preserves two critical invariants:
 * 1. Every tool call runs through `ctx.tools.execute()` WITHOUT `log`, so DSH's
 *    native guards, approvals, and `tools/result` hooks (including `present`
 *    deliverable cards) execute while avoiding duplicate trajectory records.
 * 2. Any DSH `ImageAttachmentRef` block returned by a tool (`dsh-image-gen` or
 *    any future image plugin) is decoded via `ctx.attachments.readImage()` into
 *    a standard MCP base64 `image` block.
 *
 * @module host/bridge/execution-pipeline
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ContentBlock, ToolCallBlock, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { McpBridgeCallResult, McpBridgeContent } from '../mcp/mcp-bridge.js'
import { getOptionalService } from '../service-lookup.js'
import { resolveToolsService } from './tool-discovery.js'

interface AttachmentStoreLike {
  readImage?(ref: unknown, signal?: AbortSignal): Promise<{ ref?: { mediaType?: string }; data: Uint8Array }>
}

export async function renderBlocksToMcpContent(
  ctx: Context,
  blocks: readonly ContentBlock[],
  signal?: AbortSignal,
): Promise<McpBridgeContent[]> {
  const out: McpBridgeContent[] = []
  const attachments = getOptionalService<AttachmentStoreLike>(ctx, 'attachments')

  for (const block of blocks) {
    if (block.type === 'text') {
      out.push({ type: 'text', text: block.text })
    } else if (block.type === 'image') {
      const img = block as unknown as {
        data?: unknown
        mimeType?: unknown
        attachment?: { attachmentId?: unknown; mediaType?: unknown }
      }
      if (typeof img.data === 'string' && typeof img.mimeType === 'string') {
        out.push({ type: 'image', data: img.data, mimeType: img.mimeType })
      } else if (img.attachment && typeof img.attachment === 'object') {
        let converted = false
        if (typeof attachments?.readImage === 'function') {
          try {
            const stored = await attachments.readImage(img.attachment, signal)
            if (stored?.data && stored.data.byteLength > 0) {
              const base64 = Buffer.from(stored.data).toString('base64')
              const mimeType =
                (typeof stored.ref?.mediaType === 'string' && stored.ref.mediaType)
                || (typeof img.attachment.mediaType === 'string' && img.attachment.mediaType)
                || 'image/png'
              out.push({ type: 'image', data: base64, mimeType })
              converted = true
            }
          } catch {
            // Fall through to concise text placeholder when attachment read fails.
          }
        }
        if (!converted) {
          const attId = typeof img.attachment.attachmentId === 'string' ? img.attachment.attachmentId : 'unknown'
          const mime = typeof img.attachment.mediaType === 'string' ? img.attachment.mediaType : 'image'
          out.push({ type: 'text', text: `[image attachment: ${attId} (${mime})]` })
        }
      } else {
        out.push({ type: 'text', text: JSON.stringify(block) })
      }
    } else {
      out.push({ type: 'text', text: JSON.stringify(block) })
    }
  }
  return out
}

export async function executeBridgedToolCall(input: {
  readonly ctx: Context
  readonly agent: Agent
  readonly name: string
  readonly args: unknown
  readonly signal: AbortSignal
  readonly isAllowed: boolean
}): Promise<McpBridgeCallResult> {
  if (!input.isAllowed) {
    return {
      isError: true,
      content: [{ type: 'text', text: `Tool "${input.name}" is not enabled in @xiaoxia/dsh-agy-acp/bridge.` }],
    }
  }

  const service = resolveToolsService(input.ctx, input.agent)
  if (!service || typeof service.execute !== 'function') {
    return {
      isError: true,
      content: [{ type: 'text', text: `DSH tools service is unavailable for "${input.name}".` }],
    }
  }

  let argumentsText = '{}'
  try {
    argumentsText = JSON.stringify(
      input.args && typeof input.args === 'object' && !Array.isArray(input.args) ? input.args : {},
    )
  } catch {
    return {
      isError: true,
      content: [{ type: 'text', text: `Tool "${input.name}" arguments are not JSON-serializable.` }],
    }
  }

  const call: ToolCallBlock = {
    type: 'tool-call',
    id: brandString<ToolCallId>(`agy-mcp-${randomUUID()}`),
    name: input.name,
    arguments: argumentsText,
  }

  try {
    // Deliberately omit `log`: ACP owns the trajectory; DSH still emits `tools/result`.
    const batch = await service.execute({
      calls: [call],
      signal: input.signal,
      agent: input.agent,
    })
    const outcome = batch.results[0]?.result
    if (!outcome) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Tool "${input.name}" returned no batch outcome.` }],
      }
    }
    const content = await renderBlocksToMcpContent(
      input.ctx,
      outcome.content as readonly ContentBlock[],
      input.signal,
    )
    return {
      isError: outcome.isError,
      content: content.length > 0 ? content : [{ type: 'text', text: '' }],
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      isError: true,
      content: [{ type: 'text', text: `Tool "${input.name}" execution failed: ${message}` }],
    }
  }
}
