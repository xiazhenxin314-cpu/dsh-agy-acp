/** Non-interrupting steer/queue, parked anti-kill, updateQueue, and Stop invariants. */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { ContentBlock as AcpContentBlock, SessionUpdate } from '@agentclientprotocol/sdk'
import type { Inbox, InboxTarget } from '@deepseek-ai/dsh-agent'
import type { MessageId, UserMessage } from '@deepseek-ai/dsh-llm'
import { buildSessionHeader, Session, SessionId } from '@deepseek-ai/dsh-session'
import { AcpAgentDriver } from '../../lib/host/driver/acp-agent-driver.js'
import { installAcpAgentDriver } from '../../lib/host/driver/session-controller.js'

const AGY = 'agy-acp'

function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

async function waitUntil(pred: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!pred()) {
    if (Date.now() > deadline) throw new Error('waitUntil timed out')
    await new Promise((r) => setTimeout(r, 10))
  }
}

function makeInbox(): Pick<Inbox, 'nextTurn' | 'nextStep' | 'append' | 'replace' | 'remove'> {
  const queues: Record<InboxTarget, UserMessage[]> = { 'next-turn': [], 'next-step': [] }
  return {
    get nextTurn() { return queues['next-turn'] },
    get nextStep() { return queues['next-step'] },
    append(target: InboxTarget, message: UserMessage) {
      // Mirrors dsh-agent-loop: indexing queues[target] throws TypeError if arguments are swapped.
      if (target !== 'next-turn' && target !== 'next-step') {
        throw new TypeError(`Invalid InboxTarget: ${String(target)}`)
      }
      queues[target].push(message)
    },
    replace(id: MessageId, message: UserMessage) {
      const ti = queues['next-turn'].findIndex(m => m.id === id)
      if (ti >= 0) { queues['next-turn'][ti] = message; return true }
      const si = queues['next-step'].findIndex(m => m.id === id)
      if (si >= 0) { queues['next-step'][si] = message; return true }
      return false
    },
    remove(id: MessageId) {
      const ti = queues['next-turn'].findIndex(m => m.id === id)
      if (ti >= 0) { queues['next-turn'].splice(ti, 1); return true }
      const si = queues['next-step'].findIndex(m => m.id === id)
      if (si >= 0) { queues['next-step'].splice(si, 1); return true }
      return false
    },
  }
}

function makeHarness(options: {
  readonly quietMs?: { readonly withText?: number; readonly withoutText?: number }
  readonly admitDelay?: () => Promise<void>
  readonly assertCanRun?: () => Promise<void>
  readonly failBindCommit?: (reqId: string) => boolean
  readonly compaction?: {
    noteTurnStarted(): void
    observeOccupancy(): void
    noteTurnSettled(agent: unknown, opts?: { readonly deferStart?: boolean }): void
  }
} = {}) {
  const id = SessionId('queue-sess-1')
  const session = Session.create(id, undefined, buildSessionHeader(id, { cwd: '/repo' }) as never)
  const inbox = makeInbox()
  const native = new AbortController()
  let nativeSteerCalls = 0
  const agent: any = {
    id,
    session,
    status: 'idle',
    inbox,
    ctx: {},
    send: async () => { throw new Error('native agent.send must never be called for AGY') },
    steer: () => { nativeSteerCalls += 1; throw new Error('native agent.steer must never be called for AGY') },
    whenIdle: async () => {},
    runMaintenance(task: (signal: AbortSignal) => Promise<unknown>) {
      return task(native.signal)
    },
    cancel() { native.abort() },
  }

  const retiredPrompts: string[] = []
  const boundPrompts: string[] = []
  const fileUploads = {
    resolve: () => undefined,
    bindPrompt: (_a: unknown, _r: unknown, reqId: string) => {
      boundPrompts.push(reqId)
      let committed = false
      return {
        commit() { if (options.failBindCommit?.(reqId)) throw new Error(`bind commit failed: ${reqId}`); committed = true },
        [Symbol.dispose]() { if (!committed) retiredPrompts.push(`disposed:${reqId}`) },
      }
    },
    retirePrompt: (_a: unknown, reqId: string) => { retiredPrompts.push(reqId) },
  }

  const attachments = {
    admitPromptContent: async (parts: readonly unknown[]) => {
      if (options.admitDelay) await options.admitDelay()
      return parts
    },
    fileHostPath: (ref: { path?: string }) => ref.path,
  }

  const emitted: Array<{ event: string; payload: unknown }> = []
  const ctx: any = {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    agents: {
      get: (sid: string) => (sid === id ? agent : undefined),
      turnBoundaryOf: (s: Session) => {
        const ends = s.snapshotEvents().filter((e) => e.type === 'turn/end').length
        return { lastTurn: ends }
      },
    },
    attachments,
    fileUploads,
    emit: (event: string, payload: unknown) => { emitted.push({ event, payload }) },
  }

  const prompts: Array<{
    blocks: AcpContentBlock[]
    text: string
    gate: ReturnType<typeof deferred<{ stopReason: 'end_turn' | 'cancelled' }>>
    emit: (u: SessionUpdate) => void
  }> = []
  let cancelCalls = 0
  let onUpdate: ((u: SessionUpdate) => void) | undefined

  const link = {
    identity: 'link-queue-test',
    closed: false,
    supportsLoadSession: false,
    newSession: async () => ({ sessionId: 'acp-q-1' }),
    setSessionModel: async () => {},
    setSessionMode: async () => {},
    registerSession: (_acpId: string, callbacks: { onUpdate: (u: SessionUpdate) => void }) => {
      onUpdate = callbacks.onUpdate
      return () => { onUpdate = undefined }
    },
    prompt: (_acpId: string, blocks: AcpContentBlock[]) => {
      const gate = deferred<{ stopReason: 'end_turn' | 'cancelled' }>()
      const text = blocks.filter((b): b is { type: 'text'; text: string } => b.type === 'text').map(b => b.text).join('\n')
      prompts.push({ blocks, text, gate, emit: (u) => onUpdate?.(u) })
      return gate.promise
    },
    cancel: async () => {
      cancelCalls += 1
      const current = prompts.at(-1)
      current?.gate.resolve({ stopReason: 'cancelled' })
    },
  }

  const records = new Map<string, any>()
  const store: any = {
    stateOf: () => ({ family: AGY, turnStarted: false, modelId: 'gemini-3-pro' }),
    isChanging: () => false,
    hydrateEngine: async () => {},
    saveEngine: async () => {},
    get: (sid: string) => records.get(sid),
    serialize: async (_sid: string, fn: () => Promise<unknown>) => fn(),
    set: async (sid: string, rec: unknown) => { records.set(sid, rec) },
    delete: async (sid: string) => { records.delete(sid) },
  }

  const driver = new AcpAgentDriver({
    ctx,
    config: {} as never,
    pool: { ensureLink: async () => link } as never,
    sessionStore: store,
    mcpBridge: { start: async () => {}, releaseTenant: () => {} } as never,
    mcpCatalog: { describeForAgent: () => [], getImageGenGuidance: () => null } as never,
    assertCanRun: options.assertCanRun,
    compaction: options.compaction as never,
    ...(options.quietMs ? { quietMs: options.quietMs } : {}),
  })

  const promptReq = (text: string, opts: { mode?: 'queue' | 'steer'; requestId?: string; extraBlocks?: unknown[] } = {}) => ({
    sessionId: id,
    requestId: opts.requestId ?? `req-${Math.random().toString(36).slice(2, 8)}`,
    mode: opts.mode ?? 'queue',
    content: [{ type: 'text', text }, ...(opts.extraBlocks ?? [])],
  }) as never

  return {
    id, agent, inbox, ctx, store, driver, prompts, retiredPrompts, boundPrompts, emitted,
    get cancelCalls() { return cancelCalls },
    get nativeSteerCalls() { return nativeSteerCalls },
    promptReq,
  }
}

