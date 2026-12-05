import type { ContentBlock as AcpContentBlock } from '@agentclientprotocol/sdk'
import type { ContentBlock as DshContentBlock, RequestMessage } from '@deepseek-ai/dsh-llm'

function renderDshContentToText(blocks: readonly DshContentBlock[]): string {
  const parts: string[] = []
  for (const b of blocks) {
    if (b.type === 'text') parts.push(b.text)
    else if (b.type === 'image') {
      const att = b.attachment as { name?: string; path?: string } | undefined
      parts.push(`[image: ${att?.name ?? att?.path ?? 'attachment'}]`)
    } else if (b.type === 'file') {
      const att = b.attachment as { name?: string; path?: string } | undefined
      parts.push(`[file: ${att?.name ?? att?.path ?? 'attachment'}]`)
    }
  }
  return parts.join('\n')
}

function toAcpBlocksFromUserMessage(blocks: readonly DshContentBlock[]): AcpContentBlock[] {
  const out: AcpContentBlock[] = []
  for (const b of blocks) {
    if (b.type === 'text' && b.text) {
      out.push({ type: 'text', text: b.text })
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

const ALWAYS_DROPPED_USER_SOURCE_KINDS = new Set([
  'skill-catalog',
  'skill-invocation',
  'time-context',
])

const POLLUTING_RUNTIME_CONTEXT_MARKERS = [
  'Image tools current default provider',
  'sandboxPolicy',
  'approvalPolicy',
  'dsh-image-gen',
  'Available plugin CLIs',
  'webSurface',
]

export interface BuildAcpPromptOptions {
  readonly forwardWorkspaceInstructions?: boolean
}

function isNonPollutingRuntimeContext(msg: RequestMessage): boolean {
  const text = renderDshContentToText(msg.content)
  if (!text.trim()) return false
  return !POLLUTING_RUNTIME_CONTEXT_MARKERS.some((marker) => text.includes(marker))
}

function isEligibleForAcp(
  msg: RequestMessage,
  forwardWorkspaceInstructions: boolean,
): boolean {
  if (msg.role === 'system') return false
  if (msg.role !== 'user') return true

  const source = (msg as unknown as { source?: { kind?: unknown } }).source
  const kind = typeof source?.kind === 'string' ? source.kind : undefined
  if (kind === undefined || kind === 'user' || kind === 'followup') return true
  if (ALWAYS_DROPPED_USER_SOURCE_KINDS.has(kind)) return false
  if (kind === 'agent-instructions') return forwardWorkspaceInstructions
  if (kind === 'runtime-context') return isNonPollutingRuntimeContext(msg)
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
  const forwardWorkspaceInstructions = options.forwardWorkspaceInstructions === true
  // Ignore leading system message and unbridged DSH <system-reminder> injections.
  const nonSystem = messages.filter((m) => isEligibleForAcp(m, forwardWorkspaceInstructions))
  const startIndex = isFreshAcpSession ? 0 : Math.min(syncedMessageCount, nonSystem.length)
  const slice = nonSystem.slice(startIndex)

  const blocks: AcpContentBlock[] = []
  if (isFreshAcpSession && slice.length > 1) {
    // Replaying/rebuilding after compaction or restart: fold prior turns into one context prefix.
    const prior = slice.slice(0, -1)
    const transcriptLines: string[] = []
    for (const msg of prior) {
      if (msg.role === 'user') {
        const text = renderDshContentToText(msg.content)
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
      blocks.push(...toAcpBlocksFromUserMessage(latest.content))
    }
  } else {
    for (const msg of slice) {
      if (msg.role === 'user') {
        blocks.push(...toAcpBlocksFromUserMessage(msg.content))
      }
    }
  }

  if (blocks.length === 0) {
    // Fallback: locate the last user message.
    for (let i = nonSystem.length - 1; i >= 0; i--) {
      const m = nonSystem[i]
      if (m && m.role === 'user') {
        blocks.push(...toAcpBlocksFromUserMessage(m.content))
        break
      }
    }
  }

  if (blocks.length === 0) {
    blocks.push({ type: 'text', text: 'Continue.' })
  }

  return {
    blocks,
    nextSyncedCount: nonSystem.length,
  }
}

/** Flatten all messages into a one-shot prompt for auxiliary calls (`session-title`, `compaction`). */
export function buildAuxiliaryPrompt(options: {
  system?: string
  messages: readonly RequestMessage[]
}): AcpContentBlock[] {
  const parts: string[] = []
  if (options.system) parts.push(`System:\n${options.system}`)
  for (const m of options.messages) {
    if (m.role === 'system') {
      const txt = m.content.map((c) => ('text' in c ? c.text : '')).join('\n')
      if (txt) parts.push(`System:\n${txt}`)
    } else if (m.role === 'user') {
      const txt = renderDshContentToText(m.content)
      if (txt) parts.push(`User:\n${txt}`)
    } else if (m.role === 'assistant') {
      const txt = m.content.filter((c) => c.type === 'text').map((c) => (c.type === 'text' ? c.text : '')).join('\n')
      if (txt) parts.push(`Assistant:\n${txt}`)
    }
  }
  return [{ type: 'text', text: parts.join('\n\n') || 'Summarize concisely.' }]
}
