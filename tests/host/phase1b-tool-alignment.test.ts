/**
 * Phase 1B regression suite: verifies truthful native tool alignment (`bash`
 * description + exit-code trailer, `read`/`grep`/`glob`/`web_search`/`web_fetch`
 * parameter-level mapping), `permission-bridge` identity unification, and
 * `AgyWaitJob` live progress/output logging.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { createToolState } from '../../lib/host/acp/tool-mapper.js'
import { bridgeAcpPermission } from '../../lib/host/approval/permission-bridge.js'
import { AgyWaitJob } from '../../lib/host/driver/wait-job.js'
import { buildAcpToolResultPayload } from '../../lib/host/journal/output.js'
import { resolveAgyToolIdentity } from '../../lib/host/journal/tool-identity.js'

describe('Phase 1B: bash native TerminalBlock contract', () => {
  it('populates non-empty description (never from title) and optional workdir for run_command', () => {
    const state = createToolState({
      toolCallId: 'tc-bash-1b',
      name: 'run_command',
      title: 'Peer authored title',
      kind: 'execute',
      status: 'completed',
      rawInput: { CommandLine: 'pnpm test\necho done', Cwd: '/workspace/pkg' },
      rawOutput: { output: 'all green', exit_code: 0 },
    })
    const identity = resolveAgyToolIdentity(state)
    assert.equal(identity.name, 'bash')
    assert.deepEqual(identity.args, {
      command: 'pnpm test\necho done',
      description: 'pnpm test',
      workdir: '/workspace/pkg',
    })
  })

  it('prefers wire Description over first command line when present', () => {
    const state = createToolState({
      toolCallId: 'tc-bash-desc',
      name: 'run_command',
      title: 'Ignored title',
      kind: 'execute',
      status: 'completed',
      rawInput: { CommandLine: 'pnpm test', Description: 'Run unit tests' },
    })
    assert.deepEqual(resolveAgyToolIdentity(state).args, {
      command: 'pnpm test',
      description: 'Run unit tests',
    })
  })

  it('appends DSH parseExitStatus trailer for run_command with wire exit_code', () => {
    const state = createToolState({
      toolCallId: 'tc-bash-exit',
      name: 'run_command',
      title: 'Run tests',
      kind: 'execute',
      status: 'completed',
      rawInput: { CommandLine: 'pnpm test' },
      content: [{ type: 'content', content: { type: 'text', text: 'all green' } }],
      rawOutput: { output: 'all green', exit_code: 2 },
    })
    const { payload } = buildAcpToolResultPayload(state, brandString<ToolCallId>('tc-bash-exit'), undefined, 'ACP_FAILED')
    const text = (payload.message.content[0] as { text: string }).text
    assert.equal(text, 'all green\n[exit code: 2]')
    assert.equal((payload.meta as Record<string, unknown>).exitCode, 2)
  })

  it('keeps isError=false for failed run_command with wire exit_code so TerminalBlock renders ExitCodeBadge', () => {
    const state = createToolState({
      toolCallId: 'tc-bash-nonzero',
      name: 'run_command',
      title: 'Run failing test',
      kind: 'execute',
      status: 'failed',
      rawInput: { CommandLine: 'exit 1' },
      content: [{ type: 'content', content: { type: 'text', text: 'boom' } }],
      rawOutput: { exit_code: 1 },
    })
    const { payload } = buildAcpToolResultPayload(state, brandString<ToolCallId>('tc-bash-nonzero'), undefined, 'ACP_FAILED')
    assert.equal(payload.message.isError, false)
    assert.equal((payload.message.content[0] as { text: string }).text, 'boom\n[exit code: 1]')
    assert.equal((payload.meta as Record<string, unknown>).exitCode, 1)
  })
})

describe('Phase 1B: truthful parameter-level native mapping for read/search/web', () => {
  it('maps read_file, grep_search, find_by_name, search_web, and read_url_content when required args exist', () => {
    assert.deepEqual(
      resolveAgyToolIdentity(createToolState({
        toolCallId: 'tc-r', name: 'read_file', title: 'Read', kind: 'read', status: 'completed',
        rawInput: { Path: '/workspace/a.ts' },
      })),
      { display: 'native', name: 'read', nativeName: 'read', args: { file_path: '/workspace/a.ts' } },
    )
    assert.deepEqual(
      resolveAgyToolIdentity(createToolState({
        toolCallId: 'tc-g', name: 'grep_search', title: 'Grep', kind: 'search', status: 'completed',
        rawInput: { Query: 'needle', SearchPath: '/workspace/src' },
      })),
      { display: 'native', name: 'grep', nativeName: 'grep', args: { pattern: 'needle', path: '/workspace/src' } },
    )
    assert.deepEqual(
      resolveAgyToolIdentity(createToolState({
        toolCallId: 'tc-f', name: 'find_by_name', title: 'Find', kind: 'search', status: 'completed',
        rawInput: { Pattern: '*.ts', SearchDirectory: '/workspace' },
      })),
      { display: 'native', name: 'glob', nativeName: 'glob', args: { pattern: '*.ts', path: '/workspace' } },
    )
    assert.deepEqual(
      resolveAgyToolIdentity(createToolState({
        toolCallId: 'tc-ws', name: 'search_web', title: 'Search', kind: 'fetch', status: 'completed',
        rawInput: { query: 'dsh cordis' },
      })),
      { display: 'native', name: 'web_search', nativeName: 'web_search', args: { queries: ['dsh cordis'] } },
    )
    assert.deepEqual(
      resolveAgyToolIdentity(createToolState({
        toolCallId: 'tc-wf', name: 'read_url_content', title: 'Fetch', kind: 'fetch', status: 'completed',
        rawInput: { Url: 'https://example.com/docs' },
      })),
      { display: 'native', name: 'web_fetch', nativeName: 'web_fetch', args: { url: 'https://example.com/docs' } },
    )
  })

  it('falls back to generic when required wire arguments are missing', () => {
    const incomplete = resolveAgyToolIdentity(createToolState({
      toolCallId: 'tc-miss', name: 'grep_search', title: 'Search needle', kind: 'search', status: 'completed',
      rawInput: {},
    }))
    assert.equal(incomplete.display, 'generic')
    assert.equal(incomplete.name, 'grep_search')
    assert.deepEqual(incomplete.args, {})
  })
})

describe('Phase 1B: permission-bridge identity alignment', () => {
  it('uses resolved native toolName when toolCall carries a wire name', async () => {
    let capturedToolName: string | undefined
    const ctx = {
      approval: {
        request: async (req: { toolName: string }) => {
          capturedToolName = req.toolName
          return 'allowed-once'
        },
      },
    }
    const res = await bridgeAcpPermission(
      ctx as never,
      { id: 'agent-1' } as never,
      {
        sessionId: 'acp-1',
        toolCall: {
          toolCallId: 'call-bash',
          name: 'run_command',
          title: 'Run tests',
          kind: 'execute',
          rawInput: { CommandLine: 'pnpm test' },
        },
        options: [{ optionId: 'allow-once', name: 'Once', kind: 'allow_once' }],
      } as never,
      new AbortController().signal,
    )
    assert.deepEqual(res, { outcome: { outcome: 'selected', optionId: 'allow-once' } })
    assert.equal(capturedToolName, 'bash')
  })
})

describe('Phase 1B: AgyWaitJob live progress and output logging', () => {
  it('emits initial progress and output lines on start and settlement line on settle', () => {
    const chunks: string[] = []
    const progress: string[] = []
    const jobsSvc = {
      start(spec: { run: (handle: { append(text: string): void; updateProgress(line: string): void }) => unknown }) {
        spec.run({
          append: (text) => chunks.push(text),
          updateProgress: (line) => progress.push(line),
        })
        return 'agy-wait-1'
      },
      remove() {},
    }
    const job = AgyWaitJob.start({
      ctx: { jobs: jobsSvc } as never,
      sessionId: 'sess-wait-1',
      role: 'reviewer',
      onStop: () => {},
    })
    assert.ok(job)
    assert.equal(progress[0], 'Waiting for subagent (reviewer)')
    assert.match(chunks[0] ?? '', /Waiting for subagent \(reviewer\)/)

    job.log('[agy-wait] Subagent inspecting files...', 'Inspecting files')
    assert.equal(progress[1], 'Inspecting files')
    assert.match(chunks[1] ?? '', /Subagent inspecting files/)

    job.settle('completed', 'resumed')
    assert.match(chunks[2] ?? '', /Settled \(completed: resumed\)/)
  })
})
