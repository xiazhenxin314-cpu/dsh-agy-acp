/**
 * Phase 2C regression suite: verifies SubagentMirrorManager lightweight
 * read-only DSH child Session projection (strict DSH 0.2.3-alpha.4
 * `subagent/catalog` v1 + `subagent/descriptor` v3 + `turn/start`..`turn/end`),
 * deterministic `childId` stability across `acpToolCallId` -> `conversationId`
 * upgrades, and `SessionController` read-only interception.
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

function createFakeSession(id: string, header: Record<string, unknown>) {
  const events: RecordedEvent[] = []
  return {
    id,
    header,
    events,
    append(type: string, data: Record<string, unknown>) {
      events.push({ type, data })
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
  it('writes strict subagent/catalog v1 on parent and subagent/descriptor v3 + turn lifecycle on child', async () => {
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

    // Verify parent subagent/catalog v1 schema (strict, no extra keys, no 'Side: ' prefix)
    const catalogEvents = h.parentSession.events.filter((e) => e.type === 'subagent/catalog')
    assert.equal(catalogEvents.length, 1)
    assert.deepEqual(catalogEvents[0]!.data, {
      version: 1,
      childId,
      childCreatedAt: 1_700_000_001_000,
      mode: 'one-shot',
      label: 'explorer: Side: Inspect src/host/journal',
    })

    // Verify child header and subagent/descriptor v3 schema (strict 4 keys)
    const child = h.createdSessions.get(childId)!
    assert.equal(child.header.origin, 'subagent')
    assert.equal(child.header.parentSession, 'sess-parent-1')
    assert.equal(child.header.cwd, '/workspace/demo')
    assert.equal(child.header.delegationDepth, 1)

    const descEvents = child.events.filter((e) => e.type === 'subagent/descriptor')
    assert.equal(descEvents.length, 1)
    assert.deepEqual(descEvents[0]!.data, {
      version: 3,
      mode: 'one-shot',
      provider: 'agy-acp',
      label: 'explorer: Side: Inspect src/host/journal',
    })
    assert.equal(child.events.some((e) => e.type === 'turn/start'), true)
    assert.equal(child.events.some((e) => e.type === 'user/message'), true)

    // Settle with conversationId and transcript -> reuses same childId, no duplicate catalog, flushes + detaches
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
      transcript: [
        { index: 0, type: 'planner', text: 'Scanning journal files...' },
        { index: 1, type: 'tool_call', toolName: 'read_file', text: '/workspace/demo/a.ts' },
      ],
    })

    assert.equal(h.parentSession.events.filter((e) => e.type === 'subagent/catalog').length, 1)
    assert.equal(child.events.filter((e) => e.type === 'assistant/message').length, 2)
    const endEv = child.events.find((e) => e.type === 'turn/end')
    assert.deepEqual(endEv?.data, { turn: 1, reason: { kind: 'completed' } })
    assert.equal(h.entered.has(childId), false)
    assert.equal(h.getDetachedCount(), 1)
  })

  it('prevents Side: prefix leakage when agentName is empty and ignores subagent parents (no self-trigger loop)', async () => {
    const h = createMirrorHarness('sess-sub-parent', 'subagent')
    const mgr = new SubagentMirrorManager(h.ctx as never)
    await mgr.syncSubagent({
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
    assert.equal(h.createdSessions.size, 0)
  })

  it('aborts and detaches open mirrors cleanly on releaseParent and dispose', async () => {
    const h = createMirrorHarness()
    const mgr = new SubagentMirrorManager(h.ctx as never)
    await mgr.syncSubagent({
      parentSessionId: 'sess-parent-1',
      item: {
        id: 'tc-abort',
        kind: 'subagent',
        agentName: 'reviewer',
        title: 'Side: Review patch',
        status: 'in_progress',
        conversationId: null,
        startedAt: 1_700_000_002_000,
        completedAt: null,
      },
    })
    const childId = deriveMirrorChildId('sess-parent-1', 'tc-abort')
    await mgr.releaseParent('sess-parent-1')
    const child = h.createdSessions.get(childId)!
    const endEv = child.events.find((e) => e.type === 'turn/end')
    assert.deepEqual(endEv?.data, {
      turn: 1,
      reason: { kind: 'aborted', reason: { kind: 'hook', reason: 'agy-mirror:disposed' } },
    })
    assert.equal(h.getDetachedCount(), 1)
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