describe('Mainline A: non-interrupting steer/queue & parked anti-kill', () => {
  it('exposes promptRequired steering probe and dispatches steering ahead of queued FIFO without session/cancel', async () => {
    const h = makeHarness()
    try {
      assert.equal(h.driver.canSteer(h.agent), 'promptRequired')

      const p1 = h.driver.admitPrompt(h.agent, h.promptReq('Turn 1', { requestId: 'r1' }), new AbortController().signal)
      await p1
      await waitUntil(() => h.prompts.length === 1)

      // While Turn 1 is active, enqueue 2 normal items and 1 steering item.
      await h.driver.admitPrompt(h.agent, h.promptReq('Queued A', { mode: 'queue', requestId: 'r-q1' }), new AbortController().signal)
      await h.driver.admitPrompt(h.agent, h.promptReq('Steer Urgent', { mode: 'steer', requestId: 'r-s1' }), new AbortController().signal)
      await h.driver.admitPrompt(h.agent, h.promptReq('Queued B', { mode: 'queue', requestId: 'r-q2' }), new AbortController().signal)

      assert.equal(h.cancelCalls, 0, 'queue/steer must NEVER send session/cancel')
      assert.equal(h.inbox.nextStep.length, 1)
      assert.equal(h.inbox.nextTurn.length, 2)

      // Duplicate requestId while queued is idempotent.
      await h.driver.admitPrompt(h.agent, h.promptReq('Steer Urgent', { mode: 'steer', requestId: 'r-s1' }), new AbortController().signal)
      assert.equal(h.inbox.nextStep.length, 1)

      // Finish Turn 1 naturally -> Steer Urgent must dispatch first!
      h.prompts[0]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done 1' } } as SessionUpdate)
      h.prompts[0]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.prompts.length === 2)
      assert.match(h.prompts[1]!.text, /Steer Urgent/)

      // Finish Steer Urgent -> Queued A dispatches next (FIFO).
      h.prompts[1]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done S1' } } as SessionUpdate)
      h.prompts[1]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.prompts.length === 3)
      assert.match(h.prompts[2]!.text, /Queued A/)

      // Finish Queued A -> Queued B dispatches last.
      h.prompts[2]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done Q1' } } as SessionUpdate)
      h.prompts[2]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.prompts.length === 4)
      assert.match(h.prompts[3]!.text, /Queued B/)

      h.prompts[3]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done Q2' } } as SessionUpdate)
      h.prompts[3]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.agent.status === 'idle')
      assert.equal(h.cancelCalls, 0)
      assert.equal(h.inbox.nextStep.length, 0)
      assert.equal(h.inbox.nextTurn.length, 0)
    } finally {
      await h.driver.dispose()
    }
  })

  it('never kills a parked async-subagent prompt when user sends queue or steer, and auto-dispatches after natural settlement', async () => {
    const h = makeHarness({ quietMs: { withText: 20, withoutText: 30 } })
    try {
      await h.driver.admitPrompt(h.agent, h.promptReq('Start subagent', { requestId: 'r-park-1' }), new AbortController().signal)
      await waitUntil(() => h.prompts.length === 1)

      // Emit invoke_subagent + interim text so Turn 1 soft-yields into parked state.
      h.prompts[0]!.emit({ sessionUpdate: 'tool_call', toolCallId: 'tc-sub', title: 'invoke_subagent', name: 'invoke_subagent', kind: 'other', status: 'in_progress' } as unknown as SessionUpdate)
      h.prompts[0]!.emit({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-sub', status: 'completed' } as unknown as SessionUpdate)
      h.prompts[0]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working in background...' } } as SessionUpdate)

      // Wait for Turn 1 to soft-yield (agent becomes idle while ACP prompt stays parked).
      await waitUntil(() => h.agent.status === 'idle')
      assert.equal(h.prompts.length, 1)

      // User sends both a queued and a steer prompt while parked -> ZERO session/cancel!
      await h.driver.admitPrompt(h.agent, h.promptReq('After subagent queue', { mode: 'queue', requestId: 'r-after-q' }), new AbortController().signal)
      await h.driver.admitPrompt(h.agent, h.promptReq('After subagent steer', { mode: 'steer', requestId: 'r-after-s' }), new AbortController().signal)
      assert.equal(h.cancelCalls, 0, 'new user input must NOT cancel a parked subagent prompt')
      assert.equal(h.prompts.length, 1)
      assert.equal(h.inbox.nextStep.length, 1)
      assert.equal(h.inbox.nextTurn.length, 1)

      // Parked prompt settles naturally -> steer dispatches first, then queued.
      h.prompts[0]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.prompts.length === 2)
      assert.match(h.prompts[1]!.text, /After subagent steer/)
      h.prompts[1]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Steer reply' } } as SessionUpdate)
      h.prompts[1]!.gate.resolve({ stopReason: 'end_turn' })

      await waitUntil(() => h.prompts.length === 3)
      assert.match(h.prompts[2]!.text, /After subagent queue/)
      h.prompts[2]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Queue reply' } } as SessionUpdate)
      h.prompts[2]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.agent.status === 'idle')
      assert.equal(h.cancelCalls, 0)
    } finally {
      await h.driver.dispose()
    }
  })

  it('supports updateQueue (edit, remove, steer) via SessionController wrapper without tripping native agent.steer()', async () => {
    const h = makeHarness()
    let nativeUpdateQueueCalls = 0
    const controller: any = {
      ctx: h.ctx,
      resolveAgent: async (sid: string) => (sid === h.id ? { agent: h.agent } : { error: { code: 'session/not-found' } }),
      prompt: async () => ({ accepted: true }),
      cancel: () => ({ accepted: true }),
      selectModel: async () => ({ accepted: true }),
      updateQueue: async () => { nativeUpdateQueueCalls += 1; return { accepted: true } },
    }
    h.ctx.sessionController = controller
    const uninstall = installAcpAgentDriver(h.ctx, h.driver, h.store, true)
    try {
      await h.driver.admitPrompt(h.agent, h.promptReq('Turn 1', { requestId: 'r-u1' }), new AbortController().signal)
      await waitUntil(() => h.prompts.length === 1)

      await h.driver.admitPrompt(h.agent, h.promptReq('Item to edit', { mode: 'queue', requestId: 'r-edit' }), new AbortController().signal)
      await h.driver.admitPrompt(h.agent, h.promptReq('Item to remove', { mode: 'queue', requestId: 'r-rem' }), new AbortController().signal)
      await h.driver.admitPrompt(h.agent, h.promptReq('Item to promote', { mode: 'queue', requestId: 'r-steer' }), new AbortController().signal)

      const [mEdit, mRem, mSteer] = h.inbox.nextTurn
      assert.ok(mEdit && mRem && mSteer)

      // Reject non-text edit and blank edit per DSH native error codes.
      await assert.rejects(
        () => controller.updateQueue({ sessionId: h.id, itemId: mEdit.id, action: { kind: 'edit', content: [{ type: 'image' }] } }),
        (err: { code?: string; details?: { reason?: string } }) => err.code === 'session/attachment-invalid' && err.details?.reason === 'QUEUE_EDIT_NON_TEXT',
      )
      await assert.rejects(
        () => controller.updateQueue({ sessionId: h.id, itemId: mEdit.id, action: { kind: 'edit', content: [{ type: 'text', text: '   ' }] } }),
        (err: { code?: string }) => err.code === 'gateway/bad-request',
      )

      // Edit first item, remove second item (retiring its prompt upload), promote third item to steering.
      await controller.updateQueue({ sessionId: h.id, itemId: mEdit.id, action: { kind: 'edit', content: [{ type: 'text', text: 'Edited text!' }] } })
      await controller.updateQueue({ sessionId: h.id, itemId: mRem.id, action: { kind: 'remove' } })
      assert.ok(h.retiredPrompts.includes('r-rem'))
      await controller.updateQueue({ sessionId: h.id, itemId: mSteer.id, action: { kind: 'steer' } })
      assert.equal(h.nativeSteerCalls, 0, 'updateQueue(steer) must NOT call native agent.steer()')
      assert.equal(nativeUpdateQueueCalls, 0)

      // Promoting an already-steering item fails with session/steer-unavailable.
      await assert.rejects(
        () => controller.updateQueue({ sessionId: h.id, itemId: mSteer.id, action: { kind: 'steer' } }),
        (err: { code?: string }) => err.code === 'session/steer-unavailable',
      )
      // Unknown item fails with session/queue-item-not-found.
      await assert.rejects(
        () => controller.updateQueue({ sessionId: h.id, itemId: 'missing-id', action: { kind: 'remove' } }),
        (err: { code?: string }) => err.code === 'session/queue-item-not-found',
      )

      // Finish Turn 1 -> promoted item runs first, then the edited text (never the removed item).
      h.prompts[0]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } as SessionUpdate)
      h.prompts[0]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.prompts.length === 2)
      assert.match(h.prompts[1]!.text, /Item to promote/)
      h.prompts[1]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } as SessionUpdate)
      h.prompts[1]!.gate.resolve({ stopReason: 'end_turn' })

      await waitUntil(() => h.prompts.length === 3)
      assert.match(h.prompts[2]!.text, /Edited text!/)
      h.prompts[2]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } as SessionUpdate)
      h.prompts[2]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.agent.status === 'idle')
      assert.equal(h.prompts.length, 3)
    } finally {
      uninstall()
      await h.driver.dispose()
    }
  })

  it('reaches a running continuable DSH subagent inbox via updateQueue despite resolveAgent reporting session/agent-busy (D1)', async () => {
    const h = makeHarness()
    const subagentId = SessionId('queue-subagent-1')
    const subagentSession = Session.create(subagentId, undefined, buildSessionHeader(subagentId, { cwd: '/repo' }) as never)
    const subagent: any = {
      id: subagentId,
      session: subagentSession,
      status: 'running',
      inbox: makeInbox(),
      ctx: {},
      send: async () => {},
      steer: () => {},
      whenIdle: async () => {},
      runMaintenance: (task: (signal: AbortSignal) => Promise<unknown>) => task(new AbortController().signal),
      cancel() {},
    }
    // DSH's resolver reports EVERY subagent-owned live Agent as session/agent-busy
    // (apiSessionSubagentOwnershipError), even a continuable child whose own inbox
    // is perfectly mutable — native updateQueue() instead consults ctx.agents first.
    const busy = () => Object.assign(new Error(`session "${subagentId}" is owned by subagent routing`), { code: 'session/agent-busy' })
    let subagentLive = true
    let resolveAgentCalls = 0
    let nativeUpdateQueueCalls = 0
    const controller: any = {
      ctx: h.ctx,
      resolveAgent: async (sid: string) => {
        resolveAgentCalls += 1
        if (sid === subagentId) throw busy()
        return sid === h.id ? { agent: h.agent } : { error: { code: 'session/not-found' } }
      },
      prompt: async () => ({ accepted: true }),
      cancel: () => ({ accepted: true }),
      selectModel: async () => ({ accepted: true }),
      updateQueue: async () => { nativeUpdateQueueCalls += 1; return { accepted: true } },
    }
    h.ctx.sessionController = controller
    h.ctx.agents.get = (sid: string) => (subagentLive && sid === subagentId ? subagent : sid === h.id ? h.agent : undefined)

    const origStateOf = h.store.stateOf
    h.store.stateOf = (s: unknown) => (s === subagentSession ? { family: 'deepseek', turnStarted: true } : origStateOf(s))
    const driverQueueCalls: unknown[] = []
    const realDriverUpdateQueue = h.driver.updateQueue.bind(h.driver)
    ;(h.driver as unknown as { updateQueue: (a: unknown, r: unknown) => unknown }).updateQueue = (a: unknown, r: unknown) => {
      driverQueueCalls.push({ a, r })
      return realDriverUpdateQueue(a as never, r as never)
    }
    const uninstall = installAcpAgentDriver(h.ctx, h.driver, h.store, true)
    try {
      const request = { sessionId: subagentId, itemId: 'sub-item-1', action: { kind: 'steer' } }
      assert.deepEqual(await controller.updateQueue(request), { accepted: true })
      assert.equal(resolveAgentCalls, 0, 'a live Agent must be used before resolveAgent() is consulted')
      assert.equal(nativeUpdateQueueCalls, 1, 'the subagent mutation must reach the native updateQueue')
      assert.equal(driverQueueCalls.length, 0, 'a DSH subagent must never be routed into the AGY queue')

      // Control: with no live Agent the resolver path still governs, so the same
      // request keeps failing with session/agent-busy instead of leaking through.
      subagentLive = false
      await assert.rejects(
        () => controller.updateQueue(request),
        (err: { code?: string }) => err.code === 'session/agent-busy',
      )
      assert.equal(resolveAgentCalls, 1)
      assert.equal(nativeUpdateQueueCalls, 1)
    } finally {
      uninstall()
      h.store.stateOf = origStateOf
      await h.driver.dispose()
    }
  })

  it('explicit Stop cancels active turn, preserves inbox items, and NEVER auto-launches queued items', async () => {
    const h = makeHarness()
    try {
      await h.driver.admitPrompt(h.agent, h.promptReq('Turn 1', { requestId: 'r-stop-1' }), new AbortController().signal)
      await waitUntil(() => h.prompts.length === 1)
      await h.driver.admitPrompt(h.agent, h.promptReq('Queued before stop', { mode: 'queue', requestId: 'r-stop-q' }), new AbortController().signal)
      await h.driver.admitPrompt(h.agent, h.promptReq('Steer before stop', { mode: 'steer', requestId: 'r-stop-s' }), new AbortController().signal)

      assert.equal(h.driver.cancelSession(h.id), true)
      await waitUntil(() => h.agent.status === 'idle')
      await new Promise((r) => setTimeout(r, 40))

      assert.equal(h.cancelCalls, 1)
      assert.equal(h.prompts.length, 1, 'queued/steering items must NOT auto-launch after explicit Stop')
      assert.equal(h.inbox.nextTurn.length, 1, 'inbox preserves queued items per DSH keepInbox: true')
      assert.equal(h.inbox.nextStep.length, 1, 'inbox preserves steering items per DSH keepInbox: true')
    } finally {
      await h.driver.dispose()
    }
  })

  it('handles the race where the active turn settles while prepareAcpAdmission is awaiting', async () => {
    const admitGate = deferred<void>()
    let admitCount = 0
    const h = makeHarness({
      admitDelay: async () => {
        admitCount += 1
        if (admitCount === 2) await admitGate.promise
      },
    })
    try {
      await h.driver.admitPrompt(h.agent, h.promptReq('Turn 1', { requestId: 'r-race-1' }), new AbortController().signal)
      await waitUntil(() => h.prompts.length === 1)

      // Start admitting Turn 2 while Turn 1 is active, paused inside attachment admission.
      const p2 = h.driver.admitPrompt(h.agent, h.promptReq('Turn 2 race', { mode: 'steer', requestId: 'r-race-2' }), new AbortController().signal)

      // Turn 1 settles BEFORE Turn 2 finishes prepareAcpAdmission.
      h.prompts[0]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done 1' } } as SessionUpdate)
      h.prompts[0]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.agent.status === 'idle')

      // Now unblock Turn 2's admission -> it must launch immediately rather than stranding in inbox!
      admitGate.resolve()
      await p2
      await waitUntil(() => h.prompts.length === 2)
      assert.match(h.prompts[1]!.text, /Turn 2 race/)
      h.prompts[1]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done 2' } } as SessionUpdate)
      h.prompts[1]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.agent.status === 'idle')
      assert.equal(h.retiredPrompts.length, 0, 'prepared binding must not be prematurely disposed on idle-race handoff')
    } finally {
      await h.driver.dispose()
    }
  })

  it('waits for a resumed parked Turn T+1 to finish before draining queued prompts', async () => {
    const h = makeHarness({ quietMs: { withText: 20, withoutText: 30 } })
    try {
      await h.driver.admitPrompt(h.agent, h.promptReq('Start bg task', { requestId: 'r-res-1' }), new AbortController().signal)
      await waitUntil(() => h.prompts.length === 1)

      h.prompts[0]!.emit({ sessionUpdate: 'tool_call', toolCallId: 'tc-bg', title: 'invoke_subagent', name: 'invoke_subagent', kind: 'other', status: 'in_progress' } as unknown as SessionUpdate)
      h.prompts[0]!.emit({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-bg', status: 'completed' } as unknown as SessionUpdate)
      h.prompts[0]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Started...' } } as SessionUpdate)
      await waitUntil(() => h.agent.status === 'idle')

      // Enqueue while parked, then let subagent resume Turn T+1 on the same ACP prompt.
      await h.driver.admitPrompt(h.agent, h.promptReq('Followup after resume', { mode: 'steer', requestId: 'r-res-s' }), new AbortController().signal)
      assert.equal(h.cancelCalls, 0)
      assert.equal(h.prompts.length, 1)

      h.prompts[0]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Subagent finished!' } } as SessionUpdate)
      await waitUntil(() => h.agent.status === 'running')
      assert.equal(h.prompts.length, 1, 'queued item must wait while Turn T+1 is running')

      h.prompts[0]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.prompts.length === 2)
      assert.match(h.prompts[1]!.text, /Followup after resume/)
      h.prompts[1]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Handled followup' } } as SessionUpdate)
      h.prompts[1]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.agent.status === 'idle')
      assert.equal(h.cancelCalls, 0)
    } finally {
      await h.driver.dispose()
    }
  })

  it('suppresses drain on releaseSession and forwards non-AGY updateQueue to native controller', async () => {
    const h = makeHarness()
    let nativeCalls = 0
    const dshAgent = { id: SessionId('dsh-other'), session: h.agent.session, status: 'running' } as any
    const controller: any = {
      ctx: h.ctx,
      resolveAgent: async (sid: string) => (sid === dshAgent.id ? { agent: dshAgent } : { agent: h.agent }),
      prompt: async () => ({ accepted: true }),
      cancel: () => ({ accepted: true }),
      selectModel: async () => ({ accepted: true }),
      updateQueue: async () => { nativeCalls += 1; return { accepted: true } },
    }
    const origStateOf = h.store.stateOf
    h.store.stateOf = (s: unknown) => (s === dshAgent.session ? { family: 'deepseek', turnStarted: false } : origStateOf(s))
    h.ctx.sessionController = controller
    const uninstall = installAcpAgentDriver(h.ctx, h.driver, h.store, true)
    try {
      await controller.updateQueue({ sessionId: dshAgent.id, itemId: 'any', action: { kind: 'remove' } })
      assert.equal(nativeCalls, 1, 'non-AGY session must pass updateQueue straight to native controller')

      h.store.stateOf = origStateOf
      await h.driver.admitPrompt(h.agent, h.promptReq('Turn 1', { requestId: 'r-rel-1' }), new AbortController().signal)
      await waitUntil(() => h.prompts.length === 1)
      await h.driver.admitPrompt(h.agent, h.promptReq('Queued before release', { mode: 'queue', requestId: 'r-rel-q' }), new AbortController().signal)
      h.driver.releaseSession(h.agent)
      await new Promise((r) => setTimeout(r, 40))
      assert.equal(h.prompts.length, 1, 'releaseSession must not drain queued items')
    } finally {
      uninstall()
      await h.driver.dispose()
    }
  })

  it('deduplicates a retried requestId while the initial direct turn is still awaiting admission', async () => {
    const admitGate = deferred<void>()
    let calls = 0
    const h = makeHarness({
      admitDelay: async () => {
        calls += 1
        if (calls === 1) await admitGate.promise
      },
    })
    try {
      const p1 = h.driver.admitPrompt(h.agent, h.promptReq('First try', { requestId: 'req-dup-inflight' }), new AbortController().signal)
      await new Promise((r) => setTimeout(r, 15))
      // Retry arrives before Turn 1 finishes prepare() -> must return accepted without enqueuing a duplicate!
      const p2 = await h.driver.admitPrompt(h.agent, h.promptReq('First try', { requestId: 'req-dup-inflight' }), new AbortController().signal)
      assert.deepEqual(p2, { accepted: true })
      assert.equal(h.inbox.nextTurn.length, 0)
      assert.equal(h.inbox.nextStep.length, 0)

      admitGate.resolve()
      await p1
      await waitUntil(() => h.prompts.length === 1)
      h.prompts[0]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done once' } } as SessionUpdate)
      h.prompts[0]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.agent.status === 'idle')
      await new Promise((r) => setTimeout(r, 30))
      assert.equal(h.prompts.length, 1, 'retried requestId must never execute a second time')
    } finally {
      await h.driver.dispose()
    }
  })

  it('preserves queued items and retries after whenIdle when drain hits transient maintenance contention', async () => {
    const h = makeHarness()
    const origRun = h.agent.runMaintenance
    const idleGate = deferred<void>()
    let failOnce = false
    h.agent.runMaintenance = (task: (signal: AbortSignal) => Promise<unknown>) => {
      if (failOnce) {
        failOnce = false
        throw new Error('maintenance busy')
      }
      return origRun(task)
    }
    h.agent.whenIdle = () => idleGate.promise
    try {
      await h.driver.admitPrompt(h.agent, h.promptReq('Turn 1', { requestId: 'r-m1' }), new AbortController().signal)
      await waitUntil(() => h.prompts.length === 1)
      await h.driver.admitPrompt(h.agent, h.promptReq('Queued survive', { mode: 'queue', requestId: 'r-m2' }), new AbortController().signal)

      // Next runMaintenance call (drain for r-m2) throws synchronously -> item stays in inbox, retries after whenIdle!
      failOnce = true
      h.prompts[0]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done 1' } } as SessionUpdate)
      h.prompts[0]!.gate.resolve({ stopReason: 'end_turn' })
      await new Promise((r) => setTimeout(r, 30))
      assert.equal(h.inbox.nextTurn.length, 1, 'queued item must NOT be lost on transient maintenance busy')
      assert.equal(h.prompts.length, 1)

      idleGate.resolve()
      await waitUntil(() => h.prompts.length === 2)
      assert.match(h.prompts[1]!.text, /Queued survive/)
      h.prompts[1]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done 2' } } as SessionUpdate)
      h.prompts[1]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.agent.status === 'idle')
    } finally {
      await h.driver.dispose()
    }
  })

  it('preserves queued item in inbox without infinite loop when async pre-commit dispatch fails (F-02)', async () => {
    let runCount = 0
    let failNext = false
    const h = makeHarness({
      assertCanRun: async () => {
        runCount += 1
        if (failNext) {
          failNext = false
          throw new Error('transient pre-commit failure')
        }
      },
    })
    try {
      await h.driver.admitPrompt(h.agent, h.promptReq('Turn 1', { requestId: 'r-f02-1' }), new AbortController().signal)
      await waitUntil(() => h.prompts.length === 1)
      await h.driver.admitPrompt(h.agent, h.promptReq('Must not be lost', { mode: 'queue', requestId: 'r-f02-2' }), new AbortController().signal)
      assert.equal(h.inbox.nextTurn.length, 1)

      // Fail async pre-commit when drainNextQueued runs for r-f02-2.
      failNext = true
      h.prompts[0]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done 1' } } as SessionUpdate)
      h.prompts[0]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.agent.status === 'idle')
      await new Promise((r) => setTimeout(r, 40))

      assert.equal(h.inbox.nextTurn.length, 1, 'pre-commit dispatch failure must NOT drop queued item from inbox')
      assert.equal(runCount, 3, 'must suppress auto-drain after pre-commit failure (#1 Turn 1, #2 enqueue check, #3 failed drain; no #4)')
      assert.equal(h.prompts.length, 1)

      // Subsequent user turn preserves strict FIFO: preserved queued item dispatches FIRST, then Turn 2 resume.
      await h.driver.admitPrompt(h.agent, h.promptReq('Turn 2 resume', { requestId: 'r-f02-3' }), new AbortController().signal)
      await waitUntil(() => h.prompts.length === 2)
      assert.match(h.prompts[1]!.text, /Must not be lost/)
      h.prompts[1]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done 2' } } as SessionUpdate)
      h.prompts[1]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.prompts.length === 3)
      assert.match(h.prompts[2]!.text, /Turn 2 resume/)
      assert.equal(h.inbox.nextTurn.length, 0)
      h.prompts[2]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done 3' } } as SessionUpdate)
      h.prompts[2]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.agent.status === 'idle')
    } finally {
      await h.driver.dispose()
    }
  })

  it('runs prepared.commit() before onCommitted and fires onPreCommitFailure if commit() throws (F-12)', async () => {
    const h = makeHarness()
    let onCommittedCalls = 0
    let onPreCommitFailureCalls = 0
    try {
      const receipt = (h.driver as unknown as {
        launchTurn: (
          agent: unknown,
          caller: AbortSignal,
          prepare: (signal: AbortSignal) => Promise<unknown>,
          hooks?: { onCommitted?: () => void; onPreCommitFailure?: (error: unknown) => void },
        ) => Promise<unknown>
      }).launchTurn(
        h.agent,
        new AbortController().signal,
        async () => ({
          message: {
            id: 'msg-f12',
            role: 'user',
            source: { kind: 'user', rpcId: 'r-f12' },
            content: [{ type: 'text', text: 'F-12 commit throw' }],
          },
          latestAcpBlocks: [{ type: 'text', text: 'F-12 commit throw' }],
          commit() { throw new Error('upload binding commit failed') },
          [Symbol.dispose]() {},
        }),
        {
          onCommitted: () => { onCommittedCalls += 1 },
          onPreCommitFailure: () => { onPreCommitFailureCalls += 1 },
        },
      )
      await assert.rejects(receipt, /upload binding commit failed/)
      await waitUntil(() => h.agent.status === 'idle')
      assert.equal(onCommittedCalls, 0, 'onCommitted (removeById) must NOT run when prepared.commit() throws')
      assert.equal(onPreCommitFailureCalls, 1, 'onPreCommitFailure must fire when prepared.commit() throws')
    } finally {
      await h.driver.dispose()
    }
  })

  it('rejects updateQueue remove/edit while an item is being claimed by drainNextQueued (I-01)', async () => {
    const gate = deferred<void>()
    let calls = 0
    const h = makeHarness({
      assertCanRun: async () => {
        calls += 1
        if (calls === 3) await gate.promise
      },
    })
    try {
      await h.driver.admitPrompt(h.agent, h.promptReq('Turn 1', { requestId: 'r-i01-1' }), new AbortController().signal)
      await waitUntil(() => h.prompts.length === 1)
      await h.driver.admitPrompt(h.agent, h.promptReq('Claiming item', { mode: 'queue', requestId: 'r-i01-2' }), new AbortController().signal)
      const itemId = h.inbox.nextTurn[0]!.id

      h.prompts[0]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done 1' } } as SessionUpdate)
      h.prompts[0]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => calls === 3)

      assert.throws(
        () => h.driver.updateQueue(h.agent, { sessionId: h.id, itemId, action: { kind: 'remove' } }),
        (err: unknown) => (err as { code?: string }).code === 'session/queue-item-not-found',
      )
      gate.resolve()
      await waitUntil(() => h.prompts.length === 2)
      h.prompts[1]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done 2' } } as SessionUpdate)
      h.prompts[1]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.agent.status === 'idle')
    } finally {
      // Fail fast: a failed assertion above must never leave assertCanRun parked on this gate,
      // otherwise dispose() blocks on the in-flight turn and the suite dies by timeout instead of
      // reporting the real assertion (N-02). Resolving twice is a no-op.
      gate.resolve()
      await h.driver.dispose()
    }
  })

  it('does not leave a phantom queued item when admit() prepared.commit() throws (I-02)', async () => {
    const h = makeHarness({ failBindCommit: (reqId) => reqId === 'r-i02-phantom' })
    try {
      await h.driver.admitPrompt(h.agent, h.promptReq('Turn 1', { requestId: 'r-i02-1' }), new AbortController().signal)
      await waitUntil(() => h.prompts.length === 1)
      await assert.rejects(
        h.driver.admitPrompt(h.agent, h.promptReq('Phantom', { mode: 'queue', requestId: 'r-i02-phantom' }), new AbortController().signal),
        /bind commit failed/,
      )
      assert.equal(h.inbox.nextTurn.length, 0, 'failed commit must never leave a phantom message in inbox')
      h.prompts[0]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done 1' } } as SessionUpdate)
      h.prompts[0]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.agent.status === 'idle')
      await new Promise((r) => setTimeout(r, 30))
      assert.equal(h.prompts.length, 1)
    } finally {
      await h.driver.dispose()
    }
  })

  it('flushes deferred mid-turn compaction when drainNextQueued fails pre-commit (I-03)', async () => {
    const settleCalls: Array<{ readonly deferStart?: boolean }> = []
    let failDrain = false
    const h = makeHarness({
      assertCanRun: async () => { if (failDrain) { failDrain = false; throw new Error('drain failed') } },
      compaction: {
        noteTurnStarted() {},
        observeOccupancy() {},
        noteTurnSettled(_agent, opts) { settleCalls.push(opts ?? {}) },
      },
    })
    try {
      await h.driver.admitPrompt(h.agent, h.promptReq('Turn 1', { requestId: 'r-i03-1' }), new AbortController().signal)
      await waitUntil(() => h.prompts.length === 1)
      await h.driver.admitPrompt(h.agent, h.promptReq('Queued Q1', { mode: 'queue', requestId: 'r-i03-2' }), new AbortController().signal)

      failDrain = true
      h.prompts[0]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done 1' } } as SessionUpdate)
      h.prompts[0]!.gate.resolve({ stopReason: 'end_turn' })
      await waitUntil(() => h.agent.status === 'idle')
      await new Promise((r) => setTimeout(r, 40))

      assert.equal(settleCalls.length, 2, 'must follow up deferred compaction with a non-deferred settle when drain fails')
      assert.equal(settleCalls[0]?.deferStart, true)
      assert.equal(settleCalls[1]?.deferStart, undefined)
    } finally {
      await h.driver.dispose()
    }
  })

  it('keeps strict FIFO after explicit Stop and terminates when idle with pending inbox items (I-04)', async () => {
    const h = makeHarness()
    try {
      await h.driver.admitPrompt(h.agent, h.promptReq('Turn 1', { requestId: 'r-i04-1' }), new AbortController().signal)
      await waitUntil(() => h.prompts.length === 1)
      await h.driver.admitPrompt(h.agent, h.promptReq('Preserved Q1', { mode: 'queue', requestId: 'r-i04-q1' }), new AbortController().signal)
      assert.equal(h.inbox.nextTurn.length, 1)

      // Explicit Stop: the active turn aborts, the queued item survives, and nothing auto-launches.
      assert.equal(h.driver.cancelSession(h.id), true)
      await waitUntil(() => h.agent.status === 'idle')
      await new Promise((r) => setTimeout(r, 40))
      assert.equal(h.cancelCalls, 1)
      assert.equal(h.prompts.length, 1, 'Stop must not auto-launch the preserved item')
      assert.equal(h.inbox.nextTurn.length, 1, 'Stop must preserve the queued item')

      // Termination sentinel: the session is idle yet the inbox is non-empty. admit() must take the
      // enqueue branch (isBusyForImmediateTurn() || hasPending()) and return. Dropping that `hasPending`
      // disjunct makes admit() recurse into itself without ever draining, so this call would blow the
      // stack/heap instead of resolving.
      const receipt = await h.driver.admitPrompt(
        h.agent,
        h.promptReq('New after Stop', { mode: 'queue', requestId: 'r-i04-new' }),
        new AbortController().signal,
      )
      assert.deepEqual(receipt, { accepted: true }, 'admit() must resolve, not recurse, when idle with pending items')

      // Strict FIFO: the pre-Stop item dispatches first, the newly submitted one only after it settles.
      await waitUntil(() => h.prompts.length === 2)
      assert.match(h.prompts[1]!.text, /Preserved Q1/, 'strict FIFO must dispatch the pre-Stop item first')
      h.prompts[1]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done Q1' } } as SessionUpdate)
      h.prompts[1]!.gate.resolve({ stopReason: 'end_turn' })

      await waitUntil(() => h.prompts.length === 3)
      assert.match(h.prompts[2]!.text, /New after Stop/, 'the post-Stop submission must run second')
      h.prompts[2]!.emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done New' } } as SessionUpdate)
      h.prompts[2]!.gate.resolve({ stopReason: 'end_turn' })

      await waitUntil(() => h.agent.status === 'idle')
      await new Promise((r) => setTimeout(r, 30))
      assert.equal(h.prompts.length, 3, 'exactly three turns: the stopped one plus the two queued ones')
      assert.equal(h.inbox.nextTurn.length, 0, 'queue must be empty once strict FIFO drains')
      assert.equal(h.cancelCalls, 1, 'only the explicit Stop cancels; queue dispatch never does')
    } finally {
      await h.driver.dispose()
    }
  })
})
