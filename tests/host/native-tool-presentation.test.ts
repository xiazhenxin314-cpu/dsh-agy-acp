import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildNativePresentationMeta,
  buildNativeToolArgs,
  resolveNativeToolName,
  unwrapMcpToolName,
} from '../../lib/host/acp/native-tool-bridge.js'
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
    const toolName = resolveNativeToolName(state)
    assert.equal(toolName, 'acp_other')
    assert.equal(buildNativeToolArgs(toolName, state).name, undefined)
    const meta = buildNativePresentationMeta(toolName, state, buildPresentationMeta(state))
    assert.equal(meta.nativeToolName, undefined)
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
      const toolName = resolveNativeToolName(state)
      assert.equal(toolName, 'acp_other')
      assert.notEqual(toolName, 'write')
      assert.notEqual(toolName, 'edit')
      assert.deepEqual(buildNativeToolArgs(toolName, state), { file_path: '/workspace/out.txt' })
      const meta = buildNativePresentationMeta(toolName, state, buildPresentationMeta(state))
      assert.equal(meta.nativeToolName, undefined)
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
    assert.deepEqual(buildNativeToolArgs(resolveNativeToolName(bash), bash), {})

    const read = createToolState({
      toolCallId: 'tc-read-title',
      name: 'read_file',
      title: 'Read src/app.ts',
      kind: 'read',
      status: 'completed',
    })
    assert.deepEqual(buildNativeToolArgs(resolveNativeToolName(read), read), {})

    const search = createToolState({
      toolCallId: 'tc-web-title',
      name: 'web_search',
      title: 'Search the web for cats',
      kind: 'fetch',
      status: 'completed',
    })
    assert.deepEqual(buildNativeToolArgs(resolveNativeToolName(search), search), {})
  })

  it('withholds the native card identity for a read the native fields cannot describe', () => {
    const read = createToolState({
      toolCallId: 'tc-read-partial',
      name: 'read_file',
      title: 'Read src/app.ts',
      kind: 'read',
      status: 'completed',
      rawInput: { file_path: '/workspace/src/app.ts' },
      rawOutput: 'const x = 1',
    })
    const name = resolveNativeToolName(read)
    assert.equal(name, 'read')
    const meta = buildNativePresentationMeta(name, read, buildPresentationMeta(read))
    assert.equal(meta.path, '/workspace/src/app.ts')
    assert.equal(meta.nativeToolName, undefined)
    assert.equal(meta.lines, undefined)
    assert.equal(meta.totalLines, undefined)
  })

  it('withholds the native card identity for a search the native fields cannot describe', () => {
    const grep = createToolState({
      toolCallId: 'tc-grep-partial',
      name: 'grep_search',
      title: 'Find symbol',
      kind: 'search',
      status: 'completed',
      rawInput: { pattern: 'needle' },
      rawOutput: { hits: 2 },
    })
    assert.equal(resolveNativeToolName(grep), 'grep')
    const meta = buildNativePresentationMeta('grep', grep, buildPresentationMeta(grep))
    assert.equal(meta.nativeToolName, undefined)
    assert.equal(meta.files, undefined)
    assert.equal(meta.truncated, undefined)
  })

  it('projects complete native-shaped ACP output into the native card fields', () => {
    const read = createToolState({
      toolCallId: 'tc-read-native',
      name: 'read',
      title: 'Read a.ts',
      kind: 'read',
      status: 'completed',
      rawInput: { file_path: '/workspace/a.ts' },
      rawOutput: {
        path: '/workspace/a.ts',
        offset: 2,
        totalLines: 3,
        lines: [{ number: 2, text: 'const x = 1' }],
      },
    })
    const meta = buildNativePresentationMeta(resolveNativeToolName(read), read, buildPresentationMeta(read))
    assert.equal(meta.nativeToolName, 'read')
    assert.equal(meta.offset, 2)
    assert.equal(meta.totalLines, 3)
    assert.deepEqual(meta.lines, [{ number: 2, text: 'const x = 1' }])

    const glob = createToolState({
      toolCallId: 'tc-glob-native',
      name: 'glob',
      title: 'Find files',
      kind: 'search',
      status: 'completed',
      rawInput: { pattern: '**/*.ts' },
      rawOutput: { shape: 'paths', paths: ['a.ts', 'b.ts'], truncated: false, total: 2 },
    })
    const globMeta = buildNativePresentationMeta(resolveNativeToolName(glob), glob, buildPresentationMeta(glob))
    assert.equal(globMeta.nativeToolName, 'glob')
    assert.deepEqual(globMeta.paths, ['a.ts', 'b.ts'])
    assert.equal(globMeta.truncated, false)
    assert.equal(globMeta.total, 2)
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
      title: 'Run tests',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: 'pnpm test', cwd: '/workspace' },
    })
    applyToolUpdate(state, { sessionUpdate: 'tool_call_update', toolCallId: 'tc-null', rawInput: null, rawOutput: null })
    assert.deepEqual(state.rawInput, { command: 'pnpm test', cwd: '/workspace' })
    assert.equal(state.rawOutput, undefined)
    assert.deepEqual(buildNativeToolArgs('bash', state), { command: 'pnpm test', workdir: '/workspace' })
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