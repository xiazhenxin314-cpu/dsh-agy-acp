/**
 * Incremental ACP turn prompt builder & compaction/fork context serializer.
 *
 * Preserves `time-context`, `agent-instructions` (enabled by default), and all
 * user-defined post-user-prompt `<system-reminder>` blocks. For `runtime-context`
 * messages, strips ONLY individual paragraphs matching unbridged DSH host-internal
 * markers instead of dropping the entire message.
 *
 * It is also the rebuild path that runs after a DSH compaction: the checkpoint
 * user message (source `compact-checkpoint`) is deliberately forwarded as
 * established context, while the plugin's own resume notice
 * (`AGY_NOTICE_SOURCE`) is never forwarded, because AGY never produced it.
 *
 * @module host/adapter/compaction-guard
 */

import type { ContentBlock as AcpContentBlock } from '@agentclientprotocol/sdk'
import type { ContentBlock as DshContentBlock, RequestMessage } from '@deepseek-ai/dsh-llm'
import { AGY_NOTICE_SOURCE } from '../../shared/agy-notices.js'
import { getActiveBridgeRuntime } from '../bridge-host.js'

/**
 * User-message sources the AGY conversation never received, so seeding history
 * from the DSH log must not forward them. The plugin's own resume notice is an
 * explanation for the human; forwarding it would turn it into AGY input.
 */
const DROPPED_USER_SOURCE_KINDS = new Set([
  'skill-catalog',
  'skill-invocation',
  AGY_NOTICE_SOURCE,
])

/**
 * Paragraphs a standalone ACP turn must not forward, matched on the text the
 * contributing subsystem actually renders (the runtime snapshot joins section
 * text, never context names). The `sandbox:policy` and `approval:policy`
 * paragraphs state DSH-native enforcement, which does not govern the agent's own
 * tools, and `app:web-surface` describes a GUI surface this turn cannot use, so
 * forwarding them would claim policy the agent never had.
 */
const POLLUTING_RUNTIME_CONTEXT_MARKERS = [
  'Image tools current default provider',
  'Current DSH file policy: ',
  'Approval prompts are enabled in this session',
  'Approval prompts are disabled in this session',
  'dsh-image-gen',
  'Available plugin CLIs',
  'You are interacting with the user through the DeepSeek Harness Web GUI',
]

const RUNTIME_CONTEXT_HEADER_PREFIX = 'Current runtime context.'

export interface BuildAcpPromptOptions {
  readonly forwardWorkspaceInstructions?: boolean
}

function readMessageSourceKind(msg: RequestMessage): string | undefined {
  const source = (msg as unknown as { source?: { kind?: unknown } }).source
  return typeof source?.kind === 'string' ? source.kind : undefined
}

function isPollutingParagraph(paragraph: string, exemptMarkers: readonly string[]): boolean {
  return POLLUTING_RUNTIME_CONTEXT_MARKERS.some(
    (marker) => !exemptMarkers.includes(marker) && paragraph.includes(marker),
  )
}

/**
 * Strip only unbridged DSH host-internal paragraphs inside a `runtime-context`
 * text block, keeping co-located time or user post-user-prompt reminders intact.
 */
export function sanitizeRuntimeContextText(
  text: string,
  exemptMarkers: readonly string[] = getActiveBridgeRuntime()?.getExemptCompactionMarkers() ?? [],
): string | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  if (!isPollutingParagraph(trimmed, exemptMarkers)) return text

  const paragraphs = trimmed.split(/\n{2,}/)
  const kept = paragraphs.filter((para) => !isPollutingParagraph(para, exemptMarkers))
  const nonHeaderKept = kept.filter((para) => !para.trim().startsWith(RUNTIME_CONTEXT_HEADER_PREFIX))
  if (nonHeaderKept.length === 0) return null
  return kept.join('\n\n')
}

function renderDshContentToText(blocks: readonly DshContentBlock[], sanitizeRuntime = false): string {
  const parts: string[] = []
  for (const b of blocks) {
    if (b.type === 'text') {
      const value = sanitizeRuntime ? sanitizeRuntimeContextText(b.text) : b.text
      if (value) parts.push(value)
    } else if (b.type === 'image') {
      const att = b.attachment as { name?: string; path?: string } | undefined
      parts.push(`[image: ${att?.name ?? att?.path ?? 'attachment'}]`)
    } else if (b.type === 'file') {
      const att = b.attachment as { name?: string; path?: string } | undefined
      parts.push(`[file: ${att?.name ?? att?.path ?? 'attachment'}]`)
    }
  }
  return parts.join('\n')
}

