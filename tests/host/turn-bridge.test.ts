import assert from 'node:assert/strict'
import test from 'node:test'
import { InFlightAcpTurn } from '../../lib/host/acp/turn-bridge.js'

type Chunk = Record<string, any>

async function collect(iterable: AsyncIterable<Chunk>): Promise<Chunk[]> {
  const chunks: Chunk[] = []
  for await (const chunk of iterable) chunks.push(chunk)
  return chunks
}

function messageChunk(text: string): Chunk {
  return { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
}

function thoughtChunk(text: string): Chunk {
  return { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } }
}

test('streams thinking then text as closed blocks and finishes with stop', async () => {
  const turn = new InFlightAcpTurn('sess-1', 1, 'acp-1', async () => {})
  turn.onUpdate(thoughtChunk('Plan'))
  turn.onUpdate(thoughtChunk(' twice'))
  turn.onUpdate(messageChunk('Hello'))
  turn.onUpdate(messageChunk(' world'))

  const pending = collect(turn.pumpStep())
  turn.onPromptComplete({ stopReason: 'end_turn' })
  const chunks = await pending

  assert.deepEqual(chunks, [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: 'Plan' },
    { type: 'reasoning-delta', index: 0, text: ' twice' },
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'Plan twice' } },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text: 'Hello' },
    { type: 'text-delta', index: 1, text: ' world' },
    { type: 'block-end', index: 1, block: { type: 'text', text: 'Hello world' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  assert.equal(turn.isDone, true)
})

test('emits each tool batch as its own tool-calls step and settles tools across steps', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const turn = new InFlightAcpTurn('sess-2', 1, 'acp-2', async () => {})

  turn.onUpdate({
    sessionUpdate: 'tool_call',
    toolCallId: 'call-A',
    title: 'Run tests',
    kind: 'execute',
    status: 'pending',
    rawInput: { command: 'npm test', cwd: '/repo' },
  })
  turn.onUpdate({
    sessionUpdate: 'tool_call',
    toolCallId: 'call-B',
    title: 'Read config',
    kind: 'read',
    status: 'pending',
    rawInput: { path: 'a.ts' },
    nativeToolName: 'read',
    path: 'a.ts',
  })

  const step1 = collect(turn.pumpStep())
  t.mock.timers.tick(40)
  const chunks1 = await step1
  const calls1 = chunks1
    .filter((c) => c.type === 'block-end')
    .map((c) => ({ name: c.block.name, args: JSON.parse(c.block.arguments) }))
  assert.deepEqual(calls1, [
    {
      name: 'bash',
      args: {
        command: 'npm test',
        workdir: '/repo',
      },
    },
    {
      name: 'read',
      args: { file_path: 'a.ts' },
    },
  ])
  assert.deepEqual(chunks1.at(-1), { type: 'finish', reason: { kind: 'tool-calls' } })

  const metaA = turn.awaitToolSettlement('call-A')
  const metaB = turn.awaitToolSettlement('call-B')
  turn.onUpdate({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-A',
    status: 'completed',
    rawOutput: 'all green',
    nativeToolName: 'bash',
  })
  turn.onUpdate({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-B',
    status: 'failed',
    content: [{ type: 'content', content: { type: 'text', text: 'missing file' } }],
  })
  assert.deepEqual(await metaA, {
    proxyTool: 'acp_execute',
    acpToolCallId: 'call-A',
    kind: 'execute',
    title: 'Run tests',
    status: 'completed',
    command: 'npm test',
    cwd: '/repo',
    outputText: 'all green',
    rawInput: { command: 'npm test', cwd: '/repo' },
    rawOutput: 'all green',
    nativeToolName: 'bash',
  })
  assert.deepEqual(await metaB, {
    proxyTool: 'acp_read',
    acpToolCallId: 'call-B',
    kind: 'read',
    title: 'Read config',
    status: 'failed',
    outputText: 'missing file',
    rawInput: { path: 'a.ts' },
    nativeToolName: 'read',
    path: 'a.ts',
  })

  // A tool first seen through tool_call_update is emitted as a fresh tool call.
  turn.onUpdate({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-C',
    title: 'Find symbol',
    kind: 'search',
    status: 'in_progress',
  })
  const step2 = collect(turn.pumpStep())
  t.mock.timers.tick(40)
  const chunks2 = await step2
  const calls2 = chunks2
    .filter((c) => c.type === 'block-end')
    .map((c) => ({ name: c.block.name, args: JSON.parse(c.block.arguments) }))
  assert.deepEqual(calls2, [
    { name: 'grep', args: { pattern: 'Find symbol' } },
  ])
  assert.deepEqual(chunks2.at(-1), { type: 'finish', reason: { kind: 'tool-calls' } })

  const metaC = turn.awaitToolSettlement('call-C')
  turn.onUpdate({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-C',
    status: 'completed',
    rawOutput: { hits: 2 },
    nativeToolName: 'grep',
  })
  assert.deepEqual(await metaC, {
    proxyTool: 'acp_search',
    acpToolCallId: 'call-C',
    kind: 'search',
    title: 'Find symbol',
    status: 'completed',
    outputText: '{\n  "hits": 2\n}',
    rawOutput: { hits: 2 },
    nativeToolName: 'grep',
  })

  await assert.rejects(
    turn.awaitToolSettlement('call-Q', AbortSignal.abort()),
    /ACP tool call aborted/,
  )

  turn.onUpdate(messageChunk('Done'))
  const step3 = collect(turn.pumpStep())
  turn.onPromptComplete({ stopReason: 'end_turn' })
  assert.deepEqual(await step3, [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'Done' },
    { type: 'block-end', index: 0, block: { type: 'text', text: 'Done' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  assert.equal(turn.isDone, true)
  await assert.rejects(
    turn.awaitToolSettlement('call-Z'),
    /ACP turn finished before tool "call-Z" settled/,
  )
})

test('prompt completion settles unfinished tools and maps a cancelled stop to failed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const turn = new InFlightAcpTurn('sess-3', 3, 'acp-3', async () => {})
  turn.onUpdate({
    sessionUpdate: 'tool_call',
    toolCallId: 'call-D',
    title: 'Long task',
    kind: 'other',
    status: 'in_progress',
  })
  const step1 = collect(turn.pumpStep())
  t.mock.timers.tick(40)
  await step1

  const waiter = turn.awaitToolSettlement('call-D')
  turn.onPromptComplete({ stopReason: 'cancelled' })
  assert.equal((await waiter).status, 'failed')
  assert.deepEqual(await collect(turn.pumpStep()), [
    {
      type: 'finish',
      reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'AGY ACP turn cancelled' } },
    },
  ])
})

