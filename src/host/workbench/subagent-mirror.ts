/**
 * Projects Antigravity `invoke_subagent` / Swarm runs into lightweight,
 * read-only DSH child Sessions (`origin: 'subagent'`, `mode: 'one-shot'`)
 * without ever spawning a `ReactLoopAgent` or touching `ctx.llm`.
 *
 * Both DSH's native right sidebar and `DSH-better-sidebar` consume these
 * standard durable records (`subagent/catalog` v1 on parent, `subagent/descriptor`
 * v3 + `turn/start`..`turn/end` on child) with zero custom sidebar coupling.
 */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionHeaderMeta, TurnEndReason } from '@deepseek-ai/dsh-session'
import type { AgySubagentItem, AgyTranscriptEntry } from '../../shared/workbench-contracts.js'
import { getOptionalService } from '../service-lookup.js'

export const AGY_MIRROR_PREFIX = 'agym-'
const MAX_ENTRY_CHARS = 8_192
const MAX_ENTRIES_PER_SYNC = 40

interface SessionDataServiceLike {
  create(id: string, meta: SessionHeaderMeta): Promise<unknown>
  open(id: string, opts?: { mode?: 'read' | 'write' }): Promise<unknown>
  exists?(id: string): Promise<boolean>
}

interface SessionsServiceLike {
  prepare(data: unknown, opts: { mode: 'create' | 'restore' }): Promise<Session>
  enter(session: Session): () => void
  announce?(session: Session): void
  flush?(session: Session): Promise<void>
  get?(id: string): Session | undefined
}

interface AgentsServiceLike {
  get?(id: string): Agent | undefined
}

export interface MirrorSubagentInput {
  readonly parentSessionId: string
  readonly item: AgySubagentItem
  readonly promptText?: string | undefined
  readonly transcript?: readonly AgyTranscriptEntry[] | undefined
}

interface ActiveMirror {
  readonly childId: string
  readonly parentSessionId: string
  readonly session: Session
  readonly detach: () => void
  turnOpen: boolean
  step: number
  promptWritten: boolean
  lastMirroredIndex: number
  lastStatus: string
  settled: boolean
}

function appendCustomEvent(session: Session, type: string, data: unknown): void {
  const fn = session.append as unknown as (t: string, d: unknown) => unknown
  fn.call(session, type, data)
}

function truncateText(text: string, max = MAX_ENTRY_CHARS): string {
  if (text.length <= max) return text
  return `${text.slice(0, max - 16)}\n...[truncated]`
}

function sanitizeLabel(item: AgySubagentItem): string {
  const raw = item.agentName && item.title && item.title !== item.agentName
    ? `${item.agentName}: ${item.title}`
    : (item.agentName || item.title || 'Antigravity Subagent')
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, 120)
  // DSH subagent/catalog reserves the 'Side: ' prefix for side-questions.
  return cleaned.startsWith('Side: ') ? `AGY ${cleaned}` : cleaned
}

export function deriveMirrorChildId(parentSessionId: string, stableKey: string): string {
  const digest = createHash('sha256').update(`${parentSessionId}:${stableKey}`).digest('hex').slice(0, 24)
  return `${AGY_MIRROR_PREFIX}${digest}`
}

export function isAgyMirrorChildId(sessionId: string): boolean {
  return sessionId.startsWith(AGY_MIRROR_PREFIX)
}

function hasCatalogEntry(parent: Session, childId: string): boolean {
  try {
    const events = (parent as unknown as {
      events?: readonly { type?: string; data?: { childId?: string } }[]
    }).events
    if (!Array.isArray(events)) return false
    return events.some((ev) => ev?.type === 'subagent/catalog' && ev.data?.childId === childId)
  } catch {
    return false
  }
}

function hasDescriptorEvent(child: Session): boolean {
  try {
    const events = (child as unknown as {
      events?: readonly { type?: string }[]
    }).events
    if (!Array.isArray(events)) return false
    return events.some((ev) => ev?.type === 'subagent/descriptor')
  } catch {
    return false
  }
}

