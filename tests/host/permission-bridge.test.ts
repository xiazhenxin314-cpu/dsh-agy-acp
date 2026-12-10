import assert from 'node:assert/strict'
import test from 'node:test'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { buildSessionHeader, Session, SessionId } from '@deepseek-ai/dsh-session'
import { AcpAgentDriver } from '../../lib/host/driver/acp-agent-driver.js'
import {
  bridgeAcpPermission,
  clearSessionTurboAutoApprove,
  setSessionTurboAutoApprove,
} from '../../lib/host/approval/permission-bridge.js'

const agent = { id: 'agent-1' }

function permissionOptions() {
  return [
    { optionId: 'allow-once', name: 'Once', kind: 'allow_once' },
    { optionId: 'allow-always', name: 'Always', kind: 'allow_always' },
    { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
    { optionId: 'reject-always', name: 'Never', kind: 'reject_always' },
  ]
}

function permissionRequest(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: 'acp-session-1',
    toolCall: { toolCallId: 'call-1', title: 'Run tests', kind: 'execute' },
    options: permissionOptions(),
    ...overrides,
  }
}

function ctxReturning(outcome: string) {
  return { approval: { request: async () => outcome } }
}

test('returns cancelled before asking when the signal is already aborted', async () => {
  let calls = 0
  const ctx = {
    approval: {
      request: async () => {
        calls += 1
        return 'allowed-once'
      },
    },
  }
  const response = await bridgeAcpPermission(
    ctx,
    agent,
    permissionRequest(),
    AbortSignal.abort(),
  )
  assert.deepEqual(response, { outcome: { outcome: 'cancelled' } })
  assert.equal(calls, 0)
})

test('fails closed to reject_once when the approval service is unavailable', async () => {
  const response = await bridgeAcpPermission(
    {},
    agent,
    permissionRequest(),
    new AbortController().signal,
  )
  assert.deepEqual(response, { outcome: { outcome: 'selected', optionId: 'reject-once' } })
})

test('cancels when no rejection option exists and approval is unavailable', async () => {
  const request = permissionRequest({
    options: [{ optionId: 'allow-once', name: 'Once', kind: 'allow_once' }],
  })
  const response = await bridgeAcpPermission({}, agent, request, new AbortController().signal)
  assert.deepEqual(response, { outcome: { outcome: 'cancelled' } })
})

test('maps allowed-once to the allow_once option and forwards the request', async () => {
  let captured: any
  const ctx = {
    approval: {
      request: async (req: any) => {
        captured = req
        return 'allowed-once'
      },
    },
  }
  const signal = new AbortController().signal
  const response = await bridgeAcpPermission(ctx, agent, permissionRequest(), signal)
  assert.deepEqual(response, { outcome: { outcome: 'selected', optionId: 'allow-once' } })
  assert.equal(captured.agent, agent)
  assert.equal(captured.toolName, 'acp_execute')
  assert.equal(captured.callId, 'call-1')
  assert.equal(captured.signal, signal)
  assert.equal(captured.reason, 'Antigravity requests permission: Run tests')
  assert.deepEqual(captured.displayReason, {
    en: 'Antigravity requests permission: Run tests',
    zh: 'Antigravity 请求执行权限：Run tests',
  })
})

test('maps rejected and unavailable to reject_once', async () => {
  for (const outcome of ['rejected', 'unavailable']) {
    const response = await bridgeAcpPermission(
      ctxReturning(outcome),
      agent,
      permissionRequest(),
      new AbortController().signal,
    )
    assert.deepEqual(
      response,
      { outcome: { outcome: 'selected', optionId: 'reject-once' } },
      `outcome ${outcome}`,
    )
  }
})

test('falls back to reject_always when reject_once is not offered', async () => {
  const request = permissionRequest({
    options: [{ optionId: 'never', name: 'Never', kind: 'reject_always' }],
  })
  const response = await bridgeAcpPermission(
    ctxReturning('rejected'),
    agent,
    request,
    new AbortController().signal,
  )
  assert.deepEqual(response, { outcome: { outcome: 'selected', optionId: 'never' } })
})

test('maps a cancelled outcome to an ACP cancellation', async () => {
  const response = await bridgeAcpPermission(
    ctxReturning('cancelled'),
    agent,
    permissionRequest(),
    new AbortController().signal,
  )
  assert.deepEqual(response, { outcome: { outcome: 'cancelled' } })
})