test('prompt error rejects pending tool waiters and finishes with ACP_PROMPT_ERROR', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const turn = new InFlightAcpTurn('sess-4', 1, 'acp-4', async () => {})
  turn.onUpdate({
    sessionUpdate: 'tool_call',
    toolCallId: 'call-E',
    title: 'Pending',
    kind: 'execute',
    status: 'pending',
  })
  const step1 = collect(turn.pumpStep())
  t.mock.timers.tick(40)
  await step1

  const rejected = assert.rejects(turn.awaitToolSettlement('call-E'), /agy crashed/)
  turn.onPromptError(new Error('agy crashed'))
  await rejected
  assert.deepEqual(await collect(turn.pumpStep()), [
    {
      type: 'finish',
      reason: {
        kind: 'error',
        failure: { code: 'ACP_PROMPT_ERROR', message: 'agy crashed' },
      },
    },
  ])
})

test('cancel rejects waiters, cancels the remote once and aborts the next pump', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let remoteCancels = 0
  const turn = new InFlightAcpTurn('sess-5', 1, 'acp-5', async () => {
    remoteCancels += 1
  })
  turn.onUpdate({
    sessionUpdate: 'tool_call',
    toolCallId: 'call-G',
    title: 'Hang',
    kind: 'execute',
    status: 'pending',
  })
  const step1 = collect(turn.pumpStep())
  t.mock.timers.tick(40)
  await step1

  const rejected = assert.rejects(turn.awaitToolSettlement('call-G'), /ACP tool call cancelled/)
  await turn.cancel()
  await turn.cancel()
  await rejected
  assert.equal(remoteCancels, 1)
  assert.deepEqual(await collect(turn.pumpStep()), [
    {
      type: 'finish',
      reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'AGY ACP turn cancelled' } },
    },
  ])
  await assert.rejects(turn.awaitToolSettlement('call-G'), /ACP tool call aborted/)
})