function formatTranscriptEntry(entry: AgyTranscriptEntry): { readonly role: 'user' | 'assistant'; readonly text: string } | null {
  if (entry.type === 'user') {
    const text = (entry.text ?? '').trim()
    return text ? { role: 'user', text: truncateText(text) } : null
  }
  if (entry.type === 'thought') {
    const text = (entry.thinking ?? entry.text ?? '').trim()
    return text ? { role: 'assistant', text: truncateText(`[thought] ${text}`) } : null
  }
  if (entry.type === 'tool_call') {
    const label = entry.toolName?.trim() || 'tool'
    const body = (entry.text ?? (entry.args !== undefined ? JSON.stringify(entry.args) : '')).trim()
    return { role: 'assistant', text: truncateText(`[tool:${label}] ${body}`.trim()) }
  }
  if (entry.type === 'tool_result') {
    const label = entry.toolName?.trim() || 'tool'
    const body = (entry.text ?? (entry.result !== undefined ? JSON.stringify(entry.result) : '')).trim()
    return body ? { role: 'assistant', text: truncateText(`[result:${label}] ${body}`) } : null
  }
  const text = (entry.text ?? '').trim()
  if (!text) return null
  const prefix = entry.type === 'error' ? '[error] ' : ''
  return { role: 'assistant', text: truncateText(`${prefix}${text}`) }
}

export class SubagentMirrorManager {
  private readonly mirrors = new Map<string, ActiveMirror>()
  private readonly keyToChildId = new Map<string, string>()
  private readonly parentChildren = new Map<string, Set<string>>()
  private readonly cataloged = new Set<string>()
  private readonly inflight = new Map<string, Promise<void>>()
  private disposed = false

  constructor(private readonly ctx: Context) {}

  isMirrorChild(sessionId: string): boolean {
    return this.mirrors.has(sessionId) || isAgyMirrorChildId(sessionId)
  }

  /**
   * Synchronize one AGY subagent / Swarm member into a read-only DSH child
   * Session. Serialized per childId to prevent overlapping append races.
   */
  syncSubagent(input: MirrorSubagentInput): Promise<void> {
    if (this.disposed) return Promise.resolve()
    const parentAgent = this.getParentAgent(input.parentSessionId)
    if (!parentAgent) return Promise.resolve()
    if (parentAgent.session.header.origin === 'subagent') return Promise.resolve()

    const childId = this.resolveChildId(input.parentSessionId, input.item)
    const prev = this.inflight.get(childId) ?? Promise.resolve()
    const next = prev
      .catch(() => {})
      .then(() => this.applySync(parentAgent.session, childId, input))
      .catch((err) => {
        this.ctx.logger?.warn?.(`dsh-agy-acp: subagent mirror sync failed for ${childId}: ${String(err)}`)
      })
    this.inflight.set(childId, next)
    void next.finally(() => {
      if (this.inflight.get(childId) === next) this.inflight.delete(childId)
    })
    return next
  }

