/** Truthfulness of DSH-on-AGY compaction: the checkpoint must be AGY's own summary. */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { ContentBlock as AcpContentBlock, PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import {
  AGY_COMPACT_PROMPT,
  installAcpCompactionInterceptor,
  type AcpCompactionConversation,
} from '../../lib/host/adapter/acp-compaction.js'
import type { AgyCompactionBaseline } from '../../lib/host/acp/conversation-db.js'

const known = (index: number, summary?: string): AgyCompactionBaseline => ({ kind: 'known', index, ...(summary === undefined ? {} : { summary }) })

interface FakeState {
  readonly prompts: AcpContentBlock[][]
  cancelCalls: number
  retireCalls: number
  releaseCalls: number
  registerCalls: number
  unregisterCalls: number
  permission: ((request: { options: Array<{ kind: string; optionId: string }> }) => Promise<unknown>) | undefined
  onUpdate: ((update: SessionUpdate) => void) | undefined
}

function createConversation(control: {
  readonly baselines: AgyCompactionBaseline[]
  readonly response?: PromptResponse
  readonly prompt?: (emit: (update: SessionUpdate) => void) => Promise<PromptResponse>
}): { conversation: AcpCompactionConversation; state: FakeState } {
  const state: FakeState = {
    prompts: [], cancelCalls: 0, retireCalls: 0, releaseCalls: 0, registerCalls: 0, unregisterCalls: 0,
    permission: undefined, onUpdate: undefined,
  }
  let readIndex = 0
  const conversation: AcpCompactionConversation = {
    acpSessionId: 'acp-live-1',
    async prompt(prompt) {
      state.prompts.push([...prompt])
      const emit = (update: SessionUpdate): void => state.onUpdate?.(update)
      return control.prompt !== undefined ? control.prompt(emit) : control.response ?? { stopReason: 'end_turn' }
    },
    async cancel() { state.cancelCalls += 1 },
    registerSession(callbacks) {
      state.registerCalls += 1
      state.onUpdate = callbacks.onUpdate
      state.permission = callbacks.onPermission as FakeState['permission']
      return () => {
        state.unregisterCalls += 1
        state.onUpdate = undefined
      }
    },
    readCompactionBaseline() {
      const step = control.baselines[Math.min(readIndex, control.baselines.length - 1)]
      readIndex += 1
      return step ?? { kind: 'unknown' }
    },
    async retire() { state.retireCalls += 1 },
    release() { state.releaseCalls += 1 },
  }
  return { conversation, state }
}

function createAgent(status: 'idle' | 'running' = 'idle'): Agent {
  return {
    id: 's-agy',
    status,
    session: { id: 's-agy', surface: { replaceGeneration: 1 }, header: { cwd: '/w' } },
  } as unknown as Agent
}

function options(overrides: Partial<GenerateOptions> = {}): GenerateOptions {
  return {
    provider: 'agy-acp',
    model: 'gemini-3-pro',
    purpose: 'compaction',
    sessionId: 's-agy',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'the whole conversation' }] }],
    ...overrides,
  } as unknown as GenerateOptions
}

