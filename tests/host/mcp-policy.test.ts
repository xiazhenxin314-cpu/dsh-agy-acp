/**
 * Policy-ownership tests for the AGY ACP MCP bridge catalog.
 *
 * The bridge may only offer and run what the calling Agent's own DSH scope
 * offers: discovery and execution both go through the live `ctx.tools` service
 * (no captured snapshot, no unscoped fallback), execution goes through
 * `ctx.tools.execute()`, and the bridge adds no durable trajectory record of
 * its own. Fixtures are synthetic tools; no live host, credentials or ACP
 * process is involved.
 */
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { apply as applyMemory } from '../../lib/host/memory.js'
import { apply as applyPresent } from '../../lib/host/present.js'
import { clearSubmoduleSessionState } from '../../lib/host/submodules/registry.js'
import { McpToolCatalog, toolGroupOf } from '../../lib/host/tools/mcp-catalog.js'

function createVolatile<T>(initial: T) {
  let value = initial
  return { get: () => value, set: (next: T) => { value = next } }
}

function createFakeConfig(overrides: Record<string, unknown> = {}) {
  return {
    soulMemoryEnabled: createVolatile(true),
    cordisDefaultEnabled: createVolatile(false),
    presentEnabled: createVolatile(true),
    ...overrides,
  }
}

/** Minimal host surface the subpath plugins touch: `ctx.effect` and `ctx.on`. */
function createFakeSubmoduleCtx() {
  const effects: Array<() => void> = []
  return {
    ctx: {
      effect(fn: () => (() => void) | void) {
        const dispose = fn()
        if (typeof dispose === 'function') effects.push(dispose)
        return () => dispose?.()
      },
      on() {
        return () => {}
      },
    },
    disposeAll() {
      for (const dispose of effects.splice(0).reverse()) dispose()
    },
  }
}

const cleanups: Array<() => void | Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  clearSubmoduleSessionState('sess-live')
})

/** Mount the real DSH tool runtime with a native root, as production composes it. */
async function mountHarness() {
  const ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  ctx.tools.setRoot(new NativeToolRegistry('mcp-policy-test'))
  cleanups.push(() => ctx.fiber.dispose())
  return ctx
}

/** Enable one subpath plugin group, exactly as its mount would. */
function enableSubpath(apply: (ctx: unknown) => void) {
  const host = createFakeSubmoduleCtx()
  apply(host.ctx)
  cleanups.push(() => host.disposeAll())
}
/** Synthetic tool body that records how the pipeline invoked it. */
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

/** Agent double: identity plus a Session double that records durable appends. */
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