test('treats a signal aborted while awaiting approval as cancelled', async () => {
  const controller = new AbortController()
  const ctx = {
    approval: {
      request: async () => {
        controller.abort()
        return 'allowed-once'
      },
    },
  }
  const response = await bridgeAcpPermission(ctx, agent, permissionRequest(), controller.signal)
  assert.deepEqual(response, { outcome: { outcome: 'cancelled' } })
})

test('allowed-once without an allow option falls back to rejection, else cancels', async () => {
  const rejectOnly = permissionRequest({
    options: [{ optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }],
  })
  assert.deepEqual(
    await bridgeAcpPermission(
      ctxReturning('allowed-once'),
      agent,
      rejectOnly,
      new AbortController().signal,
    ),
    { outcome: { outcome: 'selected', optionId: 'reject-once' } },
  )

  const noOptions = permissionRequest({ options: [] })
  assert.deepEqual(
    await bridgeAcpPermission(
      ctxReturning('allowed-once'),
      agent,
      noOptions,
      new AbortController().signal,
    ),
    { outcome: { outcome: 'cancelled' } },
  )
})

test('derives the proxy tool and title fallbacks from an incomplete tool call', async () => {
  let captured: any
  const ctx = {
    approval: {
      request: async (req: any) => {
        captured = req
        return 'rejected'
      },
    },
  }
  const request = permissionRequest({
    toolCall: { toolCallId: 'call-2', name: 'custom_tool' },
    options: [{ optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }],
  })
  await bridgeAcpPermission(ctx, agent, request, new AbortController().signal)
  assert.equal(captured.toolName, 'custom_tool')
  assert.equal(captured.reason, 'Antigravity requests permission: custom_tool')
})

test('Turbo mode short-circuits BEFORE approval.request() and grants exactly one allow_once', async (t) => {
  t.after(() => clearSessionTurboAutoApprove('turbo-sess-1'))

  let approvalCalls = 0
  const ctx = {
    approval: {
      request: async () => {
        approvalCalls += 1
        return 'rejected' // would reject if reached!
      },
    },
  }
  const turboAgent = { id: 'turbo-sess-1' }
  setSessionTurboAutoApprove('turbo-sess-1', true)

  // The peer offers allow_always, but a one-shot decision never widens the grant.
  const resFull = await bridgeAcpPermission(ctx as any, turboAgent as any, permissionRequest(), new AbortController().signal)
  assert.deepEqual(resFull, { outcome: { outcome: 'selected', optionId: 'allow-once' } })
  assert.notEqual(JSON.stringify(resFull).includes('allow-always'), true)
  assert.equal(approvalCalls, 0)

  const resOnceOnly = await bridgeAcpPermission(
    ctx as any,
    turboAgent as any,
    permissionRequest({ options: [{ optionId: 'allow-once', name: 'Once', kind: 'allow_once' }] }),
    new AbortController().signal,
  )
  assert.deepEqual(resOnceOnly, { outcome: { outcome: 'selected', optionId: 'allow-once' } })
  assert.equal(approvalCalls, 0)
})

test('Turbo mode auto-approves one request on DSH danger-full-access + approval/policy never (avoiding deterministic rejection)', async () => {
  let approvalCalls = 0
  const ctx = {
    approval: {
      request: async () => {
        approvalCalls += 1
        return 'rejected'
      },
    },
  }
  const fullAccessAgent = {
    id: 'full-access-sess',
    session: {
      snapshotEvents: () => [
        { type: 'permission/preset', data: { preset: 'danger-full-access' } },
        { type: 'sandbox/mode', data: { mode: 'danger-full-access' } },
        { type: 'approval/policy', data: { policy: 'never' } },
      ],
    },
  }

  const response = await bridgeAcpPermission(ctx as any, fullAccessAgent as any, permissionRequest(), new AbortController().signal)
  assert.deepEqual(response, { outcome: { outcome: 'selected', optionId: 'allow-once' } })
  assert.equal(approvalCalls, 0)
})

