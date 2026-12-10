/**
 * Phase 2C regression suite: verifies SubagentMirrorManager lightweight
 * read-only DSH child Session projection (strict DSH 0.2.3-alpha.4
 * `subagent/catalog` v1 + `subagent/descriptor` v3 + `turn/start`..`step/start`..
 * `assistant/message`..`step/end`..`turn/end`), `readEvents()` restore
 * deduplication & cursor reconstruction, dispose race safety, terminal transcript
 * flushing, and `SessionController` read-only interception.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { installAcpAgentDriver } from '../../lib/host/driver/session-controller.js'
import {
  deriveMirrorChildId,
  isAgyMirrorChildId,
  SubagentMirrorManager,
} from '../../lib/host/workbench/subagent-mirror.js'

interface RecordedEvent {
  readonly type: string
  readonly data: Record<string, unknown>
}

/** Realistic DSH Session fake: exposes readEvents() (no .events property). */
function createFakeSession(id: string, header: Record<string, unknown>) {
  const log: RecordedEvent[] = []
  return {
    id,
    header,
    _log: log,
    async readEvents() {
      return [...log]
    },
    append(type: string, data: Record<string, unknown>) {
      log.push({ type, data })
    },
  }
}

function createMirrorHarness(parentId = 'sess-parent-1', parentOrigin: string | undefined = undefined) {
  const parentSession = createFakeSession(parentId, {
    cwd: '/workspace/demo',
    createdAt: 1_700_000_000_000,
    ...(parentOrigin ? { origin: parentOrigin } : {}),
  })
  const createdSessions = new Map<string, ReturnType<typeof createFakeSession>>()
  const entered = new Set<string>()
  const announced: string[] = []
  const flushed: string[] = []
  let detachedCount = 0

  const ctx = {
    logger: { warn: () => {}, debug: () => {} },
    agents: {
      get: (id: string) => (id === parentId ? { id: parentId, session: parentSession } : undefined),
    },
    sessionData: {
      exists: async (id: string) => createdSessions.has(id),
      create: async (id: string, meta: Record<string, unknown>) => {
        const s = createFakeSession(id, meta)
        createdSessions.set(id, s)
        return s
      },
      open: async (id: string) => {
        const s = createdSessions.get(id)
        if (!s) throw new Error(`not found: ${id}`)
        return s
      },
    },
    sessions: {
      get: (id: string) => (entered.has(id) ? createdSessions.get(id) : undefined),
      prepare: async (data: ReturnType<typeof createFakeSession>) => data,
      enter: (session: ReturnType<typeof createFakeSession>) => {
        entered.add(session.id)
        return () => {
          entered.delete(session.id)
          detachedCount += 1
        }
      },
      announce: (session: ReturnType<typeof createFakeSession>) => {
        announced.push(session.id)
      },
      flush: async (session: ReturnType<typeof createFakeSession>) => {
        flushed.push(session.id)
      },
    },
  }

  return {
    ctx,
    parentSession,
    createdSessions,
    entered,
    announced,
    flushed,
    getDetachedCount: () => detachedCount,
  }
}

