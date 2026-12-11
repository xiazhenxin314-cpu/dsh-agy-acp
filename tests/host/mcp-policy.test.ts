/**
 * Policy-ownership tests for the `@xiaoxia/dsh-agy-acp/bridge` execution pipeline.
 *
 * The bridge may only offer and run what the calling Agent's own DSH scope
 * offers: discovery and execution both go through the live `ctx.tools` service
 * (no captured snapshot, no unscoped fallback), execution goes through
 * `ctx.tools.execute()` without `log`, and the bridge adds no durable trajectory
 * record of its own.
 */
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { apply as applyBridge } from '../../lib/host/bridge.js'
import { getActiveBridgeRuntime } from '../../lib/host/bridge-host.js'
import { isBridgeableToolName } from '../../lib/host/bridge/tool-discovery.js'

const cleanups: Array<() => void | Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function mountHarness() {
  const ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  ctx.tools.setRoot(new NativeToolRegistry('mcp-policy-test'))
  await ctx.plugin({ name: 'test-bridge', apply: applyBridge })
  cleanups.push(() => ctx.fiber.dispose())
  return ctx
}

function createSyntheticTool(name: string, calls: Array<{ args: any; exec: any }>, value: unknown) {
  return defineTool({
    name,
    description: `Synthetic ${name} fixture`,
    parameters: { scope: { type: 'string' } },
    output: {
      schema: { type: 'string' },
      render: (_args: unknown, returned: string) => [{ type: 'text', text: `rendered:${returned}` }],
    },
    async execute(args: any, exec: any) {
      calls.push({ args, exec })
      return value as string
    },
  })
}

function createAgentDouble(id: string, appends: string[]) {
  return {
    id,
    session: {
      id,
      append(type: string) {
        appends.push(type)
      },
    },
  }
}

describe('Bridge execution policy ownership', () => {
  it('executes through ctx.tools.execute in the agent scope without duplicating trajectory records', async () => {
    const ctx = await mountHarness()
    const calls: Array<{ args: any; exec: any }> = []
    ctx.tools.register(createSyntheticTool('memory_recall', calls, 'stored-note'))

    const results: string[] = []
    cleanups.push(ctx.on('tools/result', (exec) => { results.push(exec.name) }))

    const appends: string[] = []
    const agent = createAgentDouble('sess-live', appends)
    const bridge = getActiveBridgeRuntime()!
    const signal = new AbortController().signal

    const result = await bridge.callTool('sess-live', agent as any, 'memory_recall', { scope: 'root' }, signal)

    assert.equal(result.isError, false)
    assert.deepEqual(result.content, [{ type: 'text', text: 'rendered:stored-note' }])
    assert.equal(calls.length, 1)
    assert.equal(calls[0]!.exec.agent, agent)
    assert.equal(calls[0]!.exec.signal, signal)
    assert.deepEqual(calls[0]!.args, { scope: 'root' })
    assert.deepEqual(results, ['memory_recall'])
    assert.deepEqual(appends, [])
  })

  it('refuses a guard denial without running the body and reports the policy reason', async () => {
    const ctx = await mountHarness()
    const calls: Array<{ args: any; exec: any }> = []
    ctx.tools.register(createSyntheticTool('memory_recall', calls, 'stored-note'))
    const results: string[] = []
    cleanups.push(ctx.on('tools/result', (exec) => { results.push(exec.name) }))
    cleanups.push(ctx.tools.guard(() => 'blocked by policy: memory writes disabled'))

    const bridge = getActiveBridgeRuntime()!
    const result = await bridge.callTool(
      'sess-live',
      createAgentDouble('sess-live', []) as any,
      'memory_recall',
      { scope: 'root' },
      new AbortController().signal,
    )

    assert.equal(result.isError, true)
    assert.deepEqual(result.content, [{ type: 'text', text: 'Error: blocked by policy: memory writes disabled' }])
    assert.equal(calls.length, 0, 'a guard denial must never reach the tool body')
    assert.deepEqual(results, ['memory_recall'])
  })

  it('never bridges tools the agent scope hides by falling back to the unscoped registry', async () => {
    const unscopedTool = createSyntheticTool('memory_recall', [], 'stored-note')
    const appends: string[] = []
    const agent = {
      id: 'sess-live',
      session: { id: 'sess-live', append: (type: string) => appends.push(type) },
      ctx: { tools: { getAll: () => [], get: () => undefined } },
    }
    const effects: Array<() => void> = []
    const hostCtx: any = {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      effect(fn: () => (() => void) | void) {
        const d = fn()
        if (typeof d === 'function') effects.push(d)
        return () => d?.()
      },
      on: () => () => {},
      tools: {
        getAll: () => [unscopedTool],
        get: () => unscopedTool,
        execute: () => Promise.reject(new Error('unscoped execution must not happen')),
      },
    }
    applyBridge(hostCtx)
    cleanups.push(() => effects.splice(0).reverse().forEach((d) => d()))

    const bridge = getActiveBridgeRuntime()!
    assert.deepEqual(bridge.describeTools(agent as any, 'sess-live'), [])
    const result = await bridge.callTool('sess-live', agent as any, 'memory_recall', {}, new AbortController().signal)

    assert.equal(result.isError, true)
    assert.match((result.content[0] as any).text, /not enabled/)
    assert.deepEqual(appends, [])
  })

  it('hard-excludes run_code from bridgeable tool names and refuses calling it', async () => {
    const ctx = await mountHarness()
    const calls: Array<{ args: any; exec: any }> = []

    assert.equal(isBridgeableToolName('run_code'), false)
    assert.equal(isBridgeableToolName('present'), true)

    const bridge = getActiveBridgeRuntime()!
    const agent = createAgentDouble('sess-live', [])
    assert.equal(bridge.describeTools(agent as any, 'sess-live').some((t) => t.name === 'run_code'), false)
    const result = await bridge.callTool('sess-live', agent as any, 'run_code', {}, new AbortController().signal)
    assert.equal(result.isError, true)
    assert.equal(calls.length, 0)
  })

  it('records no deliverables/presented of its own for a successful present', async () => {
    const ctx = await mountHarness()
    const calls: Array<{ args: any; exec: any }> = []
    ctx.tools.register(createSyntheticTool('present', calls, 'presented'))
    const results: string[] = []
    cleanups.push(ctx.on('tools/result', (exec) => { results.push(exec.name) }))

    const appends: string[] = []
    const bridge = getActiveBridgeRuntime()!
    const result = await bridge.callTool(
      'sess-live',
      createAgentDouble('sess-live', appends) as any,
      'present',
      { files: [{ path: '/tmp/report.pdf', description: 'Report' }] },
      new AbortController().signal,
    )

    assert.equal(result.isError, false)
    assert.deepEqual(result.content, [{ type: 'text', text: 'rendered:presented' }])
    assert.equal(calls.length, 1)
    assert.deepEqual(appends, [])
    assert.deepEqual(results, ['present'])
  })
})
