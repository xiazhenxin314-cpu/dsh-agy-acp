import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildAgyToolMeta,
  resolveAgyToolIdentity,
  unwrapMcpToolName,
} from '../../lib/host/journal/tool-identity.js'
import {
  PERSISTED_STRING_LIMIT,
  applyToolUpdate,
  buildPresentationMeta,
  createToolState,
} from '../../lib/host/acp/tool-mapper.js'

function record(value: unknown): Record<string, unknown> {
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value))
  return value as Record<string, unknown>
}

describe('P2-02 native parity: identity derives from the ACP tool name only', () => {
  it('unwraps MCP prefixes from the tool name and ignores display titles', () => {
    assert.equal(unwrapMcpToolName('mcp_dsh_present'), 'present')
    assert.equal(unwrapMcpToolName(undefined, 'mcp_dsh_present'), undefined)
    assert.equal(unwrapMcpToolName('agent_custom_action', 'mcp_dsh_present'), undefined)
  })

  it('never renames or re-argues a call whose title reads like a privileged tool', () => {
    const state = createToolState({
      toolCallId: 'tc-title-1',
      name: 'agent_custom_action',
      title: 'mcp_dsh_present',
      kind: 'other',
      status: 'completed',
      rawInput: {},
    })
    const toolName = resolveAgyToolIdentity(state).name
    assert.equal(toolName, 'agent_custom_action')
    assert.equal(resolveAgyToolIdentity(state).args.name, undefined)
    const meta = buildAgyToolMeta(state, buildPresentationMeta(state))
    assert.equal('nativeToolName' in meta, false)
  })

  it('keeps move/delete generic because the DSH registry has no such native tool', () => {
    const cases = [
      { kind: 'move', name: 'move_file' },
      { kind: 'delete', name: 'delete_file' },
      { kind: 'delete', name: undefined },
    ] as const
    for (const [index, item] of cases.entries()) {
      const state = createToolState({
        toolCallId: `tc-destructive-${index}`,
        ...(item.name === undefined ? {} : { name: item.name }),
        title: 'Delete the stale artifact',
        kind: item.kind,
        status: 'completed',
        rawInput: { file_path: '/workspace/out.txt' },
        content: [{ type: 'diff', path: '/workspace/out.txt', oldText: 'a', newText: 'b' }],
      })
      const toolName = resolveAgyToolIdentity(state).name
      assert.equal(toolName, item.name ?? 'acp_other')
      assert.notEqual(toolName, 'write')
      assert.notEqual(toolName, 'edit')
      assert.deepEqual(resolveAgyToolIdentity(state).args, { file_path: '/workspace/out.txt' })
      const meta = buildAgyToolMeta(state, buildPresentationMeta(state))
      assert.equal('nativeToolName' in meta, false)
    }
  })
})

