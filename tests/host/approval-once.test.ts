/**
 * Defence-in-depth matrix for the ACP ↔ DSH permission bridge.
 *
 * P0-09: an approval that DSH answered with a single, already-consumed grant
 * must never be handed to the ACP peer as a persistent `allow_always` — not on
 * the ordinary `allowed-once` path and not on the Turbo / full-access
 * short-circuit. Every fixture here is synthetic and benign (a read tool call
 * with plain option ids); nothing reproduces a real host, profile, or peer.
 *
 * Runs against the built host artifacts, exactly like the sibling bridge test:
 * rebuild lib before running (`pnpm run build:host`), never against a stale lib.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  bridgeAcpPermission,
  clearSessionTurboAutoApprove,
  getSessionTurboAutoApprove,
  resolveTurboSource,
  setSessionTurboAutoApprove,
} from '../../lib/host/approval/permission-bridge.js'

const OPTIONS = () => [
  { optionId: 'allow-once', name: 'Once', kind: 'allow_once' },
  { optionId: 'allow-always', name: 'Always', kind: 'allow_always' },
  { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
  { optionId: 'reject-always', name: 'Never', kind: 'reject_always' },
]

const ONLY_ALWAYS = () => [{ optionId: 'allow-always', name: 'Always', kind: 'allow_always' }]
const ONLY_ALWAYS_PLUS_REJECT = () => [
  { optionId: 'allow-always', name: 'Always', kind: 'allow_always' },
  { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
]

function agent(overrides: Record<string, unknown> = {}) {
  return { id: 'agent-benign', session: { snapshotEvents: () => [] }, ...overrides }
}

function request(options: unknown[] = OPTIONS()) {
  return {
    sessionId: 'acp-session-benign',
    toolCall: { toolCallId: 'call-benign', title: 'List workspace files', kind: 'read' },
    options,
  }
}

function ctxReturning(outcome: string) {
  return { approval: { request: async () => outcome } }
}

function ctxThrowing(message = 'approval.request() outside an open turn') {
  return {
    approval: {
      request: async () => {
        throw new Error(message)
      },
    },
  }
}

const allowOnce = { outcome: { outcome: 'selected', optionId: 'allow-once' } }
const rejectOnce = { outcome: { outcome: 'selected', optionId: 'reject-once' } }
const cancelled = { outcome: { outcome: 'cancelled' } }

function ask(ctx: unknown, subject: unknown, req: unknown, signal = new AbortController().signal, options?: unknown) {
  return bridgeAcpPermission(ctx as never, subject as never, req as never, signal, options as never)
}

test('Turbo grants exactly one approval even when allow_always is offered', async () => {
  let approvalCalls = 0
  const ctx = { approval: { request: async () => { approvalCalls += 1; return 'rejected' } } }
  setSessionTurboAutoApprove('agent-benign', true)
  try {
    assert.deepEqual(await ask(ctx, agent(), request()), allowOnce)
    assert.equal(approvalCalls, 0, 'Turbo must short-circuit before the approval service')
  } finally {
    clearSessionTurboAutoApprove('agent-benign')
  }
})

test('Turbo refuses instead of widening to allow_always when no single-shot grant is offered', async () => {
  const ctx = ctxReturning('rejected')
  setSessionTurboAutoApprove('agent-benign', true)
  try {
    assert.deepEqual(await ask(ctx, agent(), request(ONLY_ALWAYS_PLUS_REJECT())), rejectOnce)
    assert.deepEqual(await ask(ctx, agent(), request(ONLY_ALWAYS())), cancelled)
  } finally {
    clearSessionTurboAutoApprove('agent-benign')
  }
})

test('an allowed-once decision maps to allow_once, never to allow_always', async () => {
  const response = await ask(ctxReturning('allowed-once'), agent(), request())
  assert.deepEqual(response, allowOnce)
})

test('an allowed-once decision fails closed when the peer offers only allow_always', async () => {
  assert.deepEqual(await ask(ctxReturning('allowed-once'), agent(), request(ONLY_ALWAYS_PLUS_REJECT())), rejectOnce)
  assert.deepEqual(await ask(ctxReturning('allowed-once'), agent(), request(ONLY_ALWAYS())), cancelled)
})

test('rejected, unavailable, and out-of-vocabulary outcomes all deny', async () => {
  for (const outcome of ['rejected', 'unavailable', 'something-else']) {
    assert.deepEqual(
      await ask(ctxReturning(outcome), agent(), request()),
      rejectOnce,
      `outcome ${outcome}`,
    )
  }
})

test('a throwing approval request fails closed instead of escaping to the peer', async () => {
  const response = await ask(ctxThrowing(), agent(), request())
  assert.deepEqual(response, rejectOnce)
})

test('cancellation wins over a late allowed-once answer', async () => {
  const controller = new AbortController()
  const ctx = {
    approval: {
      request: async () => {
        controller.abort()
        return 'allowed-once'
      },
    },
  }
  assert.deepEqual(await ask(ctx, agent(), request(), controller.signal), cancelled)
})

test('a missing approval service denies without a Turbo stance', async () => {
  assert.deepEqual(await ask({}, agent(), request()), rejectOnce)
})

test('revoking the per-session grant returns requests to the DSH approval seam', async () => {
  let approvalCalls = 0
  let decision = 'rejected'
  const ctx = { approval: { request: async () => { approvalCalls += 1; return decision } } }
  const subject = agent({ id: 'agent-revoke' })
  setSessionTurboAutoApprove('agent-revoke', true)
  try {
    assert.equal(getSessionTurboAutoApprove('agent-revoke'), true)
    assert.equal(resolveTurboSource({} as never, subject as never), 'session-override')
    assert.deepEqual(await ask(ctx, subject, request()), allowOnce)
    assert.equal(approvalCalls, 0)

    clearSessionTurboAutoApprove('agent-revoke')
    assert.equal(getSessionTurboAutoApprove('agent-revoke'), undefined)
    assert.equal(resolveTurboSource({} as never, subject as never), 'none')

    assert.deepEqual(await ask(ctx, subject, request()), rejectOnce)
    assert.equal(approvalCalls, 1, 'after revocation the bridge must ask the seam')

    decision = 'allowed-once'
    assert.deepEqual(await ask(ctx, subject, request()), allowOnce)
    assert.equal(approvalCalls, 2, 'the post-revocation grant is still single-shot')
  } finally {
    clearSessionTurboAutoApprove('agent-revoke')
  }
})

test('a preset label alone never enables auto-approval (stale fallback removed)', async () => {
  const subject = {
    id: 'agent-preset-only',
    session: { snapshotEvents: () => [{ type: 'permission/preset', data: { preset: 'danger-full-access' } }] },
  }
  assert.equal(resolveTurboSource({} as never, subject as never), 'none')
  assert.deepEqual(await ask(ctxReturning('rejected'), subject, request()), rejectOnce)
})

test('durable full-access knobs grant once, never as allow_always', async () => {
  const subject = {
    id: 'agent-full-access',
    session: {
      snapshotEvents: () => [
        { type: 'sandbox/mode', data: { mode: 'danger-full-access' } },
        { type: 'approval/policy', data: { policy: 'never' } },
      ],
    },
  }
  assert.equal(resolveTurboSource({} as never, subject as never), 'session-policy')
  assert.deepEqual(await ask(ctxReturning('rejected'), subject, request()), allowOnce)
})

test('an explicit caller opt-out vetoes the global auto-approve default', async () => {
  const subject = agent({ id: 'agent-config' })
  const options = { config: { turboAutoApprove: { get: () => true } } }
  assert.equal(resolveTurboSource({} as never, subject as never, options as never), 'global-config')
  assert.deepEqual(
    await ask(ctxReturning('rejected'), subject, request(), new AbortController().signal, { ...options, turboAutoApprove: false }),
    rejectOnce,
  )
})