function toAcpBlocksFromUserMessage(blocks: readonly DshContentBlock[], sanitizeRuntime = false): AcpContentBlock[] {
  const out: AcpContentBlock[] = []
  for (const b of blocks) {
    if (b.type === 'text' && b.text) {
      const value = sanitizeRuntime ? sanitizeRuntimeContextText(b.text) : b.text
      if (value) out.push({ type: 'text', text: value })
    } else if (b.type === 'image') {
      const att = b.attachment as { name?: string; path?: string; mimeType?: string } | undefined
      out.push({
        type: 'text',
        text: `[Attached image: ${att?.name ?? 'image'} (${att?.path ?? 'local'})]`,
      })
    } else if (b.type === 'file') {
      const att = b.attachment as { name?: string; path?: string } | undefined
      out.push({
        type: 'text',
        text: `[Attached file: ${att?.name ?? 'file'} (${att?.path ?? 'local'})]`,
      })
    }
  }
  return out
}

function isEligibleForAcp(
  msg: RequestMessage,
  forwardWorkspaceInstructions: boolean,
): boolean {
  if (msg.role === 'system') return false
  if (msg.role !== 'user') return true

  const kind = readMessageSourceKind(msg)
  if (kind === undefined || kind === 'user' || kind === 'followup' || kind === 'time-context') return true
  if (DROPPED_USER_SOURCE_KINDS.has(kind)) return false
  if (kind === 'agent-instructions') return forwardWorkspaceInstructions
  if (kind === 'runtime-context') {
    return renderDshContentToText(msg.content, true).trim().length > 0
  }
  return true
}

/**
 * Derive the incremental ACP prompt blocks for a session turn without duplicating
 * history already held by the stateful ACP session.
 *
 * When a fresh ACP session is created (or rebuilt after DSH compaction), any
 * non-system messages prior to the latest turn are seeded once as concise context.
 */
export function buildAcpPromptForTurn(
  messages: readonly RequestMessage[],
  syncedMessageCount: number,
  isFreshAcpSession: boolean,
  options: BuildAcpPromptOptions = {},
): { blocks: AcpContentBlock[]; nextSyncedCount: number } {
  const forwardWorkspaceInstructions = options.forwardWorkspaceInstructions ?? true
  const nonSystem = messages.filter((m) => isEligibleForAcp(m, forwardWorkspaceInstructions))
  const startIndex = isFreshAcpSession ? 0 : Math.min(syncedMessageCount, nonSystem.length)
  const slice = nonSystem.slice(startIndex)

  const blocks: AcpContentBlock[] = []
  if (isFreshAcpSession && slice.length > 1) {
    const prior = slice.slice(0, -1)
    const transcriptLines: string[] = []
    for (const msg of prior) {
      if (msg.role === 'user') {
        const sanitize = readMessageSourceKind(msg) === 'runtime-context'
        const text = renderDshContentToText(msg.content, sanitize)
        if (text) transcriptLines.push(`User: ${text}`)
      } else if (msg.role === 'assistant') {
        const text = msg.content
          .filter((c) => c.type === 'text')
          .map((c) => (c.type === 'text' ? c.text : ''))
          .join('\n')
        if (text) transcriptLines.push(`Assistant: ${text}`)
      }
    }
    if (transcriptLines.length > 0) {
      blocks.push({
        type: 'text',
        text: `<session_context_sync>\n${transcriptLines.join('\n\n')}\n</session_context_sync>`,
      })
    }
    const latest = slice[slice.length - 1]
    if (latest && latest.role === 'user') {
      const sanitize = readMessageSourceKind(latest) === 'runtime-context'
      blocks.push(...toAcpBlocksFromUserMessage(latest.content, sanitize))
    }
  } else {
    for (const msg of slice) {
      if (msg.role === 'user') {
        const sanitize = readMessageSourceKind(msg) === 'runtime-context'
        blocks.push(...toAcpBlocksFromUserMessage(msg.content, sanitize))
      }
    }
  }

  if (blocks.length === 0) {
    for (let i = nonSystem.length - 1; i >= 0; i--) {
      const m = nonSystem[i]
      if (m && m.role === 'user') {
        const sanitize = readMessageSourceKind(m) === 'runtime-context'
        blocks.push(...toAcpBlocksFromUserMessage(m.content, sanitize))
        break
      }
    }
  }

  // Never fabricate a synthetic "Continue." user prompt when no user input exists:
  // callers (admission/driver) fail closed on empty prompt blocks.

  return {
    blocks,
    nextSyncedCount: nonSystem.length,
  }
}