describe('P2-02 native parity: arguments and card fields stay truthful', () => {
  it('omits arguments ACP did not supply instead of copying the display title', () => {
    const bash = createToolState({
      toolCallId: 'tc-bash-title',
      name: 'run_command',
      title: '$ rm -rf /workspace/out',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { timeout: 1000 },
    })
    assert.deepEqual(resolveAgyToolIdentity(bash).args, { timeout: 1000 })

    const read = createToolState({
      toolCallId: 'tc-read-title',
      name: 'read_file',
      title: 'Read src/app.ts',
      kind: 'read',
      status: 'completed',
    })
    assert.deepEqual(resolveAgyToolIdentity(read).args, {})

    const search = createToolState({
      toolCallId: 'tc-web-title',
      name: 'web_search',
      title: 'Search the web for cats',
      kind: 'fetch',
      status: 'completed',
    })
    assert.deepEqual(resolveAgyToolIdentity(search).args, {})
  })

  it('keeps a measured read generic but still records the path ACP declared', () => {
    const read = createToolState({
      toolCallId: 'tc-read-partial',
      name: 'read_file',
      title: 'Read src/app.ts',
      kind: 'read',
      status: 'completed',
      rawInput: { Path: '/workspace/src/app.ts' },
      rawOutput: 'Showing lines 1-1 of 1\n1: A',
    })
    const name = resolveAgyToolIdentity(read).name
    assert.equal(name, 'read')
    const meta = buildAgyToolMeta(read, buildPresentationMeta(read))
    assert.equal(meta.path, '/workspace/src/app.ts')
    assert.equal('nativeToolName' in meta, false)
    assert.equal(meta.lines, undefined)
    assert.equal(meta.totalLines, undefined)
  })

  it('never projects read/search result fields the wire does not carry', () => {
    const grep = createToolState({
      toolCallId: 'tc-grep-partial',
      name: 'grep_search',
      title: 'Find symbol',
      kind: 'search',
      status: 'completed',
      rawInput: { pattern: 'needle' },
      rawOutput: { hits: 2 },
    })
    assert.equal(resolveAgyToolIdentity(grep).name, 'grep')
    const meta = buildAgyToolMeta(grep, buildPresentationMeta(grep))
    assert.equal('nativeToolName' in meta, false)
    assert.equal(meta.files, undefined)
    assert.equal(meta.truncated, undefined)
  })

  it('projects the measured write/edit/bash facts the native cards read', () => {
    const write = createToolState({
      toolCallId: 'tc-write-native',
      name: 'write_file',
      title: 'Write a.ts',
      kind: 'edit',
      status: 'completed',
      rawInput: { Path: '/workspace/a.ts', Content: 'two' },
      locations: [{ path: '/workspace/a.ts' }],
      content: [{ type: 'diff', path: '/workspace/a.ts', oldText: 'one', newText: 'two' }],
    })
    const writeMeta = buildAgyToolMeta(write, buildPresentationMeta(write))
    assert.equal(resolveAgyToolIdentity(write).name, 'write')
    assert.equal(writeMeta.path, '/workspace/a.ts')
    assert.deepEqual(writeMeta.diffs, [{ path: '/workspace/a.ts', oldText: 'one', newText: 'two' }])

    const bash = createToolState({
      toolCallId: 'tc-bash-native',
      name: 'run_command',
      title: 'Run tests',
      kind: 'execute',
      status: 'completed',
      rawInput: { CommandLine: 'pnpm test' },
      rawOutput: { output: 'green', exit_code: 0 },
    })
    const bashMeta = buildAgyToolMeta(bash, buildPresentationMeta(bash))
    assert.equal(resolveAgyToolIdentity(bash).name, 'bash')
    assert.equal(bashMeta.exitCode, 0)
  })
})

describe('P2-02 tool state merging: sticky settlement, null policy, bounded payloads', () => {
  it('keeps a settled call terminal when a later update regresses its status', () => {
    const completed = createToolState({
      toolCallId: 'tc-sticky-completed',
      title: 'Run tests',
      kind: 'execute',
      status: 'completed',
    })
    applyToolUpdate(completed, { sessionUpdate: 'tool_call_update', toolCallId: 'tc-sticky-completed', status: 'in_progress' })
    assert.equal(completed.status, 'completed')

    const failed = createToolState({
      toolCallId: 'tc-sticky-failed',
      title: 'Run tests',
      kind: 'execute',
      status: 'failed',
    })
    applyToolUpdate(failed, { sessionUpdate: 'tool_call_update', toolCallId: 'tc-sticky-failed', status: 'completed' })
    assert.equal(failed.status, 'failed')
  })

  it('treats an explicit null field as absent and never erases the args it needs', () => {
    const state = createToolState({
      toolCallId: 'tc-null',
      name: 'run_command',
      title: 'Run tests',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { CommandLine: 'pnpm test' },
    })
    applyToolUpdate(state, { sessionUpdate: 'tool_call_update', toolCallId: 'tc-null', rawInput: null, rawOutput: null })
    assert.deepEqual(state.rawInput, { CommandLine: 'pnpm test' })
    assert.equal(state.rawOutput, undefined)
    assert.deepEqual(resolveAgyToolIdentity(state).args, { command: 'pnpm test', description: 'pnpm test' })
    assert.equal(buildPresentationMeta(state).command, 'pnpm test')
  })

  it('bounds oversized raw payloads in persisted meta with an explicit marker', () => {
    const blob = 'A'.repeat(PERSISTED_STRING_LIMIT + 1024)
    const state = createToolState({
      toolCallId: 'tc-blob',
      title: 'Generate image',
      kind: 'other',
      status: 'completed',
      rawInput: { prompt: 'cat', image: blob },
      rawOutput: { data: blob },
    })
    const meta = buildPresentationMeta(state)
    const storedInput = record(meta.rawInput)
    assert.equal(storedInput.prompt, 'cat')
    const storedImage = storedInput.image
    assert.equal(typeof storedImage, 'string')
    assert.ok((storedImage as string).length < 200)
    assert.match(storedImage as string, /truncated/)
    assert.match(storedImage as string, new RegExp(`${blob.length}-character`))
    const storedOutput = record(meta.rawOutput).data
    assert.equal(typeof storedOutput, 'string')
    assert.match(storedOutput as string, /truncated/)
    assert.ok((storedOutput as string).length < 200)
  })
})