describe('Phase 2C: SubagentMirrorManager read-only DSH child Session projection', () => {
  it('writes strict subagent/catalog v1, descriptor v3, user source, and step/start+assistant/message+step/end triplets', async () => {
    const h = createMirrorHarness()
    const mgr = new SubagentMirrorManager(h.ctx as never)

    await mgr.syncSubagent({
      parentSessionId: 'sess-parent-1',
      promptText: 'Inspect src/host/journal',
      item: {
        id: 'tc-sub-1',
        kind: 'subagent',
        agentName: 'explorer',
        title: 'Side: Inspect src/host/journal',
        status: 'in_progress',
        conversationId: null,
        startedAt: 1_700_000_001_000,
        completedAt: null,
      },
    })

    const childId = deriveMirrorChildId('sess-parent-1', 'tc-sub-1')
    assert.equal(isAgyMirrorChildId(childId), true)
    assert.equal(mgr.isMirrorChild(childId), true)
    assert.deepEqual(h.announced, [childId])
    assert.equal(h.entered.has(childId), true)

    const catalogEvents = h.parentSession._log.filter((e) => e.type === 'subagent/catalog')
    assert.equal(catalogEvents.length, 1)
    assert.deepEqual(catalogEvents[0]!.data, {
      version: 1,
      childId,
      childCreatedAt: 1_700_000_001_000,
      mode: 'one-shot',
      label: 'explorer: Side: Inspect src/host/journal',
    })

    const child = h.createdSessions.get(childId)!
    assert.equal(child.header.origin, 'subagent')
    assert.equal(child.header.parentSession, 'sess-parent-1')
    assert.equal(child.header.cwd, '/workspace/demo')
    assert.equal(child.header.delegationDepth, 1)

    const userMsg = child._log.find((e) => e.type === 'user/message')
    assert.deepEqual((userMsg?.data as { source?: unknown })?.source, { kind: 'user' })

    // Settle via lazy loadTranscript with 50 entries (>40 non-terminal cap)
    const entries = Array.from({ length: 50 }, (_, i) => ({
      index: i,
      type: 'planner' as const,
      text: `Step output #${i + 1}`,
    }))
    await mgr.syncSubagent({
      parentSessionId: 'sess-parent-1',
      item: {
        id: 'tc-sub-1',
        kind: 'subagent',
        agentName: 'explorer',
        title: 'Side: Inspect src/host/journal',
        status: 'completed',
        conversationId: 'conv-agy-123',
        startedAt: 1_700_000_001_000,
        completedAt: 1_700_000_005_000,
        lastActivity: 'Found 3 files',
      },
      loadTranscript: async () => entries,
    })

    assert.equal(h.parentSession._log.filter((e) => e.type === 'subagent/catalog').length, 1)
    assert.equal(child._log.filter((e) => e.type === 'step/start').length, 50)
    assert.equal(child._log.filter((e) => e.type === 'assistant/message').length, 50)
    assert.equal(child._log.filter((e) => e.type === 'step/end').length, 50)
    // Verify step/start precedes assistant/message precedes step/end
    const firstStepIdx = child._log.findIndex((e) => e.type === 'step/start')
    assert.equal(child._log[firstStepIdx + 1]?.type, 'assistant/message')
    assert.equal(child._log[firstStepIdx + 2]?.type, 'step/end')

    const endEv = child._log.find((e) => e.type === 'turn/end')
    assert.deepEqual(endEv?.data, { turn: 1, reason: { kind: 'completed' } })
    assert.equal(h.entered.has(childId), false)
    assert.equal(h.getDetachedCount(), 1)
  })

  it('reconstructs state via readEvents() on restore without duplicating catalog, descriptor, turn/start, or prompt', async () => {
    const h = createMirrorHarness()
    const mgr1 = new SubagentMirrorManager(h.ctx as never)
    const item = {
      id: 'tc-restore-1',
      kind: 'subagent' as const,
      agentName: 'worker',
      title: 'Long running task',
      status: 'in_progress' as const,
      conversationId: null,
      startedAt: 1_700_000_002_000,
      completedAt: null,
    }
    await mgr1.syncSubagent({
      parentSessionId: 'sess-parent-1',
      promptText: 'Run audit',
      item,
      transcript: [{ index: 0, type: 'planner', text: 'Part 1' }],
    })

    // Simulate host restart with a fresh SubagentMirrorManager instance
    const mgr2 = new SubagentMirrorManager(h.ctx as never)
    await mgr2.syncSubagent({
      parentSessionId: 'sess-parent-1',
      promptText: 'Run audit',
      item: { ...item, status: 'completed', completedAt: 1_700_000_009_000 },
      transcript: [
        { index: 0, type: 'planner', text: 'Part 1' },
        { index: 1, type: 'planner', text: 'Part 2' },
      ],
    })

    const childId = deriveMirrorChildId('sess-parent-1', 'tc-restore-1')
    const child = h.createdSessions.get(childId)!
    assert.equal(h.parentSession._log.filter((e) => e.type === 'subagent/catalog').length, 1)
    assert.equal(child._log.filter((e) => e.type === 'subagent/descriptor').length, 1)
    assert.equal(child._log.filter((e) => e.type === 'turn/start').length, 1)
    assert.equal(child._log.filter((e) => e.type === 'user/message').length, 1)
    assert.equal(child._log.filter((e) => e.type === 'assistant/message').length, 2)
    assert.equal(child._log.filter((e) => e.type === 'turn/end').length, 1)
  })

  it('ignores subagent parents (no self-trigger loop) and drains in-flight syncs cleanly on dispose', async () => {
    const hLoop = createMirrorHarness('sess-sub-parent', 'subagent')
    const mgrLoop = new SubagentMirrorManager(hLoop.ctx as never)
    await mgrLoop.syncSubagent({
      parentSessionId: 'sess-sub-parent',
      item: {
        id: 'tc-loop',
        kind: 'subagent',
        agentName: '',
        title: 'Side: should never mirror',
        status: 'in_progress',
        conversationId: null,
        startedAt: 1_700_000_000_000,
        completedAt: null,
      },
    })
    assert.equal(hLoop.createdSessions.size, 0)

    // Race dispose() against an in-flight prepare()
    const hRace = createMirrorHarness()
    let releasePrepare!: () => void
    const origPrepare = hRace.ctx.sessions.prepare
    hRace.ctx.sessions.prepare = async (data) => {
      await new Promise<void>((resolve) => { releasePrepare = resolve })
      return origPrepare(data)
    }
    const mgrRace = new SubagentMirrorManager(hRace.ctx as never)
    const syncP = mgrRace.syncSubagent({
      parentSessionId: 'sess-parent-1',
      item: {
        id: 'tc-race',
        kind: 'subagent',
        agentName: 'reviewer',
        title: 'Review',
        status: 'in_progress',
        conversationId: null,
        startedAt: 1_700_000_003_000,
        completedAt: null,
      },
    })
    await new Promise((r) => setTimeout(r, 5))
    const disposeP = mgrRace.dispose()
    releasePrepare()
    await Promise.all([syncP, disposeP])
    assert.equal(hRace.entered.size, 0, 'no leaked entered session after dispose race')
  })
})

