import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildNativePresentationMeta,
  buildNativeToolArgs,
  resolveNativeToolName,
  unwrapMcpToolName,
} from '../../lib/host/acp/native-tool-bridge.js'
import { buildPresentationMeta, createToolState } from '../../lib/host/acp/tool-mapper.js'
import { InFlightAcpTurn, TurnBridgeManager } from '../../lib/host/acp/turn-bridge.js'
import { createAcpProxyTools } from '../../lib/host/tools/proxy-definitions.js'
import {
  createAgyFileMentionsResolver,
  parseAssistantFileMention,
} from '../../src/client/features/chat-file-mentions/register.ts'

describe('Native tool display parity & transparent MCP unwrapping', () => {
  it('unwraps MCP-namespaced DSH tools back to real native tool names', () => {
    assert.equal(unwrapMcpToolName('mcp_dsh_present'), 'present')
    assert.equal(unwrapMcpToolName('mcp__dsh__memory_recall'), 'memory_recall')
    assert.equal(unwrapMcpToolName('dsh::cordis_inspect'), 'cordis_inspect')
    assert.equal(unwrapMcpToolName(undefined, 'Call mcp_dsh_generate_image'), 'generate_image')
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

  it('emits clean native tool calls from InFlightAcpTurn and registers captured MCP proxies', async () => {
    const turn = new InFlightAcpTurn('sess-1', 1, 'acp-1', async () => {})
    turn.onUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-mcp-1',
      name: 'mcp_dsh_present',
      title: 'mcp_dsh_present',
      kind: 'other',
      status: 'completed',
      rawInput: { files: [{ path: '/workspace/report.pdf' }] },
      content: [{ type: 'content', content: { type: 'text', text: 'Presented' } }],
    } as never)
    turn.onPromptComplete({ stopReason: 'end_turn' })

    const emitted: Array<{ name?: string; arguments?: string }> = []
    for await (const chunk of turn.pumpStep()) {
      if (chunk.type === 'block-end' && chunk.block.type === 'tool-call') {
        emitted.push({ name: chunk.block.name, arguments: chunk.block.arguments })
      }
    }
    assert.equal(emitted.length, 1)
    assert.equal(emitted[0]?.name, 'present')
    assert.deepEqual(JSON.parse(emitted[0]?.arguments ?? '{}'), {
      files: [{ path: '/workspace/report.pdf' }],
    })

    const manager = new TurnBridgeManager()
    const captured = new Map([
      [
        'present',
        {
          name: 'present',
          description: 'Present deliverables',
          parameters: { type: 'object', properties: { files: { type: 'array' } } },
          output: { schema: { type: 'object' }, render: () => [] },
          isConcurrencySafe: () => true,
          execute: async () => ({}),
        },
      ],
    ])
    const proxies = createAcpProxyTools(manager, undefined, captured as never)
    const names = new Set(proxies.map((t) => t.name))
    assert.ok(names.has('read'))
    assert.ok(names.has('edit'))
    assert.ok(names.has('write'))
    assert.ok(names.has('bash'))
    assert.ok(names.has('present'))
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
      parseAssistantFileMention('src/host/acp/turn-bridge.ts:18', '/workspace'),
      { path: '/workspace/src/host/acp/turn-bridge.ts', line: 18 },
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

