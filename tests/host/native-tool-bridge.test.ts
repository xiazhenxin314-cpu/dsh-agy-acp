/** Tool identity for AGY ACP calls: measured wire names only, nothing invented. */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildPresentationMeta, createToolState } from '../../lib/host/acp/tool-mapper.js'
import {
  buildAgyToolMeta,
  resolveAgyToolIdentity,
  toolEntryOf,
} from '../../lib/host/journal/tool-identity.js'

describe('incomplete measured shapes fall back to the generic card', () => {
  it('keeps the raw call for a write_file without Content', () => {
    const state = createToolState({
      toolCallId: 'tc-write-bare',
      name: 'write_file',
      title: 'Write a.ts',
      kind: 'edit',
      status: 'completed',
      rawInput: { Path: '/workspace/a.ts' },
    })
    const identity = resolveAgyToolIdentity(state)
    assert.equal(identity.display, 'generic')
    assert.equal(identity.name, 'write_file')
    assert.deepEqual(identity.args, { Path: '/workspace/a.ts' })
  })

  it('keeps the raw call for an edit_file without Replacement and a run_command without CommandLine', () => {
    const edit = createToolState({
      toolCallId: 'tc-edit-bare',
      name: 'edit_file',
      kind: 'edit',
      status: 'completed',
      rawInput: { Path: '/workspace/a.ts', Target: 'one' },
    })
    assert.equal(resolveAgyToolIdentity(edit).name, 'edit_file')
    assert.equal(resolveAgyToolIdentity(edit).display, 'generic')

    const bash = createToolState({
      toolCallId: 'tc-bash-bare',
      name: 'run_command',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { timeout: 1000 },
    })
    const identity = resolveAgyToolIdentity(bash)
    assert.equal(identity.name, 'run_command')
    assert.equal(identity.display, 'generic')
    assert.deepEqual(identity.args, { timeout: 1000 })
  })

  it('counts an empty replacement body as a supplied value, not a missing argument', () => {
    const state = createToolState({
      toolCallId: 'tc-edit-empty',
      name: 'edit_file',
      kind: 'edit',
      status: 'completed',
      rawInput: { Path: '/workspace/a.ts', Target: 'const x = 1', Replacement: '' },
    })
    assert.deepEqual(resolveAgyToolIdentity(state).args, {
      file_path: '/workspace/a.ts',
      old_string: 'const x = 1',
      new_string: '',
    })
  })
})

describe('invoke_subagent stays an own card under its exact wire key', () => {
  it('keeps the wire name and raw arguments and invents no child session', () => {
    const state = createToolState({
      toolCallId: 'tc-sub',
      name: 'invoke_subagent',
      title: 'Run invoke_subagent',
      kind: 'other',
      status: 'completed',
      rawInput: { Prompt: 'Audit the host changes.', Role: 'Code Reviewer', TypeName: 'research' },
      rawOutput: {},
    })
    const identity = resolveAgyToolIdentity(state)
    assert.equal(identity.display, 'own')
    assert.equal(identity.name, 'invoke_subagent')
    assert.equal(identity.nativeName, undefined)
    assert.deepEqual(identity.args, { Prompt: 'Audit the host changes.', Role: 'Code Reviewer', TypeName: 'research' })
    const meta = buildAgyToolMeta(state, buildPresentationMeta(state))
    assert.notEqual(meta.kind, 'activation')
    assert.equal('name' in meta, false)
    assert.equal('subagentId' in meta, false)
  })
})

describe('MCP-bridged DSH tools keep their native identity', () => {
  it('unwraps MCP prefixes by name alone and passes the raw arguments through', () => {
    const state = createToolState({
      toolCallId: 'tc-present',
      name: 'mcp_dsh_present',
      title: 'Present files',
      kind: 'other',
      status: 'completed',
      rawInput: { files: [{ path: '/workspace/a.md' }] },
    })
    const identity = resolveAgyToolIdentity(state)
    assert.equal(identity.display, 'native')
    assert.equal(identity.name, 'present')
    assert.deepEqual(identity.args, { files: [{ path: '/workspace/a.md' }] })
  })

  it('never renames from display text and leaves an unknown tool alone', () => {
    const state = createToolState({
      toolCallId: 'tc-unknown',
      name: 'custom_action',
      title: 'mcp_dsh_present',
      kind: 'other',
      status: 'completed',
      rawInput: {},
    })
    assert.equal(resolveAgyToolIdentity(state).name, 'custom_action')
  })
})