  async releaseParent(parentSessionId: string): Promise<void> {
    const children = this.parentChildren.get(parentSessionId)
    if (!children) return
    this.parentChildren.delete(parentSessionId)
    const ids = [...children]
    await Promise.all(ids.map((id) => this.finalizeMirror(id, { kind: 'aborted', reason: { kind: 'hook', reason: 'agy-mirror:disposed' } })))
    for (const [k, v] of this.keyToChildId) {
      if (k.startsWith(`${parentSessionId}:`) || children.has(v)) {
        this.keyToChildId.delete(k)
      }
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    const ids = [...this.mirrors.keys()]
    await Promise.all(ids.map((id) => this.finalizeMirror(id, { kind: 'aborted', reason: { kind: 'hook', reason: 'agy-mirror:disposed' } })))
    this.parentChildren.clear()
    this.keyToChildId.clear()
    this.cataloged.clear()
  }

  private getParentAgent(parentSessionId: string): Agent | undefined {
    const agents = getOptionalService<AgentsServiceLike>(this.ctx, 'agents')
    return agents?.get?.(parentSessionId)
  }

  private resolveChildId(parentSessionId: string, item: AgySubagentItem): string {
    const itemKey = `${parentSessionId}:item:${item.id}`
    const convKey = item.conversationId ? `${parentSessionId}:conv:${item.conversationId}` : undefined
    const existing = this.keyToChildId.get(itemKey) ?? (convKey ? this.keyToChildId.get(convKey) : undefined)
    if (existing) {
      this.keyToChildId.set(itemKey, existing)
      if (convKey) this.keyToChildId.set(convKey, existing)
      return existing
    }
    const stableKey = item.conversationId ?? item.id
    const childId = deriveMirrorChildId(parentSessionId, stableKey)
    this.keyToChildId.set(itemKey, childId)
    if (convKey) this.keyToChildId.set(convKey, childId)
    return childId
  }

  private async ensureMirror(
    parentSession: Session,
    childId: string,
    item: AgySubagentItem,
  ): Promise<ActiveMirror | undefined> {
    const existing = this.mirrors.get(childId)
    if (existing) return existing

    const sessionData = getOptionalService<SessionDataServiceLike>(this.ctx, 'sessionData')
    const sessions = getOptionalService<SessionsServiceLike>(this.ctx, 'sessions')
    if (!sessionData || !sessions) return undefined

    const parentCwd = parentSession.header.cwd
    if (!parentCwd) return undefined

    const createdAt = Math.max(0, Math.floor(item.startedAt || Date.now()))
    const label = sanitizeLabel(item)

    let session = sessions.get?.(childId)
    let detach: () => void = () => {}

    if (!session) {
      const meta: SessionHeaderMeta = {
        cwd: parentCwd,
        parentSession: parentSession.id,
        createdAt,
        isSeeded: false,
        origin: 'subagent',
        delegationDepth: (parentSession.header.delegationDepth ?? 0) + 1,
      }
      let mode: 'create' | 'restore' = 'create'
      let data: unknown
      const alreadyExists = typeof sessionData.exists === 'function'
        ? await sessionData.exists(childId).catch(() => false)
        : false
      if (alreadyExists) {
        data = await sessionData.open(childId, { mode: 'write' })
        mode = 'restore'
      } else {
        try {
          data = await sessionData.create(childId, meta)
        } catch {
          data = await sessionData.open(childId, { mode: 'write' })
          mode = 'restore'
        }
      }
      session = await sessions.prepare(data, { mode })
      detach = sessions.enter(session)
      sessions.announce?.(session)
    }

    if (!hasDescriptorEvent(session)) {
      appendCustomEvent(session, 'subagent/descriptor', {
        version: 3,
        mode: 'one-shot',
        provider: 'agy-acp',
        label,
      })
    }

    const catalogKey = `${parentSession.id}:${childId}`
    if (!this.cataloged.has(catalogKey) && !hasCatalogEntry(parentSession, childId)) {
      appendCustomEvent(parentSession, 'subagent/catalog', {
        version: 1,
        childId,
        childCreatedAt: createdAt,
        mode: 'one-shot',
        label,
      })
      await sessions.flush?.(parentSession).catch(() => {})
    }
    this.cataloged.add(catalogKey)

    const mirror: ActiveMirror = {
      childId,
      parentSessionId: parentSession.id,
      session,
      detach,
      turnOpen: false,
      step: 0,
      promptWritten: false,
      lastMirroredIndex: 0,
      lastStatus: item.status,
      settled: false,
    }
    this.mirrors.set(childId, mirror)
    let set = this.parentChildren.get(parentSession.id)
    if (!set) {
      set = new Set()
      this.parentChildren.set(parentSession.id, set)
    }
    set.add(childId)
    return mirror
  }

  private async applySync(
    parentSession: Session,
    childId: string,
    input: MirrorSubagentInput,
  ): Promise<void> {
    if (this.disposed) return
    const mirror = await this.ensureMirror(parentSession, childId, input.item)
    if (!mirror || mirror.settled) return

    const sessions = getOptionalService<SessionsServiceLike>(this.ctx, 'sessions')
    const { item } = input

    if (!mirror.turnOpen) {
      mirror.session.append('turn/start', { turn: 1 })
      mirror.turnOpen = true
    }

    if (!mirror.promptWritten) {
      const prompt = (input.promptText ?? item.title ?? '').trim()
      if (prompt) {
        mirror.session.append(
          'user/message',
          createUserMessage({
            content: [{ type: 'text', text: truncateText(prompt) }],
            source: { kind: 'plugin', plugin: 'agy-acp' } as never,
          }),
          { surfaceOp: 'append' },
        )
      }
      mirror.promptWritten = true
    }

    if (input.transcript && input.transcript.length > mirror.lastMirroredIndex) {
      const slice = input.transcript.slice(
        mirror.lastMirroredIndex,
        mirror.lastMirroredIndex + MAX_ENTRIES_PER_SYNC,
      )
      for (const entry of slice) {
        this.appendTranscriptEntry(mirror, entry)
      }
      mirror.lastMirroredIndex += slice.length
    }

    const isTerminal = item.status === 'completed' || item.status === 'failed'
    if (isTerminal) {
      const summary = (item.error ?? item.lastActivity ?? '').trim()
      if (summary && mirror.step === 0) {
        mirror.step += 1
        mirror.session.append(
          'assistant/message',
          {
            turn: 1,
            step: mirror.step,
            message: createAssistantMessage({
              content: [{ type: 'text', text: truncateText(summary) }],
              source: { provider: 'agy-acp', model: 'subagent' },
            }),
            stream: [],
          },
          { surfaceOp: 'append' },
        )
      }
      const reason: TurnEndReason = item.status === 'completed'
        ? { kind: 'completed' }
        : { kind: 'error', error: { code: 'SUBAGENT_FAILED', message: summary || 'Antigravity subagent failed' } }
      await this.finalizeMirror(childId, reason)
      return
    }

    mirror.lastStatus = item.status
    await sessions?.flush?.(mirror.session).catch(() => {})
  }

  private appendTranscriptEntry(mirror: ActiveMirror, entry: AgyTranscriptEntry): void {
    const formatted = formatTranscriptEntry(entry)
    if (!formatted) return
    if (formatted.role === 'user') {
      mirror.session.append(
        'user/message',
        createUserMessage({
          content: [{ type: 'text', text: formatted.text }],
          source: { kind: 'plugin', plugin: 'agy-acp' } as never,
        }),
        { surfaceOp: 'append' },
      )
      return
    }
    mirror.step += 1
    mirror.session.append(
      'assistant/message',
      {
        turn: 1,
        step: mirror.step,
        message: createAssistantMessage({
          content: [{ type: 'text', text: formatted.text }],
          source: { provider: 'agy-acp', model: 'subagent' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
  }

  private async finalizeMirror(childId: string, reason: TurnEndReason): Promise<void> {
    const mirror = this.mirrors.get(childId)
    if (!mirror || mirror.settled) return
    mirror.settled = true
    this.mirrors.delete(childId)

    const sessions = getOptionalService<SessionsServiceLike>(this.ctx, 'sessions')
    try {
      if (mirror.turnOpen) {
        mirror.session.append('turn/end', { turn: 1, reason })
        mirror.turnOpen = false
      }
      await sessions?.flush?.(mirror.session)
    } catch {
      // Best-effort flush on teardown.
    } finally {
      try {
        mirror.detach()
      } catch {
        // Ignore detach errors during host shutdown.
      }
    }
  }
}
