import test from 'node:test'
import assert from 'node:assert/strict'
import type { PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { normalizeTodoList } from '../../lib/host/adapter/acp-updates.js'
import { createAcpTurnRecorder } from '../../lib/host/journal/journal.js'

test('normalizeTodoList deduplicates and maps cancelled to completed', () => {
  const res = normalizeTodoList([
    { content: '  Task 1 ', status: 'running' },
    { content: 'Task 1', status: 'pending' },
    { content: 'Task 2', status: 'canceled' },
  ])
  assert.deepEqual(res, [
    { content: 'Task 1', status: 'in_progress' },
    { content: 'Task 2', status: 'completed' },
  ])
  assert.deepEqual(normalizeTodoList(undefined), [])
})

test('recorder projects ACP plan updates, and a running measured command under its native name', async () => {
  const events: Array<{ type: string; data: unknown }> = []
  let seq = 0
  let rev = 0
  const startedJobs: Array<{ label: string; chunks: string[]; settled?: string }> = []
  const jobsSvc = {
    attachController() {},
    start(spec: {
      label: string
      run: (job: { append(chunk: string): void }) => { done: Promise<{ status: string }> }
    }) {
      const rec = { label: spec.label, chunks: [] as string[], settled: undefined as string | undefined }
      startedJobs.push(rec)
      const { done } = spec.run({ append: (c) => rec.chunks.push(c) })
      void done.then((r) => { rec.settled = r.status })
    },
  }
  const ctx = {
    emit() {},
    get(name: string) { return name === 'jobs' ? jobsSvc : undefined },
  } as unknown as Context
  const agent = { id: 'sess-ext-1' } as unknown as Agent
  const recorder = createAcpTurnRecorder({
    ctx,
    agent,
    session: {
      append(type: string, data: unknown) {
        events.push({ type, data })
        return { seq: ++seq }
      },
    },
    dshSessionId: 'sess-ext-1',
    turn: 1,
    nextRevision: () => ++rev,
    toolCallFlushMs: 0,
  })

  recorder.startTurn(createUserMessage([{ type: 'text', text: 'do work' }], { kind: 'human' }))

  // ACP plan update -> todo/write
  recorder.handleUpdate({
    sessionUpdate: 'plan',
    entries: [
      { content: 'Step A', priority: 'high', status: 'in_progress' },
      { content: 'Step B', priority: 'medium', status: 'cancelled' },
      { content: 'Step A', priority: 'low', status: 'pending' }, // duplicate deduped
    ],
  } as unknown as SessionUpdate)

  // Measured run_command shape -> native bash call (CommandLine, not `command`)
  recorder.handleUpdate({
    sessionUpdate: 'tool_call',
    toolCallId: 'bash-1',
    name: 'run_command',
    title: 'Run tests',
    kind: 'execute',
    status: 'in_progress',
    rawInput: { CommandLine: 'pnpm test', WaitMsBeforeAsync: 0 },
  } as SessionUpdate)
  recorder.handleUpdate({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'bash-1',
    status: 'in_progress',
  } as SessionUpdate)
  recorder.handleUpdate({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'bash-1',
    status: 'completed',
    rawOutput: { output: 'all 497 green', exit_code: 0 },
  } as SessionUpdate)

  recorder.completeTurn({ stopReason: 'end_turn' } as PromptResponse)
  await new Promise((r) => setTimeout(r, 10))

  const todoEvents = events.filter((e) => e.type === 'todo/write')
  assert.equal(todoEvents.length, 1)
  assert.deepEqual(todoEvents[0].data, {
    todos: [
      { content: 'Step A', status: 'in_progress' },
      { content: 'Step B', status: 'completed' },
    ],
  })

  const calls = events.filter((e) => e.type === 'tool/call') as Array<{ type: string; data: { name: string; arguments: string } }>
  assert.equal(calls.length, 1)
  assert.equal(calls[0].data.name, 'bash')
  assert.deepEqual(JSON.parse(calls[0].data.arguments), { command: 'pnpm test', description: 'pnpm test' })

  assert.equal(startedJobs.length, 0, 'ordinary ACP commands do not manufacture native background jobs')
})
