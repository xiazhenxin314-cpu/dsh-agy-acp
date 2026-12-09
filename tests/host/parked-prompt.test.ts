/**
 * Parked ACP prompt: measured 4s/8s yields, one-request resume, ACP-first cancel.
 * Uses a scripted recorder/link/jobs so the test pins the protocol, not a projection.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import type { PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { AGY_NOTICE_SOURCE } from '../../lib/shared/agy-notices.js'
import type { AcpAgentLink } from '../../lib/host/acp/agent-link.js'
import type { AcpTurnRecorder } from '../../lib/host/journal/recorder-types.js'
import {
  ParkedPromptManager,
  runPromptWithSoftYield,
  type RunPromptWithSoftYieldParams,
} from '../../lib/host/driver/parked-prompt.js'

const tick = (ms = 5) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

interface RecorderFacts {
  turnOpen: boolean
  settledInvokeSubagent: boolean
  subagentRole?: string
  visibleText: boolean
  openCalls: number
  pendingCalls: number
}

interface FakeRecorder {
  readonly turn: number
  readonly facts: RecorderFacts
  readonly started: UserMessage[]
  readonly updates: SessionUpdate[]
  readonly completes: Array<{ response: PromptResponse; completion: unknown }>
  readonly failures: unknown[]
  softYieldCalls: number
  startTurn(message: UserMessage): void
  handleUpdate(update: SessionUpdate): void
  completeTurn(response: PromptResponse, completion: unknown): void
  failTurn(error: unknown, completion: unknown): void
  yieldObservation(): RecorderFacts
  softYieldTurn(): boolean
}

function createRecorder(turn = 1): FakeRecorder {
  const facts: RecorderFacts = {
    turnOpen: true,
    settledInvokeSubagent: false,
    visibleText: false,
    openCalls: 0,
    pendingCalls: 0,
  }
  const recorder: FakeRecorder = {
    turn,
    facts,
    started: [],
    updates: [],
    completes: [],
    failures: [],
    softYieldCalls: 0,
    startTurn(message) { recorder.started.push(message) },
    handleUpdate(update) { recorder.updates.push(update) },
    completeTurn(response, completion) { recorder.completes.push({ response, completion }) },
    failTurn(error, completion) { recorder.failures.push({ error, completion }) },
    yieldObservation() { return facts },
    softYieldTurn() {
      recorder.softYieldCalls += 1
      if (!facts.turnOpen) return false
      facts.turnOpen = false
      return true
    },
  }
  return recorder
}

function createLink() {
  const state = {
    promptCalls: 0,
    cancels: [] as string[],
    closes: [] as string[],
    closed: false,
    signal: undefined as AbortSignal | undefined,
    resolvePrompt: undefined as ((response: PromptResponse) => void) | undefined,
    rejectPrompt: undefined as ((error: unknown) => void) | undefined,
    onUpdate: undefined as ((update: SessionUpdate) => void) | undefined,
    onPermission: undefined as ((request: unknown, signal: AbortSignal) => Promise<unknown>) | undefined,
  }
  const link = {
    get closed() { return state.closed },
    registerSession(_id: string, callbacks: {
      onUpdate: (update: SessionUpdate) => void
      onPermission: (request: unknown, signal: AbortSignal) => Promise<unknown>
    }) {
      state.onUpdate = callbacks.onUpdate
      state.onPermission = callbacks.onPermission
      return () => { state.onUpdate = undefined }
    },
    prompt(_id: string, _blocks: unknown, signal?: AbortSignal) {
      state.promptCalls += 1
      state.signal = signal
      return new Promise<PromptResponse>((resolve, reject) => {
        state.resolvePrompt = resolve
        state.rejectPrompt = reject
      })
    },
    async cancel(id: string) { state.cancels.push(id) },
    async closeSession(id: string) { state.closes.push(id); return true },
  }
  return { state, link: link as unknown as AcpAgentLink }
}

function createJobs() {
  const jobs = new Map<string, { owner: string; cancel: (reason?: string) => void }>()
  let seq = 0
  const service = {
    start(spec: { owner: string; run: () => { cancel: (reason?: string) => void } }) {
      const id = `agy-wait-${++seq}`
      const hooks = spec.run()
      jobs.set(id, { owner: spec.owner, cancel: hooks.cancel })
      return id
    },
    kill(id: string, caller?: string, reason?: string) {
      const job = jobs.get(id)
      assert.ok(job, `unknown job ${id}`)
      assert.equal(caller, job.owner, 'only the owning session may stop the wait job')
      job.cancel(reason)
      return 'requested' as const
    },
    remove(id: string) { jobs.delete(id) },
    attachController() { return () => {} },
    ids() { return [...jobs.keys()] },
  }
  return { service, jobs }
}

function createHarness(options: {
  quiet?: { withText?: number; withoutText?: number }
  cancelAckTimeoutMs?: number
  jobs?: ReturnType<typeof createJobs>['service']
  turnSignal?: AbortSignal
  onInvalidated?: (error: { reason: string }) => Promise<void>
} = {}) {
  const linkRuntime = createLink()
  const errors: unknown[] = []
  const session = { lastTurn: 0 }
  const ctx = {
    get(name: string) { return name === 'jobs' ? options.jobs : undefined },
    agents: { turnBoundaryOf: () => ({ lastTurn: session.lastTurn }) },
  } as unknown as Context
  const manager = new ParkedPromptManager(ctx, {
    cancelAckTimeoutMs: options.cancelAckTimeoutMs ?? 80,
    onError: (error) => { errors.push(error) },
  })
  const recorder = createRecorder(1)
  const resumed: FakeRecorder[] = []
  const resumeRuns: Array<{ startedAt: number }> = []
  const finalSettlements: Array<{ response: PromptResponse; aborted: boolean }> = []
  const onUpdates: SessionUpdate[] = []
  const base: RunPromptWithSoftYieldParams = {
    manager,
    sessionId: 'sess-1',
    agent: { id: 'sess-1', session } as unknown as Agent,
    link: linkRuntime.link,
    acpSessionId: 'acp-1',
    acpPrompt: [{ type: 'text', text: 'go' }],
    turnSignal: options.turnSignal ?? new AbortController().signal,
    onUpdateFailure: () => {},
    recorder: recorder as unknown as AcpTurnRecorder,
    quietMs: options.quiet ?? { withText: 25, withoutText: 45 },
    progressPollMs: 5,
    cancelAckTimeoutMs: options.cancelAckTimeoutMs ?? 80,
    onPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
    onFinalSettlement: async (response, aborted) => { finalSettlements.push({ response, aborted }) },
    createResumeRecorder: (turn) => {
      const next = createRecorder(turn)
      resumed.push(next)
      return next as unknown as AcpTurnRecorder
    },
    runResumedTurn: async (_agent, run) => {
      resumeRuns.push({ startedAt: Date.now() })
      await run(new AbortController().signal, () => undefined)
    },
    onUpdate: (update) => { onUpdates.push(update) },
    ...(options.onInvalidated === undefined ? {} : { onInvalidated: options.onInvalidated as never }),
  }
  const emit = (update: SessionUpdate) => { linkRuntime.state.onUpdate?.(update) }
  const start = (overrides: Partial<RunPromptWithSoftYieldParams> = {}) =>
    runPromptWithSoftYield({ ...base, ...overrides })
  return { ctx, manager, recorder, resumed, resumeRuns, finalSettlements, onUpdates, link: linkRuntime.state, start, emit, errors }
}

const textChunk = (text: string): SessionUpdate => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } as SessionUpdate)
const toolCall = (id: string, name: string): SessionUpdate => ({
  sessionUpdate: 'tool_call',
  toolCallId: id,
  name,
  title: name,
  kind: 'other',
  status: 'completed',
  rawInput: { Role: 'Code Reviewer', Prompt: 'audit' },
} as unknown as SessionUpdate)

test('with-text quiet window parks Turn 1, opens Turn 2 on the same ACP request', async () => {
  const h = createHarness({ quiet: { withText: 25, withoutText: 45 } })
  h.recorder.facts.settledInvokeSubagent = true
  h.recorder.facts.subagentRole = 'Code Reviewer'
  h.recorder.facts.visibleText = true
  const prompt = h.start()
  h.emit(textChunk('I have started the Code Reviewer subagent.'))

  const outcome = await prompt
  assert.equal(outcome.outcome, 'parked')
  assert.equal(h.manager.has('sess-1'), true)
  assert.equal(h.link.promptCalls, 1, 'parking never sends a second prompt')
  assert.ok(h.recorder.softYieldCalls >= 1)

  h.emit(textChunk('Code review passed with zero P0 findings.'))
  await tick(10)
  assert.equal(h.resumeRuns.length, 1)
  assert.equal(h.resumed.length, 1)
  const turn2 = h.resumed[0]!
  assert.equal(turn2.started.length, 1)
  assert.equal((turn2.started[0]!.source as { kind?: string }).kind, AGY_NOTICE_SOURCE)
  assert.match((turn2.started[0]!.source as { summary?: string }).summary ?? '', /Code Reviewer/)

  h.link.resolvePrompt?.({ stopReason: 'end_turn' } as PromptResponse)
  await tick(10)
  assert.equal(turn2.completes.length, 1)
  assert.equal(h.finalSettlements.length, 1)
  assert.equal(h.manager.has('sess-1'), false)
  assert.equal(h.link.promptCalls, 1, 'the resumed turn reused the parked request')
})

test('silent variant uses the longer no-text window after a settled invoke_subagent', async () => {
  const h = createHarness({ quiet: { withText: 25, withoutText: 45 } })
  h.recorder.facts.settledInvokeSubagent = true
  const prompt = h.start()
  h.emit(toolCall('sub-1', 'invoke_subagent'))
  await tick(30)
  assert.equal(h.manager.has('sess-1'), false, 'the shorter window must not apply without text')
  const outcome = await prompt
  assert.equal(outcome.outcome, 'parked')
})

test('an unsettled or pending call blocks the yield until the turn is call-free', async () => {
  const h = createHarness({ quiet: { withText: 20, withoutText: 40 } })
  h.recorder.facts.settledInvokeSubagent = true
  h.recorder.facts.visibleText = true
  h.recorder.facts.openCalls = 1
  const prompt = h.start()
  h.emit(textChunk('waiting'))
  await tick(60)
  assert.equal(h.manager.has('sess-1'), false)
  h.recorder.facts.openCalls = 0
  h.recorder.facts.pendingCalls = 0
  h.emit(textChunk('still waiting'))
  const outcome = await prompt
  assert.equal(outcome.outcome, 'parked')
})

test('stopping the native wait job cancels ACP-first and voids the binding on timeout', async () => {
  const jobsRuntime = createJobs()
  const invalidated: Array<{ reason: string }> = []
  let hookFinished = false
  const h = createHarness({
    jobs: jobsRuntime.service,
    cancelAckTimeoutMs: 50,
    onInvalidated: async (error) => {
      invalidated.push(error)
      await tick(10)
      hookFinished = true
    },
  })
  h.recorder.facts.settledInvokeSubagent = true
  h.recorder.facts.subagentRole = 'Auditor'
  h.recorder.facts.visibleText = true
  const prompt = h.start()
  h.emit(textChunk('Waiting on auditor.'))
  await prompt
  assert.equal(jobsRuntime.service.ids().length, 1)
  const jobId = jobsRuntime.service.ids()[0]!

  assert.throws(() => jobsRuntime.service.kill(jobId, 'sess-other'), /owning session/)
  jobsRuntime.service.kill(jobId, 'sess-1')
  assert.deepEqual(h.link.cancels, ['acp-1'], 'one wire cancel notification')
  assert.equal(h.link.signal?.aborted, false, 'no local abort before the peer answers')

  await tick(100)
  assert.equal(invalidated.length, 1)
  assert.equal(invalidated[0]?.reason, 'timeout')
  assert.equal(hookFinished, true, 'drain awaited the invalidation hook')
  assert.deepEqual(h.link.closes, ['acp-1'])
  assert.equal(h.link.signal?.aborted, true, 'local abort only after voiding')
  assert.equal(h.manager.has('sess-1'), false)
  assert.equal(h.resumed.length, 0, 'a voided prompt never opens Turn 2')
  assert.deepEqual(jobsRuntime.service.ids(), [], 'the wait row is removed after settlement')
})

test('peer-confirmed cancel drains without a local abort and never resumes', async () => {
  const h = createHarness({ cancelAckTimeoutMs: 200 })
  h.recorder.facts.settledInvokeSubagent = true
  h.recorder.facts.visibleText = true
  const prompt = h.start()
  h.emit(textChunk('waiting'))
  await prompt

  const drain = h.manager.cancelAndDrain('sess-1')
  assert.deepEqual(h.link.cancels, ['acp-1'])
  assert.equal(h.link.signal?.aborted, false)
  h.link.resolvePrompt?.({ stopReason: 'cancelled' } as PromptResponse)
  const outcome = await drain
  assert.equal(outcome.outcome, 'drained')
  assert.equal(h.link.signal?.aborted, false, 'the peer settlement is what drains it')
  assert.equal(h.manager.has('sess-1'), false)
  assert.equal(h.resumed.length, 0)
  assert.equal(h.finalSettlements.length, 0, 'a user cancel is not replayed as a resumed turn')
})

test('concurrent admissions coalesce on one drain and one cancel notification', async () => {
  const h = createHarness({ cancelAckTimeoutMs: 200 })
  h.recorder.facts.settledInvokeSubagent = true
  h.recorder.facts.visibleText = true
  const prompt = h.start()
  h.emit(textChunk('waiting'))
  await prompt
  const first = h.manager.cancelAndDrain('sess-1')
  const second = h.manager.cancelAndDrain('sess-1')
  assert.equal(first, second)
  h.link.resolvePrompt?.({ stopReason: 'cancelled' } as PromptResponse)
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.outcome, 'drained')
  assert.equal(b.outcome, 'drained')
  assert.deepEqual(h.link.cancels, ['acp-1'])
})

test('frames while parked still reach the read-only hook without resuming', async () => {
  const h = createHarness({ cancelAckTimeoutMs: 200 })
  h.recorder.facts.settledInvokeSubagent = true
  h.recorder.facts.visibleText = true
  const prompt = h.start()
  h.emit(textChunk('waiting'))
  await prompt

  const occupancy = { sessionUpdate: 'usage_update', used: 512, size: 1024 } as unknown as SessionUpdate
  h.emit(occupancy)
  await tick(10)
  assert.equal(h.resumed.length, 0, 'occupancy alone is not resume evidence')
  assert.equal(h.manager.has('sess-1'), true)
  assert.ok(h.onUpdates.some((update) => update.sessionUpdate === 'usage_update'))

  h.emit(textChunk('back with results'))
  await tick(5)
  assert.equal(h.resumed.length, 1)
  h.link.resolvePrompt?.({ stopReason: 'end_turn' } as PromptResponse)
  await tick(10)
})

test('resumed append failure cancels the peer and never commits a successful watermark', async () => {
  const h = createHarness({ cancelAckTimeoutMs: 200 })
  h.recorder.facts.settledInvokeSubagent = true
  h.recorder.facts.visibleText = true
  let persisted = 0
  const prompt = h.start({ onFinalSettlement: async () => { persisted++ } })
  h.emit(textChunk('waiting'))
  await prompt
  h.emit(textChunk('resumed'))
  await tick(5)
  const resumed = h.resumed[0]!
  const error = new Error('append failed')
  resumed.handleUpdate = () => { throw error }
  h.emit(textChunk('second chunk'))
  assert.deepEqual(h.link.cancels, ['acp-1'])
  assert.equal(h.link.signal?.aborted, false)
  h.link.resolvePrompt?.({ stopReason: 'cancelled' } as PromptResponse)
  await tick(10)
  assert.deepEqual(resumed.failures, [{ error, completion: undefined }])
  assert.equal(resumed.completes.length, 0)
  assert.equal(persisted, 0)
  assert.equal(h.manager.has('sess-1'), false)
})

test('a parked peer failure is reported and never impersonates a resumed answer', async () => {
  const h = createHarness({ cancelAckTimeoutMs: 200 })
  h.recorder.facts.settledInvokeSubagent = true
  h.recorder.facts.visibleText = true
  const failures: unknown[] = []
  const prompt = h.start({ onParkedFailure: error => { failures.push(error) } })
  h.emit(textChunk('waiting'))
  await prompt
  const failure = new Error('peer rejected the pending prompt')
  h.link.rejectPrompt?.(failure)
  await tick(10)
  assert.deepEqual(failures, [failure])
  assert.equal(h.resumed.length, 0)
  assert.equal(h.manager.has('sess-1'), false)
})

test('active turn cancel is ACP-first and never fabricates a local settlement', async () => {
  const controller = new AbortController()
  const h = createHarness({ turnSignal: controller.signal, cancelAckTimeoutMs: 200 })
  const prompt = h.start()
  controller.abort()
  assert.deepEqual(h.link.cancels, ['acp-1'])
  assert.equal(h.link.signal?.aborted, false, 'the SDK request stays open for the peer answer')
  h.link.resolvePrompt?.({ stopReason: 'cancelled' } as PromptResponse)
  const outcome = await prompt
  assert.equal(outcome.outcome, 'settled')
  assert.equal((outcome as { response?: PromptResponse }).response?.stopReason, 'cancelled')
  assert.equal(h.link.signal?.aborted, false)
})

test('an unconfirmed active cancel reports cancel-unconfirmed after the deadline', async () => {
  const controller = new AbortController()
  const h = createHarness({ turnSignal: controller.signal, cancelAckTimeoutMs: 35 })
  const prompt = h.start()
  controller.abort()
  assert.deepEqual(h.link.cancels, ['acp-1'])
  const outcome = await prompt
  assert.equal(outcome.outcome, 'cancel-unconfirmed')
  const error = (outcome as { error: { reason: string; acpSessionId: string } }).error
  assert.equal(error.reason, 'timeout')
  assert.equal(error.acpSessionId, 'acp-1')
  assert.equal(h.link.signal?.aborted, true, 'the local request is released only after voiding')
})

test('the resume notice carries the plugin source, a bounded summary, and the measured wait', async () => {
  const h = createHarness({ quiet: { withText: 20, withoutText: 40 } })
  h.recorder.facts.settledInvokeSubagent = true
  h.recorder.facts.subagentRole = 'R'.repeat(100)
  h.recorder.facts.visibleText = true
  const prompt = h.start()
  h.emit(textChunk('waiting'))
  await prompt
  h.emit(textChunk('resumed'))
  await tick(10)

  const message = h.resumed[0]!.started[0]!
  const source = message.source as {
    kind: string
    form: string
    summary: string
    role?: string
    waitDurationMs?: number
  }
  assert.equal(source.kind, AGY_NOTICE_SOURCE)
  assert.equal(source.form, 'notice')
  assert.ok(Array.from(source.summary).length <= 120)
  assert.match(source.summary, /AGY 已恢复响应/)
  assert.doesNotMatch(source.summary, /完成/)
  assert.ok((source.role ?? '').length <= 40)
  assert.equal(typeof source.waitDurationMs, 'number')
  assert.equal(message.content[0]?.type === 'text' ? message.content[0].text : '', source.summary)

  h.link.resolvePrompt?.({ stopReason: 'end_turn' } as PromptResponse)
  await tick(10)
})

test('onReleased fires once after a drained entry is dropped', async () => {
  const h = createHarness({ cancelAckTimeoutMs: 200 })
  h.recorder.facts.settledInvokeSubagent = true
  h.recorder.facts.visibleText = true
  let released = 0
  const prompt = h.start({ onReleased: () => { released += 1 } })
  h.emit(textChunk('waiting'))
  await prompt
  h.link.resolvePrompt?.({ stopReason: 'cancelled' } as PromptResponse)
  const outcome = await h.manager.cancelAndDrain('sess-1')
  assert.equal(outcome.outcome, 'drained')
  await tick(5)
  assert.equal(released, 1)
})

test('admission waits for the durable watermark before releasing a naturally settled entry', async () => {
  let finalStarted = false
  let finalDone = false
  const h = createHarness({ cancelAckTimeoutMs: 200 })
  h.recorder.facts.settledInvokeSubagent = true
  h.recorder.facts.visibleText = true
  const prompt = h.start({
    onFinalSettlement: async () => {
      finalStarted = true
      await tick(25)
      finalDone = true
    },
  })
  h.emit(textChunk('waiting'))
  await prompt
  h.link.resolvePrompt?.({ stopReason: 'end_turn' } as PromptResponse)
  await tick(5)
  assert.equal(finalStarted, true)
  assert.equal(h.manager.has('sess-1'), true, 'the entry is held while the watermark persists')
  const drain = await h.manager.cancelAndDrain('sess-1')
  assert.equal(drain.outcome, 'drained')
  assert.equal(finalDone, true)
  assert.equal(h.manager.has('sess-1'), false)
})


test('a dropped connection is not treated as a confirmed parked stop', async () => {
  const h = createHarness({ cancelAckTimeoutMs: 200 })
  h.recorder.facts.settledInvokeSubagent = true
  h.recorder.facts.visibleText = true
  const prompt = h.start()
  h.emit(textChunk('waiting'))
  await prompt
  h.link.closed = true
  const drain = h.manager.cancelAndDrain('sess-1')
  h.link.rejectPrompt?.(new Error('socket closed'))
  const outcome = await drain
  assert.equal(outcome.outcome, 'invalidated')
  assert.equal((outcome as { reason?: string }).reason, 'link-closed')
  assert.equal(h.manager.has('sess-1'), false)
  assert.deepEqual(h.link.cancels, [], 'a closed link is not notified')
})

test('an active cancel whose connection drops is unconfirmed, not settled', async () => {
  const controller = new AbortController()
  const h = createHarness({ turnSignal: controller.signal, cancelAckTimeoutMs: 200 })
  const prompt = h.start()
  controller.abort()
  h.link.closed = true
  h.link.rejectPrompt?.(new Error('socket closed'))
  const outcome = await prompt
  assert.equal(outcome.outcome, 'cancel-unconfirmed')
  assert.equal((outcome as { error: { reason: string } }).error.reason, 'link-closed')
  assert.equal(h.link.signal?.aborted, true)
})