describe('Phase 2C: SessionController read-only mirror interception', () => {
  it('rejects prompt, selectModel, and updateQueue for agym-* mirror sessions before resolveAgent', async () => {
    let resolveCalled = 0
    const controller = {
      ctx: { invocation: undefined },
      resolveAgent: async () => {
        resolveCalled += 1
        return { error: new RemoteError('session/not-found', 'not found', {}) }
      },
      prompt: async () => ({ messageId: 'm1' }),
      cancel: () => ({ accepted: false }),
      selectModel: async () => ({ selected: { provider: 'dsh', model: 'm' } }),
      updateQueue: async () => ({ ok: true }),
    }
    const uninstall = installAcpAgentDriver(
      { sessionController: controller } as never,
      { cancelSession: () => false } as never,
      { isChanging: () => false } as never,
      true,
    )
    const mirrorId = deriveMirrorChildId('sess-parent-1', 'tc-sub-1')
    try {
      await assert.rejects(
        () => controller.prompt({ sessionId: mirrorId } as never, new AbortController().signal),
        (err: unknown) => err instanceof RemoteError && err.code === 'session/agent-busy' && /read-only mirror/i.test(err.message),
      )
      await assert.rejects(
        () => controller.selectModel({ sessionId: mirrorId, provider: 'dsh', model: 'm' } as never),
        (err: unknown) => err instanceof RemoteError && err.code === 'session/agent-busy',
      )
      await assert.rejects(
        () => controller.updateQueue({ sessionId: mirrorId, itemId: 'i1' } as never),
        (err: unknown) => err instanceof RemoteError && err.code === 'session/agent-busy',
      )
      assert.equal(resolveCalled, 0)
    } finally {
      uninstall()
    }
  })
})
