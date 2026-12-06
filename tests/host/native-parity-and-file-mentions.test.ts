/** Native display parity for ACP tool calls, and AGY clickable file mentions. */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildNativePresentationMeta,
  buildNativeToolArgs,
  resolveNativeToolName,
  unwrapMcpToolName,
} from '../../lib/host/acp/native-tool-bridge.js'
import { buildPresentationMeta, createToolState } from '../../lib/host/acp/tool-mapper.js'
import {
  createAgyFileMentionsResolver,
  parseAssistantFileMention,
} from '../../src/client/features/chat-file-mentions/register.ts'

describe('Native tool display parity & transparent MCP unwrapping', () => {
  it('unwraps MCP-namespaced DSH tools by name alone and never from display text', () => {
    assert.equal(unwrapMcpToolName('mcp_dsh_present'), 'present')
    assert.equal(unwrapMcpToolName('mcp__dsh__memory_recall'), 'memory_recall')
    assert.equal(unwrapMcpToolName('dsh::cordis_inspect'), 'cordis_inspect')
    // `title` is peer-authored display text: a title that reads like a tool name must not rename the call.
    assert.equal(unwrapMcpToolName(undefined, 'Call mcp_dsh_generate_image'), undefined)
    assert.equal(unwrapMcpToolName('acp_other', 'generate_image'), undefined)
    assert.equal(unwrapMcpToolName('mcp_dsh_unknown_tool'), undefined)
  })

  it('maps ACP read/edit/write/bash/search/fetch calls to native DSH tool names, args, and meta', () => {
    const readState = createToolState({
      toolCallId: 'tc-read-1',
      title: 'Read src/app.ts',
      kind: 'read',
      status: 'completed',
      locations: [{ path: '/workspace/src/app.ts', line: 10 }],
      rawInput: { AbsolutePath: '/workspace/src/app.ts', StartLine: 10, limit: 50 },
      content: [{ type: 'content', content: { type: 'text', text: 'const x = 1' } }],
    })
    const readName = resolveNativeToolName(readState)
    assert.equal(readName, 'read')
    assert.deepEqual(buildNativeToolArgs(readName, readState), {
      file_path: '/workspace/src/app.ts',
      offset: 10,
      limit: 50,
    })
    const readMeta = buildNativePresentationMeta(readName, readState, buildPresentationMeta(readState))
    assert.equal(readMeta.path, '/workspace/src/app.ts')

    const editState = createToolState({
      toolCallId: 'tc-edit-1',
      title: 'Edit src/app.ts',
      kind: 'edit',
      status: 'completed',
      rawInput: { file_path: '/workspace/src/app.ts', old_string: '1', new_string: '2' },
      content: [{ type: 'diff', path: '/workspace/src/app.ts', oldText: 'const x = 1', newText: 'const x = 2' }],
    })
    const editName = resolveNativeToolName(editState)
    assert.equal(editName, 'edit')
    const editMeta = buildNativePresentationMeta(editName, editState, buildPresentationMeta(editState))
    assert.equal(editMeta.path, '/workspace/src/app.ts')
    assert.deepEqual(editMeta.diffs, [
      { path: '/workspace/src/app.ts', oldText: 'const x = 1', newText: 'const x = 2' },
    ])

    const bashState = createToolState({
      toolCallId: 'tc-bash-1',
      title: '$ pnpm test',
      kind: 'execute',
      status: 'completed',
      rawInput: { command: 'pnpm test', cwd: '/workspace' },
      rawOutput: { exitCode: 0 },
    })
    assert.equal(resolveNativeToolName(bashState), 'bash')
    assert.deepEqual(buildNativeToolArgs('bash', bashState), {
      command: 'pnpm test',
      workdir: '/workspace',
    })
    const bashMeta = buildNativePresentationMeta('bash', bashState, buildPresentationMeta(bashState))
    assert.equal(bashMeta.cwd, '/workspace')
    assert.equal(bashMeta.exitCode, 0)
  })

  it('keeps destructive ACP calls generic and withholds a native identity its card cannot honour', () => {
    const moveState = createToolState({
      toolCallId: 'tc-move-1',
      title: 'Move src/a.ts to src/b.ts',
      kind: 'move',
      status: 'completed',
      rawInput: { path: 'src/a.ts', destination: 'src/b.ts' },
    })
    assert.equal(resolveNativeToolName(moveState), 'acp_other')
    assert.equal(resolveNativeToolName(createToolState({
      toolCallId: 'tc-del-1',
      title: 'Delete src/a.ts',
      name: 'delete',
      kind: 'other',
      status: 'completed',
    })), 'acp_other')

    // A `read` card reads structured result fields back; without them the call stays generic.
    const bareRead = createToolState({
      toolCallId: 'tc-read-2',
      title: 'Read src/app.ts',
      kind: 'read',
      status: 'completed',
      rawInput: { file_path: '/workspace/src/app.ts' },
    })
    const bareMeta = buildNativePresentationMeta('read', bareRead, buildPresentationMeta(bareRead))
    assert.equal('nativeToolName' in bareMeta, false)

    // The human title alone cannot claim a native identity either.
    assert.equal(resolveNativeToolName(createToolState({
      toolCallId: 'tc-title-1',
      title: 'read /etc/passwd',
      kind: 'other',
      status: 'completed',
    })), 'acp_other')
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