function harness(input: {
  readonly conversation?: AcpCompactionConversation
  readonly resolveError?: Error
  readonly status?: 'idle' | 'running'
  readonly promptTimeoutMs?: number
  readonly cancelAckTimeoutMs?: number
}) {
  let listener: ((opts: GenerateOptions, next: () => AsyncIterable<StreamChunk>) => AsyncIterable<StreamChunk>) | undefined
  let nextCalls = 0
  const ctx = {
    on(event: string, fn: typeof listener) {
      assert.equal(event, 'llm/stream')
      listener = fn
      return () => { listener = undefined }
    },
  } as unknown as Context
  installAcpCompactionInterceptor({
    ctx,
    isAgySession: (id) => id === 's-agy',
    getAgent: (id) => (id === 's-agy' ? createAgent(input.status) : undefined),
    resolveConversation: async () => {
      if (input.resolveError !== undefined) throw input.resolveError
      assert.ok(input.conversation)
      return input.conversation
    },
    ...(input.promptTimeoutMs === undefined ? {} : { promptTimeoutMs: input.promptTimeoutMs }),
    ...(input.cancelAckTimeoutMs === undefined ? {} : { cancelAckTimeoutMs: input.cancelAckTimeoutMs }),
  })
  return {
    async run(opts: GenerateOptions): Promise<{ chunks: StreamChunk[]; nextCalls: number }> {
      assert.ok(listener)
      const next = (): AsyncIterable<StreamChunk> => {
        nextCalls += 1
        return (async function* (): AsyncGenerator<StreamChunk> {
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      }
      const chunks: StreamChunk[] = []
      for await (const chunk of listener(opts, next)) chunks.push(chunk)
      return { chunks, nextCalls }
    },
    get nextCalls(): number { return nextCalls },
  }
}

const tick = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })
describe('installAcpCompactionInterceptor', () => {
  it('gates on the compaction purpose and on the AGY engine, not on the model id', async () => {
    const conversation = createConversation({ baselines: [] }).conversation
    const otherPurpose = harness({ conversation })
    assert.equal((await otherPurpose.run(options({ purpose: 'title' }))).nextCalls, 1)
    const dshSession = harness({ conversation })
    assert.equal((await dshSession.run(options({ sessionId: 's-dsh' }))).nextCalls, 1)
    const foreignSession = harness({ conversation })
    assert.equal((await foreignSession.run(options({ provider: 'deepseek', sessionId: 's-other' }))).nextCalls, 1)
  })

  it("sends exactly /compact to the live conversation and streams AGY's stored summary", async () => {
    const { conversation, state } = createConversation({
      baselines: [known(41, 'an older, already superseded summary'), known(58, '## Task overview\nShip the ACP parity work.')],
      // AGY is silent during /compact (W-18); wire text must never become the summary.
      prompt: async (emit) => {
        emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'wire text' } } as SessionUpdate)
        return { stopReason: 'end_turn' }
      },
    })
    const { chunks } = await harness({ conversation }).run(options())

    assert.deepEqual(state.prompts, [[{ type: 'text', text: AGY_COMPACT_PROMPT }]])
    assert.equal(state.registerCalls, 1)
    assert.equal(state.unregisterCalls, 1)
    assert.equal(state.releaseCalls, 1)
    assert.equal(state.retireCalls, 0)
    assert.deepEqual(
      chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => (chunk as { text: string }).text),
      ['## Task overview\nShip the ACP parity work.'],
    )
    assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'stop' } })
  })

  it('refuses a foreign summarization route instead of letting another model summarize', async () => {
    const { conversation, state } = createConversation({ baselines: [] })
    const h = harness({ conversation })
    await assert.rejects(
      h.run(options({ provider: 'deepseek', model: 'deepseek-chat' })),
      /must be compacted by Antigravity's own \/compact/u,
    )
    assert.equal(state.prompts.length, 0)
    assert.equal(h.nextCalls, 0)
  })

  it('fails closed when AGY produced no new compaction step', async () => {
    const { conversation } = createConversation({ baselines: [known(7, 'old'), known(7, 'old')] })
    await assert.rejects(harness({ conversation }).run(options()), /no NEW compaction step/u)
  })

  it('fails closed when the newest step carries no summary text', async () => {
    const { conversation } = createConversation({ baselines: [known(1), known(2)] })
    await assert.rejects(harness({ conversation }).run(options()), /carries no <summary> text/u)
  })

  it('refuses to send /compact without a readable baseline', async () => {
    const unreadable = createConversation({ baselines: [{ kind: 'unknown' }, { kind: 'unknown' }] })
    await assert.rejects(harness({ conversation: unreadable.conversation }).run(options()), /no readable compaction baseline/u)
    assert.equal(unreadable.state.prompts.length, 0)

    const absent = createConversation({ baselines: [{ kind: 'absent' }, { kind: 'absent' }] })
    await assert.rejects(harness({ conversation: absent.conversation }).run(options()), /no conversation database/u)
    assert.equal(absent.state.prompts.length, 0)
  })

  it('rejects every permission request so a compaction turn executes no tool', async () => {
    const { conversation, state } = createConversation({ baselines: [known(1), known(2, 's')] })
    await harness({ conversation }).run(options())
    assert.ok(state.permission)
    assert.deepEqual(
      await state.permission({ options: [{ kind: 'allow_once', optionId: 'a' }, { kind: 'reject_once', optionId: 'r' }] }),
      { outcome: { outcome: 'selected', optionId: 'r' } },
    )
    assert.deepEqual(
      await state.permission({ options: [{ kind: 'allow_once', optionId: 'a' }] }),
      { outcome: { outcome: 'cancelled' } },
    )
  })

  it('requires an idle agent', async () => {
    const { conversation, state } = createConversation({ baselines: [] })
    await assert.rejects(harness({ conversation, status: 'running' }).run(options()), /needs an idle agent/u)
    assert.equal(state.prompts.length, 0)
  })

  it('yields the aborted finish without prompting when the request is already cancelled', async () => {
    const { conversation, state } = createConversation({ baselines: [] })
    const controller = new AbortController()
    controller.abort()
    const { chunks } = await harness({ conversation }).run(options({ signal: controller.signal }))
    assert.deepEqual(chunks, [{ type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'Compaction aborted.' } } }])
    assert.equal(state.prompts.length, 0)
  })

  it('surfaces a missing AGY conversation as a failed summary', async () => {
    await assert.rejects(
      harness({ resolveError: new Error('no AGY conversation yet') }).run(options()),
      /no AGY conversation yet/u,
    )
  })
})