test('A peer offering only allow_always is refused rather than widened when auto-approval applies', async (t) => {
  t.after(() => clearSessionTurboAutoApprove('turbo-sess-2'))
  setSessionTurboAutoApprove('turbo-sess-2', true)
  const response = await bridgeAcpPermission(
    { approval: { request: async () => 'rejected' } } as any,
    { id: 'turbo-sess-2' } as any,
    permissionRequest({
      options: [
        { optionId: 'allow-always', name: 'Always', kind: 'allow_always' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
    }),
    new AbortController().signal,
  )
  assert.deepEqual(response, { outcome: { outcome: 'selected', optionId: 'reject-once' } })
})

test('Interactive workspace-write + ask still delegates to approval.request()', async () => {
  let approvalCalls = 0
  const ctx = {
    approval: {
      request: async () => {
        approvalCalls += 1
        return 'allowed-once'
      },
    },
  }
  const askAgent = {
    id: 'ask-sess',
    session: {
      snapshotEvents: () => [
        { type: 'permission/preset', data: { preset: 'workspace-write' } },
        { type: 'sandbox/mode', data: { mode: 'workspace-write' } },
        { type: 'approval/policy', data: { policy: 'ask' } },
      ],
    },
  }

  const response = await bridgeAcpPermission(ctx as any, askAgent as any, permissionRequest(), new AbortController().signal)
  assert.deepEqual(response, { outcome: { outcome: 'selected', optionId: 'allow-once' } })
  assert.equal(approvalCalls, 1)
})

test('cancelling an active ACP turn immediately aborts a pending approval.request() without deadlocking', async () => {
  const id = SessionId('perm-cancel-deadlock')
  const session = Session.create(id, undefined, buildSessionHeader(id, { cwd: '/repo' }))
  let approvalSignal: AbortSignal | undefined
  let resolvePermission!: (res: unknown) => void
  const permissionDone = new Promise((resolve) => { resolvePermission = resolve })
  let registered: { onPermission: (req: any, sig: AbortSignal) => Promise<any> } | undefined

  const ctx: any = {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    agents: { turnBoundaryOf: () => ({ lastTurn: 0 }) },
    approval: {
      request: (req: { signal: AbortSignal }) => new Promise((resolve) => {
        approvalSignal = req.signal
        if (req.signal.aborted) { resolve('cancelled'); return }
        req.signal.addEventListener('abort', () => resolve('cancelled'), { once: true })
      }),
    },
  }
  const link: any = {
    identity: 'link-perm',
    supportsLoadSession: false,
    newSession: async () => ({ sessionId: 'acp-perm-1' }),
    registerSession: (_id: string, cb: any) => { registered = cb; return () => {} },
    prompt: async (_id: string, _blocks: unknown, turnSignal: AbortSignal) => {
      // Simulate ACP peer sending session/request_permission with a never-aborting SDK signal.
      const sdkSignal = new AbortController().signal
      const permPromise = registered!.onPermission(permissionRequest(), sdkSignal)
      permPromise.then(resolvePermission)
      return new Promise((_resolve, reject) => {
        turnSignal.addEventListener('abort', () => reject(new Error('turn aborted')), { once: true })
      })
    },
    cancel: async () => {},
  }
  const agent: any = {
    id,
    session,
    status: 'idle',
    ctx,
    runMaintenance: (task: (signal: AbortSignal) => Promise<unknown>) => task(new AbortController().signal),
  }
  const driver = new AcpAgentDriver({
    ctx,
    pool: { ensureLink: async () => link } as any,
    sessionStore: {
      stateOf: () => ({ family: 'agy-acp', turnStarted: true, model: 'gemini-4-hydrogen' }),
      isChanging: () => false,
      saveEngine: async () => {},
      get: () => undefined,
      serialize: async (_id: string, fn: () => Promise<unknown>) => fn(),
      set: async () => {},
    } as any,
    mcpBridge: { start: async () => {}, releaseTenant: () => {} } as any,
    mcpCatalog: { describeForAgent: () => [], getImageGenGuidance: () => null } as any,
    config: {} as any,
    brainReader: { recordToolUpdate: () => {} } as any,
  })

  try {
    await driver.admitMessage(agent, createUserMessage({ content: [{ type: 'text', text: 'run cmd' }] }), new AbortController().signal)
    const deadline = Date.now() + 2000
    while (!approvalSignal && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5))
    assert.ok(approvalSignal, 'approval.request should be pending')
    assert.equal(approvalSignal.aborted, false)

    assert.equal(driver.cancelSession(String(id)), true)
    assert.equal(approvalSignal.aborted, true, 'turn cancel must abort the combined approval signal immediately')
    assert.deepEqual(await permissionDone, { outcome: { outcome: 'cancelled' } })
  } finally {
    await driver.dispose()
  }
})