describe('MCP catalog policy ownership', () => {
  it('executes through ctx.tools.execute in the agent scope without duplicating trajectory records', async () => {
    const ctx = await mountHarness()
    enableSubpath(applyMemory)
    const calls: Array<{ args: any; exec: any }> = []
    const tool = createSyntheticTool('memory_recall', calls, 'stored-note')
    ctx.tools.register(tool)

    const results: string[] = []
    cleanups.push(ctx.on('tools/result', (exec) => { results.push(exec.name) }))

    const appends: string[] = []
    const agent = createAgentDouble('sess-live', appends)
    const catalog = new McpToolCatalog(ctx as any, createFakeConfig() as any)
    const signal = new AbortController().signal

    const result = await catalog.callTool('sess-live', agent as any, 'memory_recall', { scope: 'root' }, signal)

    // The pipeline's own renderer produced the content: no ad-hoc JSON projection.
    assert.equal(result.isError, undefined)
    assert.deepEqual(result.content, [{ type: 'text', text: 'rendered:stored-note' }])
    // The registry dispatched exactly once, in the caller's scope, with the caller's signal.
    assert.equal(calls.length, 1)
    assert.equal(calls[0]!.exec.agent, agent)
    assert.equal(calls[0]!.exec.signal, signal)
    assert.deepEqual(calls[0]!.args, { scope: 'root' })
    // One tools/result for observers (the sole trajectory owner), zero durable
    // tool/call or tool/result appends from the bridge.
    assert.deepEqual(results, ['memory_recall'])
    assert.deepEqual(appends, [])
  })

  it('refuses a guard denial without running the body and reports the policy reason', async () => {
    const ctx = await mountHarness()
    enableSubpath(applyMemory)
    const calls: Array<{ args: any; exec: any }> = []
    ctx.tools.register(createSyntheticTool('memory_recall', calls, 'stored-note'))
    const results: string[] = []
    cleanups.push(ctx.on('tools/result', (exec) => { results.push(exec.name) }))
    const disposeGuard = ctx.tools.guard(() => 'blocked by policy: memory writes disabled')
    cleanups.push(disposeGuard)

    const catalog = new McpToolCatalog(ctx as any, createFakeConfig() as any)
    const result = await catalog.callTool(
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
    enableSubpath(applyMemory)
    const unscopedTool = createSyntheticTool('memory_recall', [], 'stored-note')
    const appends: string[] = []
    const agent = {
      id: 'sess-live',
      session: { id: 'sess-live', append: (type: string) => appends.push(type) },
      // The Agent's own scope resolves nothing: an explicit policy hid the tool.
      ctx: { tools: { getAll: () => [], get: () => undefined } },
    }
    const catalogCtx = {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      // An unscoped fallback would find this definition and resurrect the call.
      tools: {
        getAll: () => [unscopedTool],
        get: () => unscopedTool,
        execute: () => Promise.reject(new Error('unscoped execution must not happen')),
      },
    }
    const catalog = new McpToolCatalog(catalogCtx as any, createFakeConfig() as any)

    assert.deepEqual(catalog.describeForAgent(agent as any), [])
    const result = await catalog.callTool('sess-live', agent as any, 'memory_recall', {}, new AbortController().signal)

    assert.equal(result.isError, true)
    assert.match((result.content[0] as any).text, /unavailable/)
    assert.deepEqual(appends, [])
  })

  it('fails closed on excluded names, names in no known group, and unattached calls', async () => {
    const catalog = new McpToolCatalog({} as any, createFakeConfig() as any)

    for (const name of ['run_code', 'bash', 'read', 'edit', 'write', 'apply_patch', 'web_fetch']) {
      assert.equal(catalog.isToolAllowedForSession(name, 'sess-live'), false, name)
    }
    assert.equal(catalog.isToolAllowedForSession('github_search_issues', 'sess-live'), false)
    assert.equal(toolGroupOf('memory_recall'), 'memory')
    assert.equal(toolGroupOf('plugin_manager'), 'cordis')
    assert.equal(toolGroupOf('present'), 'present')
    assert.equal(toolGroupOf('generate_image'), 'image-gen')
    assert.equal(toolGroupOf('run_code'), null)
    assert.equal(toolGroupOf('github_search_issues'), null)

    enableSubpath(applyMemory)
    const unattached = await catalog.callTool('sess-live', undefined, 'memory_recall', {}, new AbortController().signal)
    assert.equal(unattached.isError, true)
    assert.match((unattached.content[0] as any).text, /requires a harness Agent scope/)
  })

  it('records no deliverables/presented of its own for a successful present', async () => {
    const ctx = await mountHarness()
    enableSubpath(applyPresent)
    const calls: Array<{ args: any; exec: any }> = []
    ctx.tools.register(createSyntheticTool('present', calls, 'presented'))
    const results: string[] = []
    cleanups.push(ctx.on('tools/result', (exec) => { results.push(exec.name) }))

    const appends: string[] = []
    const catalog = new McpToolCatalog(ctx as any, createFakeConfig() as any)
    const result = await catalog.callTool(
      'sess-live',
      createAgentDouble('sess-live', appends) as any,
      'present',
      { files: [{ path: '/tmp/report.pdf', description: 'Report' }] },
      new AbortController().signal,
    )

    assert.equal(result.isError, undefined)
    assert.deepEqual(result.content, [{ type: 'text', text: 'rendered:presented' }])
    assert.equal(calls.length, 1)
    // DSH's own present observer owns the durable event; duplicating it here
    // would record the same delivery twice.
    assert.deepEqual(appends, [])
    assert.deepEqual(results, ['present'])
  })
})
