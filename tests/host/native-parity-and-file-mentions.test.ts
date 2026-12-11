/** Native display parity for ACP tool calls, and AGY clickable file mentions. */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildAgyToolMeta,
  resolveAgyToolIdentity,
  unwrapMcpToolName,
} from '../../lib/host/journal/tool-identity.js'
import { registerBridgeRuntime } from '../../lib/host/bridge-host.js'
import { buildPresentationMeta, createToolState } from '../../lib/host/acp/tool-mapper.js'
import {
  createAgyFileMentionsResolver,
  parseAssistantFileMention,
} from '../../src/client/features/chat-file-mentions/register.ts'

describe('Native tool display parity & transparent MCP unwrapping', () => {
  it('unwraps MCP-namespaced DSH tools by name alone and never from display text', () => {
    const dispose = registerBridgeRuntime({
      describeTools: () => [],
      callTool: async () => ({ content: [], isError: false }),
      assembleContext: async () => ({ sections: [], exemptRuntimePrefixes: [], exemptCompactionMarkers: [] }),
      getExemptRuntimePrefixes: () => [],
      getExemptCompactionMarkers: () => [],
      getUnwrapToolNames: () => new Set(['present', 'cordis_inspect', 'memory_recall', 'generate_image']),
      getCordisDefaultEnabled: () => false,
      isSessionCordisEnabled: () => false,
      setSessionCordisEnabled: () => {},
      clearSession: () => {},
    })
    try {
      assert.equal(unwrapMcpToolName('mcp_dsh_present'), 'present')
      assert.equal(unwrapMcpToolName('mcp__dsh__memory_recall'), 'memory_recall')
      assert.equal(unwrapMcpToolName('dsh::cordis_inspect'), 'cordis_inspect')
      // `title` is peer-authored display text: a title that reads like a tool name must not rename the call.
      assert.equal(unwrapMcpToolName(undefined, 'Call mcp_dsh_generate_image'), undefined)
      assert.equal(unwrapMcpToolName('acp_other', 'generate_image'), undefined)
      assert.equal(unwrapMcpToolName('mcp_dsh_unknown_tool'), undefined)
    } finally {
      dispose()
    }
  })

  it('maps the measured write/edit/command calls to native names, args, and meta', () => {
    const readState = createToolState({
      toolCallId: 'tc-read-1',
      name: 'read_file',
      title: 'Read src/app.ts',
      kind: 'read',
      status: 'completed',
      locations: [{ path: '/workspace/src/app.ts', line: 10 }],
      rawInput: { Path: '/workspace/src/app.ts' },
      content: [{ type: 'content', content: { type: 'text', text: 'const x = 1' } }],
    })
    const readName = resolveAgyToolIdentity(readState).name
    assert.equal(readName, 'read')
    assert.deepEqual(resolveAgyToolIdentity(readState).args, { file_path: '/workspace/src/app.ts' })
    const readMeta = buildAgyToolMeta(readState, buildPresentationMeta(readState))
    assert.equal(readMeta.path, '/workspace/src/app.ts')
    assert.equal('nativeToolName' in readMeta, false)

    const editState = createToolState({
      toolCallId: 'tc-edit-1',
      name: 'edit_file',
      title: 'Edit src/app.ts',
      kind: 'edit',
      status: 'completed',
      rawInput: { Path: '/workspace/src/app.ts', Target: '1', Replacement: '2' },
      content: [{ type: 'diff', path: '/workspace/src/app.ts', oldText: 'const x = 1', newText: 'const x = 2' }],
    })
    const editName = resolveAgyToolIdentity(editState).name
    assert.equal(editName, 'edit')
    assert.deepEqual(resolveAgyToolIdentity(editState).args, {
      file_path: '/workspace/src/app.ts',
      old_string: '1',
      new_string: '2',
    })
    const editMeta = buildAgyToolMeta(editState, buildPresentationMeta(editState))
    assert.equal(editMeta.path, '/workspace/src/app.ts')
    assert.deepEqual(editMeta.diffs, [
      { path: '/workspace/src/app.ts', oldText: 'const x = 1', newText: 'const x = 2' },
    ])

    const bashState = createToolState({
      toolCallId: 'tc-bash-1',
      name: 'run_command',
      title: '$ pnpm test',
      kind: 'execute',
      status: 'completed',
      rawInput: { CommandLine: 'pnpm test', WaitMsBeforeAsync: 0 },
      rawOutput: { output: 'green', exit_code: 0 },
    })
    assert.equal(resolveAgyToolIdentity(bashState).name, 'bash')
    assert.deepEqual(resolveAgyToolIdentity(bashState).args, { command: 'pnpm test', description: 'pnpm test' })
    const bashMeta = buildAgyToolMeta(bashState, buildPresentationMeta(bashState))
    assert.equal(bashMeta.exitCode, 0)
  })

  it('keeps destructive and unmeasured ACP calls under their own name', () => {
    const moveState = createToolState({
      toolCallId: 'tc-move-1',
      title: 'Move src/a.ts to src/b.ts',
      kind: 'move',
      status: 'completed',
      rawInput: { path: 'src/a.ts', destination: 'src/b.ts' },
    })
    assert.equal(resolveAgyToolIdentity(moveState).name, 'acp_other')
    assert.equal(resolveAgyToolIdentity(createToolState({
      toolCallId: 'tc-del-1',
      title: 'Delete src/a.ts',
      name: 'delete',
      kind: 'other',
      status: 'completed',
    })).name, 'delete')

    // A `read` card reads structured result fields back; read_file stays generic without them.
    const bareRead = createToolState({
      toolCallId: 'tc-read-2',
      name: 'read_file',
      title: 'Read src/app.ts',
      kind: 'read',
      status: 'completed',
      rawInput: { Path: '/workspace/src/app.ts' },
    })
    const bareMeta = buildAgyToolMeta(bareRead, buildPresentationMeta(bareRead))
    assert.equal('nativeToolName' in bareMeta, false)

    // The human title alone cannot claim an identity either.
    assert.equal(resolveAgyToolIdentity(createToolState({
      toolCallId: 'tc-title-1',
      title: 'read /etc/passwd',
      kind: 'other',
      status: 'completed',
    })).name, 'acp_other')
  })
})

