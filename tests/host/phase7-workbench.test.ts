import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { AcpSessionStore } from '../../lib/host/acp/session-store.js'
import { buildPresentationMeta, createToolState } from '../../lib/host/acp/tool-mapper.js'
import { InFlightAcpTurn, TurnBridgeManager } from '../../lib/host/acp/turn-bridge.js'
import { registerAgyWebRoutes } from '../../lib/host/routes/api.js'
import { getSubmodulesStatus, isSwarmPluginEnabled } from '../../lib/host/submodules/registry.js'
import { apply as applySwarm, name as swarmName } from '../../lib/host/swarm.js'
import { createAcpProxyTools } from '../../lib/host/tools/proxy-definitions.js'
import { AgyBrainReader } from '../../lib/host/workbench/brain-reader.js'

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

describe('Module 3: Subagents, Artifacts, BrainReader traversal security, and ./swarm subpath', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('preserves toolName, extracts images & resource_links, saves image attachments, and emits deliverables/presented', async () => {
    const state = createToolState({
      toolCallId: 'sub-call-1',
      name: 'invoke_subagent',
      title: 'Run image-generator subagent',
      kind: 'other',
      status: 'completed',
      rawInput: { SubagentType: 'image-generator', Task: 'Create logo' },
      content: [
        {
          type: 'content',
          content: {
            type: 'image',
            data: TINY_PNG_BASE64,
            mimeType: 'image/png',
            uri: 'file:///tmp/brain/conv-1/logo.png',
          } as any,
        },
        {
          type: 'content',
          content: {
            type: 'resource_link',
            uri: 'file:///tmp/brain/conv-1/report.pdf',
            name: 'report.pdf',
            title: 'Design Report',
            mimeType: 'application/pdf',
          } as any,
        },
      ],
    })

    const meta = buildPresentationMeta(state)
    assert.equal(meta.toolName, 'invoke_subagent')
    assert.equal(meta.images?.length, 1)
    assert.equal(meta.images?.[0]?.savedPath, '/tmp/brain/conv-1/logo.png')
    assert.equal(meta.resources?.length, 1)
    assert.equal(meta.resources?.[0]?.uri, 'file:///tmp/brain/conv-1/report.pdf')

    // Wire through TurnBridgeManager + createAcpProxyTools
    const turnBridge = new TurnBridgeManager()
    const turn = new InFlightAcpTurn('wb-sess-1', 1, 'acp-wb-1', async () => {})
    turnBridge.set(turn)
    turn.onUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'sub-call-1',
      name: 'invoke_subagent',
      title: 'Run image-generator subagent',
      kind: 'other',
      status: 'completed',
      content: state.content,
    } as any)

    const savedImages: any[] = []
    const appendedEvents: Array<{ type: string; data: any }> = []
    const hostCtx = {
      agents: { turnBoundaryOf: () => ({ lastTurn: 3 }) },
      attachments: {
        imageLimits: { mediaTypes: ['image/png', 'image/jpeg'] },
        async saveImage(input: { data: Uint8Array; mediaType: string; name?: string }) {
          savedImages.push(input)
          return { attachmentId: 'att-logo-1', mediaType: input.mediaType }
        },
      },
    }

    const proxyTools = createAcpProxyTools(turnBridge, hostCtx as any)
    const acpOther = proxyTools.find((t) => t.name === 'acp_other')!
    assert.ok(acpOther)

    const execResult = await acpOther.execute(
      { acpToolCallId: 'sub-call-1' },
      {
        callId: 'dsh-call-1' as any,
        agent: {
          id: 'wb-sess-1',
          ctx: hostCtx,
          session: {
            id: 'wb-sess-1',
            append(type: string, data: any) {
              appendedEvents.push({ type, data })
            },
            snapshotEvents: () => appendedEvents,
          },
        } as any,
        signal: new AbortController().signal,
      } as any,
    ) as any

    assert.equal(execResult.ok, true)
    assert.equal(savedImages.length, 1)
    assert.equal(savedImages[0].mediaType, 'image/png')
    assert.equal(execResult.attachments?.length, 1)
    assert.equal(execResult.attachments[0].attachmentId, 'att-logo-1')

    assert.equal(appendedEvents.length, 1)
    assert.equal(appendedEvents[0].type, 'deliverables/presented')
    assert.equal(appendedEvents[0].data.turn, 3)
    assert.deepEqual(
      appendedEvents[0].data.files.map((f: any) => f.path),
      ['/tmp/brain/conv-1/logo.png', '/tmp/brain/conv-1/report.pdf'],
    )

    const rendered = acpOther.output!.render!({ acpToolCallId: 'sub-call-1' }, execResult)
    assert.equal(rendered.some((b: any) => b.type === 'image' && b.attachment.attachmentId === 'att-logo-1'), true)
    assert.equal(rendered.some((b: any) => b.type === 'text' && b.text.includes('[resource] Design Report')), true)
    assert.equal(rendered.some((b: any) => b.type === 'text' && b.text.includes('[image saved] /tmp/brain/conv-1/logo.png')), true)

    // Backwards compatibility for pure-text tool output without attachments/resources
    const pureTextBlocks = acpOther.output!.render!(
      {},
      { ok: true, meta: { title: 'Plain output', status: 'completed', kind: 'other', outputText: 'hello' } } as any,
    )
    assert.deepEqual(pureTextBlocks, [{ type: 'text', text: 'Plain output\nhello' }])
  })

  it('reads synthetic temp-dir plan.json, members.json, board.jsonl, transcript.jsonl and rejects path traversal + symlink escapes', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'agy-brain-test-'))
    tempDirs.push(tmp)

    const brainRoot = join(tmp, 'brain')
    const outsideDir = join(tmp, 'outside')
    mkdirSync(outsideDir, { recursive: true })
    writeFileSync(join(outsideDir, 'secret.png'), Buffer.from(TINY_PNG_BASE64, 'base64'))

    const coordId = '11111111-1111-4111-8111-111111111111'
    const workerId = '22222222-2222-4222-8222-222222222222'
    const coordDir = join(brainRoot, coordId)
    const workerDir = join(brainRoot, workerId)
    mkdirSync(join(coordDir, '.system_generated', 'swarm'), { recursive: true })
    mkdirSync(join(coordDir, '.system_generated', 'logs'), { recursive: true })
    mkdirSync(join(workerDir, '.system_generated', 'logs'), { recursive: true })

    writeFileSync(
      join(coordDir, '.system_generated', 'swarm', 'plan.json'),
      JSON.stringify({
        goal: 'Ship Phase 7 cleanly',
        tasks: [{ id: 't1', title: 'Write tests', status: 'in_progress', owner: 'worker-a' }],
      }),
    )
    writeFileSync(
      join(coordDir, '.system_generated', 'swarm', 'members.json'),
      JSON.stringify({
        title: 'Phase 7 Swarm',
        members: {
          coordinator: { role: 'coordinator', conversation_id: coordId, wake_mode: null },
          'worker-a': {
            role: 'worker',
            model: 'gemini-4',
            conversation_id: workerId,
            wake_mode: 'mentions',
            wait_since: 2,
            last_read_seq: 2,
          },
        },
      }),
    )
    writeFileSync(
      join(coordDir, '.system_generated', 'swarm', 'board.jsonl'),
      [
        JSON.stringify({ seq: 1, agent: 'coordinator', text: '@worker-a start task', time: '2026-12-05T10:00:00Z' }),
        '{"torn_json_line":',
        JSON.stringify({ seq: 2, agent: 'worker-a', text: '@coordinator [done] finished', time: '2026-12-05T10:05:00Z' }),
      ].join('\n') + '\n',
    )
    writeFileSync(
      join(workerDir, '.system_generated', 'logs', 'transcript.jsonl'),
      [
        JSON.stringify({ type: 'USER_INPUT', content: 'Please write tests', timestamp: 1000 }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          thinking: '**Writing suite**\nChecking files',
          content: 'Running checks',
          tool_calls: [{ id: 'tc1', name: 'swarm_wait', args: { since: 2 } }],
          status: 'DONE',
          step_index: 0,
        }),
        JSON.stringify({ type: 'GENERIC', status: 'DONE', tool_call_id: 'tc1', output: 'waited' }),
      ].join('\n') + '\n',
    )

    // Valid image inside workerDir + symlink escaping outside workerDir
    writeFileSync(join(workerDir, 'diagram.png'), Buffer.from(TINY_PNG_BASE64, 'base64'))
    symlinkSync(join(outsideDir, 'secret.png'), join(workerDir, 'escape-link.png'))

    const sessionStore = new AcpSessionStore({ logger: { warn() {} } } as any)
    await sessionStore.set('dsh-wb-1', {
      acpSessionId: coordId,
      cwd: tmp,
      syncedMessageCount: 1,
      lastSurfaceReplaceGeneration: 0,
    })

    const reader = new AgyBrainReader(sessionStore, [brainRoot])
    reader.recordToolUpdate({
      dshSessionId: 'dsh-wb-1',
      acpSessionId: coordId,
      state: {
        acpToolCallId: 'sub-call-9',
        kind: 'other',
        title: 'Delegate worker',
        name: 'invoke_subagent',
        status: 'completed',
        content: [],
        locations: [],
        rawInput: { SubagentType: 'verifier', Task: 'Verify artifacts' },
        rawOutput: { conversationId: workerId },
      },
      meta: { title: 'Delegate worker', status: 'completed', kind: 'other', toolName: 'invoke_subagent' },
    })

    const snap = reader.getWorkbenchSnapshot('dsh-wb-1')
    assert.equal(snap.mode, 'mixed')
    assert.equal(snap.swarmTitle, 'Phase 7 Swarm')
    assert.equal(snap.plan?.goal, 'Ship Phase 7 cleanly')
    assert.equal(snap.plan?.tasks.length, 1)
    assert.equal(snap.members.length, 2)
    const workerMember = snap.members.find((m) => m.name === 'worker-a')
    assert.equal(workerMember?.state, 'waiting')
    assert.equal(snap.board.length, 2)
    assert.deepEqual(snap.board[0]?.mentions, ['worker-a'])
    assert.equal(snap.subagents.length, 1)
    assert.equal(snap.subagents[0]?.artifacts?.[0]?.name, 'diagram.png')

    const tr = reader.getTranscript(workerId)
    assert.equal(tr.some((e) => e.type === 'user' && e.text === 'Please write tests'), true)
    assert.equal(tr.some((e) => e.type === 'planner' && e.thinking?.includes('Writing suite')), true)
    assert.equal(tr.some((e) => e.type === 'tool_call' && e.toolName === 'swarm_wait'), true)
    assert.equal(tr.some((e) => e.type === 'tool_result' && e.text === 'waited'), true)

    // Artifact resolution security tests
    const okArtifact = reader.readArtifactFile(workerId, 'diagram.png')
    assert.ok(okArtifact && okArtifact !== 'forbidden')
    assert.equal(okArtifact.mimeType, 'image/png')
    assert.equal(okArtifact.filename, 'diagram.png')

    assert.equal(reader.readArtifactFile(workerId, '../outside/secret.png'), 'forbidden')
    assert.equal(reader.readArtifactFile(workerId, '%2e%2e/outside/secret.png'), 'forbidden')
    assert.equal(reader.readArtifactFile(workerId, 'sub\\..\\secret.png'), 'forbidden')
    assert.equal(reader.readArtifactFile(workerId, '/etc/passwd'), 'forbidden')
    assert.equal(reader.readArtifactFile(workerId, 'escape-link.png'), 'forbidden')
    assert.equal(reader.readArtifactFile('../bad', 'diagram.png'), 'forbidden')

    // HTTP routes for workbench, transcript, and artifact
    let handler: ((req: any, res: any) => Promise<void>) | undefined
    const unregister = registerAgyWebRoutes({
      ctx: {
        webServer: {
          register(opts: any) {
            handler = opts.handler
            return () => {}
          },
        },
      } as any,
      config: {} as any,
      pool: { probeBinary: async () => ({ installed: false, path: null, version: null, versionWarning: null }), getCachedModels: () => [] } as any,
      defaultsTracker: { getDshDefault: () => null, getAgyDefault: () => null } as any,
      brainReader: reader,
    })

    const invoke = async (url: string) => {
      const req = Object.assign((async function* () {})(), { method: 'GET', url })
      let statusCode = 200
      let raw = Buffer.alloc(0)
      await handler!(req, {
        set statusCode(c: number) { statusCode = c },
        get statusCode() { return statusCode },
        setHeader() {},
        end(d: any = '') { raw = Buffer.isBuffer(d) ? d : Buffer.from(String(d)) },
      })
      return { status: statusCode, raw }
    }

    const wbRes = await invoke('/api/agy-acp/workbench?sessionId=dsh-wb-1')
    assert.equal(wbRes.status, 200)
    assert.equal(JSON.parse(wbRes.raw.toString('utf8')).swarmTitle, 'Phase 7 Swarm')

    const trRes = await invoke(`/api/agy-acp/workbench/transcript?convId=${workerId}`)
    assert.equal(trRes.status, 200)
    assert.equal(JSON.parse(trRes.raw.toString('utf8')).entries.length > 0, true)

    assert.equal((await invoke(`/api/agy-acp/workbench/artifact?convId=${workerId}&file=escape-link.png`)).status, 403)
    assert.equal((await invoke(`/api/agy-acp/workbench/artifact?convId=${workerId}&file=missing.png`)).status, 404)
    assert.equal((await invoke(`/api/agy-acp/workbench/artifact?convId=${workerId}&file=diagram.png`)).status, 200)

    unregister()
  })

  it('activates and disposes ./swarm subpath cleanly', () => {
    assert.equal(swarmName, 'agy-acp-swarm')
    const cleanups: Array<() => void> = []
    applySwarm({
      effect(fn: () => (() => void) | void) {
        const td = fn()
        if (typeof td === 'function') cleanups.push(td)
        return () => td?.()
      },
    } as any)
    assert.equal(isSwarmPluginEnabled(), true)
    assert.equal(getSubmodulesStatus().swarmPluginEnabled, true)

    for (const c of cleanups.splice(0).reverse()) c()
    assert.equal(isSwarmPluginEnabled(), false)
    assert.equal(getSubmodulesStatus().swarmPluginEnabled, false)
  })
})
