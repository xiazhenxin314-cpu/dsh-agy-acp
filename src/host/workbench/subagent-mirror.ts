/**
 * Projects Antigravity `invoke_subagent` / Swarm runs into lightweight,
 * read-only DSH child Sessions (`origin: 'subagent'`, `mode: 'one-shot'`)
 * without ever spawning a `ReactLoopAgent` or touching `ctx.llm`.
 *
 * Both DSH's native right sidebar and `DSH-better-sidebar` consume these
 * standard durable records (`subagent/catalog` v1 on parent, `subagent/descriptor`
 * v3 + `turn/start`..`step/start`..`assistant/message`..`step/end`..`turn/end`
 * on child) with zero custom sidebar coupling.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionHeaderMeta, TurnEndReason } from '@deepseek-ai/dsh-session'
import type { AgySubagentItem, AgyTranscriptEntry } from '../../shared/workbench-contracts.js'
import { getOptionalService } from '../service-lookup.js'
import {
  AGY_MIRROR_PREFIX,
  appendCustomEvent,
  deriveMirrorChildId,
  formatTranscriptEntry,
  isAgyMirrorChildId,
  readSessionEvents,
  reconstructMirrorState,
  sanitizeLabel,
  truncateText,
} from './subagent-mirror-helpers.js'

export { AGY_MIRROR_PREFIX, deriveMirrorChildId, isAgyMirrorChildId }

const MAX_ENTRIES_PER_SYNC = 40
const MAX_TERMINAL_ENTRIES = 200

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
  readonly loadTranscript?: (() => Promise<readonly AgyTranscriptEntry[] | undefined>) | undefined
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

export class SubagentMirrorManager {
  private readonly mirrors = new Map<string, ActiveMirror>()
  private readonly keyToChildId = new Map<string, string>()
  private readonly parentChildren = new Map<string, Set<string>>()
  private readonly releasedParents = new Set<string>()
  private readonly cataloged = new Set<string>()
  private readonly inflight = new Map<string, Promise<void>>()
  private disposed = false

  constructor(private readonly ctx: Context) {}

  isMirrorChild(sessionId: string): boolean {
    return this.mirrors.has(sessionId) || isAgyMirrorChildId(sessionId)
  }

  /**
   * Synchronize one AGY subagent / Swarm member into a read-only DSH child
   * Session. Serialized per childId so `loadTranscript()` and event appends
   * never race out of order.
   */
  syncSubagent(input: MirrorSubagentInput): Promise<void> {
    if (this.disposed) return Promise.resolve()
    this.releasedParents.delete(input.parentSessionId)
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
    this.releasedParents.add(parentSessionId)
    const childIds = new Set<string>(this.parentChildren.get(parentSessionId) ?? [])
    for (const [k, v] of this.keyToChildId) {
      if (k.startsWith(`${parentSessionId}:`)) childIds.add(v)
    }
    await Promise.all([...childIds].map((id) => this.inflight.get(id)?.catch(() => {})))
    const activeChildren = this.parentChildren.get(parentSessionId)
    if (activeChildren) {
      for (const id of activeChildren) childIds.add(id)
      this.parentChildren.delete(parentSessionId)
    }
    await Promise.all([...childIds].map((id) => this.finalizeMirror(id, { kind: 'aborted', reason: { kind: 'hook', reason: 'agy-mirror:disposed' } })))
    for (const [k, v] of this.keyToChildId) {
      if (k.startsWith(`${parentSessionId}:`) || childIds.has(v)) {
        this.keyToChildId.delete(k)
      }
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    await Promise.all([...this.inflight.values()].map((p) => p.catch(() => {})))
    const ids = [...this.mirrors.keys()]
    await Promise.all(ids.map((id) => this.finalizeMirror(id, { kind: 'aborted', reason: { kind: 'hook', reason: 'agy-mirror:disposed' } })))
    this.parentChildren.clear()
    this.keyToChildId.clear()
    this.cataloged.clear()
    this.releasedParents.clear()
  }

  private isTornDown(parentSessionId: string): boolean {
    return this.disposed || this.releasedParents.has(parentSessionId)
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
    if (this.isTornDown(parentSession.id)) return undefined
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
      if (this.isTornDown(parentSession.id)) return undefined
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
      if (this.isTornDown(parentSession.id)) return undefined
      session = await sessions.prepare(data, { mode })
      if (this.isTornDown(parentSession.id)) return undefined
      detach = sessions.enter(session)
      sessions.announce?.(session)
    }

    const childEvents = await readSessionEvents(session)
    if (this.isTornDown(parentSession.id)) {
      try { detach() } catch {}
      return undefined
    }
    const restored = reconstructMirrorState(childEvents)

    if (!restored.hasDescriptor) {
      appendCustomEvent(session, 'subagent/descriptor', {
        version: 3,
        mode: 'one-shot',
        provider: 'agy-acp',
        label,
      })
    }

    const catalogKey = `${parentSession.id}:${childId}`
    if (!this.cataloged.has(catalogKey)) {
      const parentEvents = await readSessionEvents(parentSession)
      if (this.isTornDown(parentSession.id)) {
        try { detach() } catch {}
        return undefined
      }
      const alreadyCataloged = parentEvents.some(
        (ev) => ev?.type === 'subagent/catalog' && ev.data?.childId === childId,
      )
      if (!alreadyCataloged) {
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
    }

    if (this.isTornDown(parentSession.id)) {
      try { detach() } catch {}
      return undefined
    }

    const mirror: ActiveMirror = {
      childId,
      parentSessionId: parentSession.id,
      session,
      detach,
      turnOpen: restored.turnOpen,
      step: restored.step,
      promptWritten: restored.promptWritten,
      lastMirroredIndex: restored.mirroredEntries,
      lastStatus: item.status,
      settled: restored.settled,
    }
    if (mirror.settled) {
      try { detach() } catch {}
      return mirror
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
    if (this.isTornDown(parentSession.id)) return
    const mirror = await this.ensureMirror(parentSession, childId, input.item)
    if (!mirror || mirror.settled || this.isTornDown(parentSession.id)) return

    const transcript = input.transcript ?? (input.loadTranscript ? await input.loadTranscript().catch(() => undefined) : undefined)
    if (this.isTornDown(parentSession.id) || mirror.settled) return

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
            source: { kind: 'user' },
          }),
          { surfaceOp: 'append' },
        )
      }
      mirror.promptWritten = true
    }

    const isTerminal = item.status === 'completed' || item.status === 'failed'
    if (transcript && transcript.length > mirror.lastMirroredIndex) {
      const batchLimit = isTerminal ? MAX_TERMINAL_ENTRIES : MAX_ENTRIES_PER_SYNC
      const slice = transcript.slice(
        mirror.lastMirroredIndex,
        mirror.lastMirroredIndex + batchLimit,
      )
      for (const entry of slice) {
        this.appendTranscriptEntry(mirror, entry)
      }
      mirror.lastMirroredIndex += slice.length
    }

    if (isTerminal) {
      const summary = (item.error ?? item.lastActivity ?? '').trim()
      if (summary && mirror.step === 0) {
        this.appendAssistantStep(mirror, truncateText(summary))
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

  private appendAssistantStep(mirror: ActiveMirror, text: string): void {
    mirror.step += 1
    mirror.session.append('step/start', { turn: 1, step: mirror.step })
    mirror.session.append(
      'assistant/message',
      {
        turn: 1,
        step: mirror.step,
        message: createAssistantMessage({
          content: [{ type: 'text', text }],
          source: { provider: 'agy-acp', model: 'subagent' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    mirror.session.append('step/end', { turn: 1, step: mirror.step })
  }

  private appendTranscriptEntry(mirror: ActiveMirror, entry: AgyTranscriptEntry): void {
    const formatted = formatTranscriptEntry(entry)
    if (!formatted) return
    if (formatted.role === 'user') {
      mirror.session.append(
        'user/message',
        createUserMessage({
          content: [{ type: 'text', text: formatted.text }],
          source: { kind: 'user' },
        }),
        { surfaceOp: 'append' },
      )
      return
    }
    this.appendAssistantStep(mirror, formatted.text)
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