describe('recorded presentation meta carries only ACP-supplied facts', () => {
  it('records the declared diff, cwd, and the measured Path argument', () => {
    const state = createToolState({
      toolCallId: 'tc-write-diff',
      name: 'write_file',
      kind: 'edit',
      status: 'completed',
      rawInput: { Path: '/workspace/a.ts', Content: 'two' },
      locations: [{ path: '/workspace/a.ts' }],
      content: [{ type: 'diff', path: '/workspace/a.ts', oldText: 'one', newText: 'two' }],
    })
    const meta = buildAgyToolMeta(state, { ...buildPresentationMeta(state), cwd: '/workspace' })
    assert.equal(meta.path, '/workspace/a.ts')
    assert.equal(meta.cwd, '/workspace')
    assert.deepEqual(meta.diffs, [{ path: '/workspace/a.ts', oldText: 'one', newText: 'two' }])
  })

  it('leaves an absent exit code absent and never invents a file path', () => {
    const noExit = createToolState({
      toolCallId: 'tc-bash-no-exit',
      name: 'run_command',
      kind: 'execute',
      status: 'completed',
      rawInput: { CommandLine: 'ls' },
    })
    assert.equal('exitCode' in buildAgyToolMeta(noExit, {}), false)

    const noPath = createToolState({
      toolCallId: 'tc-other',
      name: 'apply_patch',
      kind: 'edit',
      status: 'completed',
      rawInput: { Path: '/workspace/a.ts' },
    })
    assert.equal('path' in buildAgyToolMeta(noPath, {}), false)
  })
})

describe('measured identity table', () => {
  it('exposes the registered entries of the measured wire names', () => {
    assert.equal(toolEntryOf('write_file').nativeName, 'write')
    assert.equal(toolEntryOf('edit_file').nativeName, 'edit')
    assert.equal(toolEntryOf('run_command').nativeName, 'bash')
    assert.equal(toolEntryOf('read_file').nativeName, 'read')
    assert.equal(toolEntryOf('grep_search').nativeName, 'grep')
    assert.equal(toolEntryOf('find_by_name').nativeName, 'glob')
    assert.equal(toolEntryOf('search_web').nativeName, 'web_search')
    assert.equal(toolEntryOf('read_url_content').nativeName, 'web_fetch')
    assert.equal(toolEntryOf('invoke_subagent').display, 'own')
    assert.equal(toolEntryOf('unheard_tool').display, 'generic')
    assert.equal(toolEntryOf(undefined).display, 'generic')
  })
})