describe('cancellation fencing', () => {
  it('confirms a cancel through the peer response and keeps the binding', async () => {
    let resolvePrompt: ((response: PromptResponse) => void) | undefined
    const { conversation, state } = createConversation({
      baselines: [known(3, 'before')],
      prompt: () => new Promise<PromptResponse>((resolve) => { resolvePrompt = resolve }),
    })
    const controller = new AbortController()
    const run = harness({ conversation }).run(options({ signal: controller.signal }))
    await tick()
    assert.equal(state.prompts.length, 1)
    controller.abort()
    await tick()
    assert.equal(state.cancelCalls, 1, 'a cancel must go out before the local failure')
    resolvePrompt?.({ stopReason: 'cancelled' })
    const { chunks } = await run
    assert.deepEqual(chunks, [{ type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'Compaction aborted.' } } }])
    assert.equal(state.retireCalls, 0, 'a confirmed cancel must not void the conversation')
  })

  it('retires the binding before failing when the peer never confirms the cancel', async () => {
    const { conversation, state } = createConversation({
      baselines: [known(3, 'before')],
      prompt: () => new Promise<PromptResponse>(() => {}),
    })
    const controller = new AbortController()
    const run = harness({ conversation, cancelAckTimeoutMs: 5 }).run(options({ signal: controller.signal }))
    await tick()
    controller.abort()
    await assert.rejects(run, /not confirmed settled/u)
    assert.equal(state.cancelCalls, 1)
    assert.equal(state.retireCalls, 1)
  })

  it('fences an unconfirmed timeout and reports that no checkpoint was written', async () => {
    const { conversation, state } = createConversation({
      baselines: [known(3, 'before')],
      prompt: () => new Promise<PromptResponse>(() => {}),
    })
    await assert.rejects(
      harness({ conversation, promptTimeoutMs: 5, cancelAckTimeoutMs: 5 }).run(options()),
      /did not confirm cancellation; the AGY conversation was fenced/u,
    )
    assert.equal(state.cancelCalls, 1)
    assert.equal(state.retireCalls, 1)
  })
})