describe('AGY clickable file path mentions (chatFileMentions wrapper)', () => {
  it('resolves file:// URIs, absolute paths, workspace-relative paths, and line numbers while rejecting URLs/prose', () => {
    assert.deepEqual(
      parseAssistantFileMention('file:///workspace/src/app.ts#L42', '/workspace'),
      { path: '/workspace/src/app.ts', line: 42 },
    )
    assert.deepEqual(
      parseAssistantFileMention('/workspace/README.md:12', '/workspace'),
      { path: '/workspace/README.md', line: 12 },
    )
    assert.deepEqual(
      parseAssistantFileMention('src/host/acp/native-tool-bridge.ts:18', '/workspace'),
      { path: '/workspace/src/host/acp/native-tool-bridge.ts', line: 18 },
    )
    assert.equal(parseAssistantFileMention('https://example.com/a.ts', '/workspace'), undefined)
    assert.equal(parseAssistantFileMention('2026/12/05', '/workspace'), undefined)
    assert.equal(parseAssistantFileMention('A/B', '/workspace'), undefined)
  })

  it('delegates to stock resolver first, forwards getFileTriggerProps, and invokes owner.openFile with line', () => {
    const opened: Array<{ path: string; line?: number }> = []
    const resolver = createAgyFileMentionsResolver(
      { openFile: (path, opts) => opened.push({ path, ...(opts?.line ? { line: opts.line } : {}) }) },
      undefined,
      '/workspace',
      () => true,
      (path) => ({ tabIndex: 0, onContextMenu: () => void path }),
    )
    const match = resolver.resolve('src/client/index.tsx:25')
    assert.ok(match)
    assert.equal(match.label, '/workspace/src/client/index.tsx')
    assert.equal(match.contextMenuProps?.tabIndex, 0)
    match.open()
    assert.deepEqual(opened, [{ path: '/workspace/src/client/index.tsx', line: 25 }])
  })
})
