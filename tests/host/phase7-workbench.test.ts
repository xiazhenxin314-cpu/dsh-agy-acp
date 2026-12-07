import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { AcpSessionStore } from '../../lib/host/acp/session-store.js'
import { buildPresentationMeta, createToolState } from '../../lib/host/acp/tool-mapper.js'
import { registerAgyWebRoutes } from '../../lib/host/routes/api.js'
import { getSubmodulesStatus, isSwarmPluginEnabled } from '../../lib/host/submodules/registry.js'
import { apply as applySwarm, name as swarmName } from '../../lib/host/swarm.js'
import { AgyBrainReader } from '../../lib/host/workbench/brain-reader.js'

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

describe('Module 3: Subagents, Artifacts, BrainReader traversal security, and ./swarm subpath', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('maps ACP tool state to presentation meta: toolName, image savedPath, and resource links', () => {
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

    // Presentation meta is a pure mapping over the ACP tool state. The v2 proxy
    // surface that saved image attachments and appended `deliverables/presented`
    // is gone (Stage 5): deliverables are recorded by the DSH pipeline, the
    // plugin records none itself, so a repeat mapping must be identical.
    assert.deepEqual(buildPresentationMeta(state), meta)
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

    const snap = await reader.getWorkbenchSnapshot('dsh-wb-1')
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

    const tr = await reader.getTranscript(workerId)
    assert.equal(tr.some((e) => e.type === 'user' && e.text === 'Please write tests'), true)
    assert.equal(tr.some((e) => e.type === 'planner' && e.thinking?.includes('Writing suite')), true)
    assert.equal(tr.some((e) => e.type === 'tool_call' && e.toolName === 'swarm_wait'), true)
    assert.equal(tr.some((e) => e.type === 'tool_result' && e.text === 'waited'), true)

    // Artifact resolution security tests
    const okArtifact = await reader.readArtifactFile(workerId, 'diagram.png')
    assert.ok(okArtifact && okArtifact !== 'forbidden')
    assert.equal(okArtifact.mimeType, 'image/png')
    assert.equal(okArtifact.filename, 'diagram.png')

    assert.equal(await reader.readArtifactFile(workerId, '../outside/secret.png'), 'forbidden')
    assert.equal(await reader.readArtifactFile(workerId, '%2e%2e/outside/secret.png'), 'forbidden')
    assert.equal(await reader.readArtifactFile(workerId, 'sub\\..\\secret.png'), 'forbidden')
    assert.equal(await reader.readArtifactFile(workerId, '/etc/passwd'), 'forbidden')
    assert.equal(await reader.readArtifactFile(workerId, 'escape-link.png'), 'forbidden')
    assert.equal(await reader.readArtifactFile('../bad', 'diagram.png'), 'forbidden')

    // HTTP routes for workbench, transcript, and artifact
    let handler: ((req: any, res: any, peer?: unknown) => Promise<void>) | undefined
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
      authorizeSession: async () => true,
    })

    const owner = { principal: { kind: 'owner' } }
    const invoke = async (url: string, peer: unknown = owner) => {
      const req = Object.assign((async function* () {})(), { method: 'GET', url })
      let statusCode = 200
      let raw = Buffer.alloc(0)
      await handler!(req, {
        set statusCode(c: number) { statusCode = c },
        get statusCode() { return statusCode },
        setHeader() {},
        end(d: any = '') { raw = Buffer.isBuffer(d) ? d : Buffer.from(String(d)) },
      }, peer)
      return { status: statusCode, raw }
    }

    // Every plugin route admits only the local owner Peer: no Peer and a
    // non-owner Principal are both 403, before any session work happens.
    assert.equal((await invoke('/api/agy-acp/workbench?sessionId=dsh-wb-1', null)).status, 403)
    assert.equal((await invoke('/api/agy-acp/workbench?sessionId=dsh-wb-1', { principal: { kind: 'viewer' } })).status, 403)

    const wbRes = await invoke('/api/agy-acp/workbench?sessionId=dsh-wb-1')
    assert.equal(wbRes.status, 200)
    assert.equal(JSON.parse(wbRes.raw.toString('utf8')).swarmTitle, 'Phase 7 Swarm')

    // Transcript and artifact reads require the owning sessionId plus a
    // conversation bound to it; a missing sessionId is a 400.
    assert.equal((await invoke(`/api/agy-acp/workbench/transcript?convId=${workerId}`)).status, 400)
    const foreignConvId = '33333333-3333-4333-8333-333333333333'
    assert.equal((await invoke(`/api/agy-acp/workbench/transcript?sessionId=dsh-wb-1&convId=${foreignConvId}`)).status, 403)
    const trRes = await invoke(`/api/agy-acp/workbench/transcript?sessionId=dsh-wb-1&convId=${workerId}`)
    assert.equal(trRes.status, 200)
    assert.equal(JSON.parse(trRes.raw.toString('utf8')).entries.length > 0, true)

    const artifact = (file: string, sessionId = `sessionId=dsh-wb-1&`) =>
      `/api/agy-acp/workbench/artifact?${sessionId}convId=${workerId}&file=${file}`
    assert.equal((await invoke(artifact('escape-link.png', ''))).status, 400)
    assert.equal((await invoke(artifact('escape-link.png'))).status, 403)
    assert.equal((await invoke(artifact('missing.png'))).status, 404)
    assert.equal((await invoke(artifact('diagram.png'))).status, 200)

    unregister()
  })

  it('bounds a roster above the member cap and reports how many members were omitted', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'agy-brain-cap-'))
    tempDirs.push(tmp)

    const brainRoot = join(tmp, 'brain')
    const coordId = '44444444-4444-4444-8444-444444444444'
    const coordDir = join(brainRoot, coordId)
    mkdirSync(join(coordDir, '.system_generated', 'swarm'), { recursive: true })
    const members: Record<string, unknown> = {}
    for (let i = 0; i < 80; i += 1) {
      members[`worker-${String(i).padStart(2, '0')}`] = { role: 'worker', wake_mode: 'mentions', conversation_id: null }
    }
    writeFileSync(
      join(coordDir, '.system_generated', 'swarm', 'members.json'),
      JSON.stringify({ title: 'Big Swarm', members }),
    )

    const sessionStore = new AcpSessionStore({ logger: { warn() {} } } as any)
    await sessionStore.set('dsh-cap-1', {
      acpSessionId: coordId,
      cwd: tmp,
      syncedMessageCount: 0,
      lastSurfaceReplaceGeneration: 0,
    })
    const reader = new AgyBrainReader(sessionStore, [brainRoot])

    const snap = await reader.getWorkbenchSnapshot('dsh-cap-1')
    // 80 < 1000 members: one 3 s poll describes at most 64 of them and says so.
    assert.equal(snap.members.length, 64)
    assert.equal(snap.omittedMembers, 16)
    assert.equal(snap.members.every((m) => m.conversationId === null), true)
    // No coordinator here, so insertion order decides: worker-00 leads the cap.
    assert.equal(snap.members[0]?.name, 'worker-00')
    assert.equal(snap.mode, 'swarm')
  })

  it('stops one artifact scan at 32 entries even when the directory holds 200 files', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'agy-brain-scan-'))
    tempDirs.push(tmp)

    const brainRoot = join(tmp, 'brain')
    const convId = '55555555-5555-4555-8555-555555555555'
    const convDir = join(brainRoot, convId)
    mkdirSync(join(convDir, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(
      join(convDir, '.system_generated', 'logs', 'transcript.jsonl'),
      JSON.stringify({ type: 'USER_INPUT', content: 'hello', timestamp: 1 }) + '\n',
    )
    for (let i = 0; i < 200; i += 1) {
      writeFileSync(join(convDir, `img-${String(i).padStart(3, '0')}.png`), Buffer.from(TINY_PNG_BASE64, 'base64'))
    }

    const sessionStore = new AcpSessionStore({ logger: { warn() {} } } as any)
    const reader = new AgyBrainReader(sessionStore, [brainRoot])
    const entries = await reader.getTranscript(convId)
    assert.equal(entries.length, 1)
    // Transcript attachments honor the same cap as the disk scan.
    assert.equal(entries[0]?.artifacts?.length, 32)
  })

  it('reports a degraded snapshot with unknown member states once the transcript budget is spent', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'agy-brain-budget-'))
    tempDirs.push(tmp)

    const brainRoot = join(tmp, 'brain')
    const coordId = '66666666-6666-4666-8666-666666666666'
    const coordDir = join(brainRoot, coordId)
    mkdirSync(join(coordDir, '.system_generated', 'swarm'), { recursive: true })
    const bigLine = JSON.stringify({ type: 'GENERIC', status: 'DONE', output: 'x'.repeat(400) })
    // A read member ends on a planner turn: an observed 'working', not a wake-mode guess.
    const lastLine = JSON.stringify({
      type: 'PLANNER_RESPONSE', thinking: 'Working the task', tool_calls: [{ id: 'tc1', name: 'read_board' }], status: 'DONE',
    })
    const transcript = Array.from({ length: 899 }, () => bigLine).join('\n') + '\n' + lastLine + '\n'
    assert.ok(Buffer.byteLength(transcript) > 256 * 1024, 'each transcript must exceed one member tail')
    const members: Record<string, unknown> = {}
    for (let i = 0; i < 12; i += 1) {
      const workerId = `77777777-7777-4777-8777-${String(i).padStart(12, '0')}`
      mkdirSync(join(brainRoot, workerId, '.system_generated', 'logs'), { recursive: true })
      writeFileSync(join(brainRoot, workerId, '.system_generated', 'logs', 'transcript.jsonl'), transcript)
      members[`worker-${i}`] = { role: 'worker', wake_mode: 'mentions', conversation_id: workerId }
    }
    writeFileSync(
      join(coordDir, '.system_generated', 'swarm', 'members.json'),
      JSON.stringify({ title: 'Budget Swarm', members }),
    )

    const sessionStore = new AcpSessionStore({ logger: { warn() {} } } as any)
    await sessionStore.set('dsh-budget-1', {
      acpSessionId: coordId,
      cwd: tmp,
      syncedMessageCount: 0,
      lastSurfaceReplaceGeneration: 0,
    })
    const reader = new AgyBrainReader(sessionStore, [brainRoot])
    const snap = await reader.getWorkbenchSnapshot('dsh-budget-1')
    // 12 x 256 KB exceeds the 2 MB pass budget: the snapshot says so instead of lying.
    assert.equal(snap.members.length, 12)
    assert.equal(snap.degraded, true)
    assert.equal(snap.members.filter((m) => m.state === 'working').length > 0, true, 'a read member keeps its observed state')
    const unread = snap.members.filter((m) => m.stepCount === undefined)
    assert.ok(unread.length > 0, 'budget-denied members carry no invented summary')
    // A member whose transcript was never read reports no guessed state: its
    // wake_mode says when it may run, never that it is waiting right now.
    assert.equal(unread.every((m) => m.state === 'unknown'), true)
    assert.equal(unread.every((m) => m.wakeMode === 'mentions'), true)
  })

  it('keeps a member allowance when the board fills its own cap', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'agy-brain-boardbudget-'))
    tempDirs.push(tmp)

    const brainRoot = join(tmp, 'brain')
    const coordId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const workerId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    const coordDir = join(brainRoot, coordId)
    mkdirSync(join(coordDir, '.system_generated', 'swarm'), { recursive: true })
    mkdirSync(join(brainRoot, workerId, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(
      join(brainRoot, workerId, '.system_generated', 'logs', 'transcript.jsonl'),
      JSON.stringify({ type: 'PLANNER_RESPONSE', thinking: 'Working the task', tool_calls: [{ id: 'tc1', name: 'read_board' }], status: 'DONE' }) + '\n',
    )
    // A board at its own 2 MB cap is charged to the board allowance and can never
    // consume the budget kept for member transcripts.
    writeFileSync(
      join(coordDir, '.system_generated', 'swarm', 'board.jsonl'),
      [
        JSON.stringify({ seq: 1, agent: 'coordinator', text: 'z'.repeat(2 * 1024 * 1024), time: 1 }),
        JSON.stringify({ seq: 2, agent: 'coordinator', text: 'tail row', time: 2 }),
      ].join('\n') + '\n',
    )
    writeFileSync(
      join(coordDir, '.system_generated', 'swarm', 'members.json'),
      JSON.stringify({
        title: 'Board Budget',
        members: { 'worker-a': { role: 'worker', wake_mode: 'mentions', conversation_id: workerId } },
      }),
    )

    const sessionStore = new AcpSessionStore({ logger: { warn() {} } } as any)
    await sessionStore.set('dsh-boardbudget-1', {
      acpSessionId: coordId,
      cwd: tmp,
      syncedMessageCount: 0,
      lastSurfaceReplaceGeneration: 0,
    })
    const reader = new AgyBrainReader(sessionStore, [brainRoot])
    const snap = await reader.getWorkbenchSnapshot('dsh-boardbudget-1')

    // The last board row survives the bounded tail read; the torn first row does not.
    assert.equal(snap.board.length, 1)
    assert.equal(snap.board[0]?.text, 'tail row')
    assert.equal(snap.members.length, 1)
    assert.notEqual(snap.members[0]?.stepCount, undefined)
    assert.equal(snap.members[0]?.state, 'working')
    // CE-7: a board cut at its own cap is a truncated read, so the snapshot must say
    // it is degraded even though the member pass still got its full allowance.
    assert.equal(snap.degraded, true)
  })

  it('arms the member clock when the member pass begins, not when the snapshot opens', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'agy-brain-clock-'))
    tempDirs.push(tmp)

    const brainRoot = join(tmp, 'brain')
    const coordId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    const workerId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
    const coordDir = join(brainRoot, coordId)
    mkdirSync(join(coordDir, '.system_generated', 'swarm'), { recursive: true })
    mkdirSync(join(brainRoot, workerId, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(join(coordDir, '.system_generated', 'swarm', 'plan.json'), JSON.stringify({ goal: 'Clock goal' }))
    writeFileSync(
      join(coordDir, '.system_generated', 'swarm', 'board.jsonl'),
      JSON.stringify({ seq: 1, agent: 'coordinator', text: 'go', time: 1 }) + '\n',
    )
    writeFileSync(
      join(coordDir, '.system_generated', 'swarm', 'members.json'),
      JSON.stringify({ title: 'Clock Swarm', members: { 'worker-a': { role: 'worker', wake_mode: 'mentions', conversation_id: workerId } } }),
    )
    writeFileSync(
      join(brainRoot, workerId, '.system_generated', 'logs', 'transcript.jsonl'),
      JSON.stringify({
        type: 'PLANNER_RESPONSE', thinking: 'Working the task', tool_calls: [{ id: 'tc1', name: 'read_board' }], status: 'DONE',
      }) + '\n',
    )

    const sessionStore = new AcpSessionStore({ logger: { warn() {} } } as any)
    await sessionStore.set('dsh-clock-1', {
      acpSessionId: coordId,
      cwd: tmp,
      syncedMessageCount: 0,
      lastSurfaceReplaceGeneration: 0,
    })
    const reader = new AgyBrainReader(sessionStore, [brainRoot])

    // A plan + board read that burned a full minute of wall clock before the member
    // pass began. The member clock must start with that pass, or every member would
    // report 'unknown' just because the plan/board read was slow.
    const realNow = Date.now
    const baseNow = realNow()
    let calls = 0
    Date.now = () => baseNow + (calls++ === 0 ? 0 : 60_000)
    let snap: Awaited<ReturnType<AgyBrainReader['getWorkbenchSnapshot']>> | undefined
    try {
      snap = await reader.getWorkbenchSnapshot('dsh-clock-1')
    } finally {
      Date.now = realNow
    }

    assert.ok(snap)
    assert.equal(snap.plan?.goal, 'Clock goal')
    assert.equal(snap.board.length, 1)
    assert.equal(snap.members.length, 1)
    assert.notEqual(snap.members[0]?.stepCount, undefined)
    assert.equal(snap.members[0]?.state, 'working')
    assert.notEqual(snap.degraded, true)
  })

  it('keeps a coordinator that sits beyond the member cap by ranking the roster first', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'agy-brain-rank-'))
    tempDirs.push(tmp)

    const brainRoot = join(tmp, 'brain')
    const coordId = '88888888-8888-4888-8888-888888888888'
    const coordDir = join(brainRoot, coordId)
    mkdirSync(join(coordDir, '.system_generated', 'swarm'), { recursive: true })
    const members: Record<string, unknown> = {}
    for (let i = 0; i < 80; i += 1) {
      members[`worker-${String(i).padStart(2, '0')}`] = { role: 'worker', wake_mode: 'mentions' }
    }
    // Last in insertion order and past the cap: ranking, never listing order, keeps it.
    members.coordinator = { role: 'coordinator', conversation_id: coordId, wake_mode: null }
    writeFileSync(
      join(coordDir, '.system_generated', 'swarm', 'members.json'),
      JSON.stringify({ title: 'Ranked Swarm', members }),
    )

    const sessionStore = new AcpSessionStore({ logger: { warn() {} } } as any)
    await sessionStore.set('dsh-rank-1', {
      acpSessionId: coordId,
      cwd: tmp,
      syncedMessageCount: 0,
      lastSurfaceReplaceGeneration: 0,
    })
    const reader = new AgyBrainReader(sessionStore, [brainRoot])
    const snap = await reader.getWorkbenchSnapshot('dsh-rank-1')

    assert.equal(snap.members.length, 64)
    assert.equal(snap.omittedMembers, 17)
    assert.equal(snap.members[0]?.name, 'coordinator')
    assert.equal(snap.members[0]?.role, 'coordinator')
    assert.equal(snap.members[0]?.conversationId, coordId)
    // Ranking moves only the coordinator: everyone else keeps members.json insertion
    // order, so the cap keeps worker-00..worker-62 instead of a name-sorted subset.
    assert.deepEqual(
      snap.members.slice(1).map((m) => m.name),
      Array.from({ length: 63 }, (_, i) => `worker-${String(i).padStart(2, '0')}`),
    )
    assert.equal(snap.mode, 'swarm')
  })

  it('caps live subagent directory scans per snapshot and says the pass degraded', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'agy-brain-live-'))
    tempDirs.push(tmp)

    const brainRoot = join(tmp, 'brain')
    const sessionStore = new AcpSessionStore({ logger: { warn() {} } } as any)
    const reader = new AgyBrainReader(sessionStore, [brainRoot])
    for (let i = 0; i < 40; i += 1) {
      const convId = `99999999-9999-4999-8999-${String(i).padStart(12, '0')}`
      const convDir = join(brainRoot, convId)
      mkdirSync(convDir, { recursive: true })
      writeFileSync(join(convDir, `shot-${i}.png`), Buffer.from(TINY_PNG_BASE64, 'base64'))
      reader.recordToolUpdate({
        dshSessionId: 'dsh-live-1',
        acpSessionId: convId,
        state: {
          acpToolCallId: `sub-call-${i}`,
          kind: 'other',
          title: `Delegate ${i}`,
          name: 'invoke_subagent',
          status: 'in_progress',
          content: [],
          locations: [],
          rawInput: { SubagentType: 'worker' },
          rawOutput: { conversationId: convId },
        },
        meta: { title: `Delegate ${i}`, status: 'in_progress', kind: 'other', toolName: 'invoke_subagent' },
      })
    }

    const snap = await reader.getWorkbenchSnapshot('dsh-live-1')
    assert.equal(snap.subagents.length, 40)
    // 40 live conversations, at most 16 directory scans per snapshot: the other
    // 24 keep their item and are reported as a degraded pass instead of walked.
    assert.equal(snap.subagents.filter((sub) => (sub.artifacts?.length ?? 0) > 0).length, 16)
    assert.equal(snap.degraded, true)
    assert.equal(snap.mode, 'subagents')
  })

  it('keeps the newest artifacts when one scan meets the 32-entry cap', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'agy-brain-newest-'))
    tempDirs.push(tmp)

    const brainRoot = join(tmp, 'brain')
    const convId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const convDir = join(brainRoot, convId)
    mkdirSync(join(convDir, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(
      join(convDir, '.system_generated', 'logs', 'transcript.jsonl'),
      JSON.stringify({ type: 'USER_INPUT', content: 'hello', timestamp: 1 }) + '\n',
    )
    for (let i = 0; i < 200; i += 1) {
      const file = join(convDir, `img-${String(i).padStart(3, '0')}.png`)
      writeFileSync(file, Buffer.from(TINY_PNG_BASE64, 'base64'))
      // Distinct mtimes so age, not the listing order, decides what survives.
      utimesSync(file, 1_700_000_000 + i, 1_700_000_000 + i)
    }

    const reader = new AgyBrainReader(new AcpSessionStore({ logger: { warn() {} } } as any), [brainRoot])
    const artifacts = (await reader.getTranscript(convId))[0]?.artifacts ?? []
    assert.equal(artifacts.length, 32)
    assert.deepEqual(
      artifacts.map((item) => item.name),
      Array.from({ length: 32 }, (_, i) => `img-${String(199 - i).padStart(3, '0')}.png`),
    )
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