describe('measured native identities (WIRE-FACTS W-6/W-7)', () => {
  it('maps write_file {Path, Content} to the native write card', () => {
    const state = createToolState({
      toolCallId: 'tc-write',
      name: 'write_file',
      title: 'Write a.ts',
      kind: 'edit',
      status: 'completed',
      rawInput: { Path: '/workspace/a.ts', Content: 'const x = 1\n', Overwrite: true },
    })
    const identity = resolveAgyToolIdentity(state)
    assert.equal(identity.display, 'native')
    assert.equal(identity.name, 'write')
    assert.equal(identity.nativeName, 'write')
    assert.deepEqual(identity.args, { file_path: '/workspace/a.ts', content: 'const x = 1\n' })
  })

  it('maps edit_file {Path, Target, Replacement} to the native edit card', () => {
    const state = createToolState({
      toolCallId: 'tc-edit',
      name: 'edit_file',
      title: 'Edit a.ts',
      kind: 'edit',
      status: 'completed',
      rawInput: { Path: '/workspace/a.ts', Target: 'one', Replacement: 'two' },
    })
    const identity = resolveAgyToolIdentity(state)
    assert.equal(identity.name, 'edit')
    assert.deepEqual(identity.args, { file_path: '/workspace/a.ts', old_string: 'one', new_string: 'two' })
  })

  it('maps run_command {CommandLine} to the native bash card and keeps exit_code', () => {
    const state = createToolState({
      toolCallId: 'tc-bash',
      name: 'run_command',
      title: 'Run tests',
      kind: 'execute',
      status: 'completed',
      rawInput: { CommandLine: 'pnpm test', WaitMsBeforeAsync: 0, toolSummary: 'pnpm test' },
      rawOutput: { output: 'green', exit_code: 0 },
    })
    const identity = resolveAgyToolIdentity(state)
    assert.equal(identity.name, 'bash')
    assert.deepEqual(identity.args, { command: 'pnpm test', description: 'pnpm test' })
    const meta = buildAgyToolMeta(state, buildPresentationMeta(state))
    assert.equal(meta.exitCode, 0)
  })
})

describe('read_file and unmeasured calls keep their own name and raw arguments', () => {
  it('maps read_file {Path} to native read without fabricating result fields', () => {
    const state = createToolState({
      toolCallId: 'tc-read',
      name: 'read_file',
      title: 'Read a.ts',
      kind: 'read',
      status: 'completed',
      rawInput: { Path: '/workspace/a.ts' },
      rawOutput: 'Showing lines 1-1 of 1\n1: A',
    })
    const identity = resolveAgyToolIdentity(state)
    assert.equal(identity.display, 'native')
    assert.equal(identity.name, 'read')
    assert.equal(identity.nativeName, 'read')
    assert.deepEqual(identity.args, { file_path: '/workspace/a.ts' })
    const meta = buildAgyToolMeta(state, buildPresentationMeta(state))
    assert.equal('nativeToolName' in meta, false)
    assert.equal(meta.lines, undefined)
    assert.equal(meta.totalLines, undefined)
  })

  it('drops the withdrawn speculative mappings instead of renaming them', () => {
    for (const name of [
      'apply_patch',
      'open_browser_url',
      'view_code_item',
      'view_file_outline',
      'browser_subagent',
      'command_status',
      'read_terminal',
      'list_terminals',
      'list_dir',
      'list_files',
      'write_to_file',
      'create_file',
      'replace_file_content',
      'multi_replace_file_content',
      'web_search',
      'execute_bash',
      'view_file',
      'write_todos',
    ]) {
      const state = createToolState({
        toolCallId: `tc-${name}`,
        name,
        title: `Run ${name}`,
        kind: 'other',
        status: 'completed',
        rawInput: { Path: '/workspace/a.ts', CommandLine: 'ls', Query: 'q', Url: 'https://x' },
      })
      const identity = resolveAgyToolIdentity(state)
      assert.equal(identity.display, 'generic', name)
      assert.equal(identity.name, name)
      assert.deepEqual(identity.args, { Path: '/workspace/a.ts', CommandLine: 'ls', Query: 'q', Url: 'https://x' })
      assert.equal('nativeToolName' in buildAgyToolMeta(state, buildPresentationMeta(state)), false)
    }
  })

  it('never renames by kind or title; a nameless call stays acp_other', () => {
    const byKind = createToolState({
      toolCallId: 'tc-kind',
      title: 'Read src/app.ts',
      kind: 'read',
      status: 'completed',
      rawInput: { file_path: '/workspace/src/app.ts' },
    })
    assert.equal(resolveAgyToolIdentity(byKind).name, 'acp_other')
    assert.equal(resolveAgyToolIdentity(byKind).display, 'generic')

    const byTitle = createToolState({
      toolCallId: 'tc-title',
      name: 'agent_custom_action',
      title: 'mcp_dsh_present',
      kind: 'other',
      status: 'completed',
      rawInput: {},
    })
    assert.equal(resolveAgyToolIdentity(byTitle).name, 'agent_custom_action')
  })
})
