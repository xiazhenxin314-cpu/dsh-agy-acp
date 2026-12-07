/**
 * Snapshot cache invalidation driven by the extended swarm fingerprint: member
 * transcript appends and live-subagent conversation directory mutations must
 * bust the cache, while unchanged polls keep returning the same snapshot object.
 */
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { AgyBrainReader } from '../../lib/host/workbench/brain-reader.js'

const COORD = '11111111-2222-3333-4444-555555555555'
const MEMBER = '22222222-2222-3333-4444-555555555555'
const LIVE = '33333333-4444-5555-6666-777777777777'

function makeTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-swarm-snapcache-'))
  const swarmDir = join(root, COORD, '.system_generated', 'swarm')
  mkdirSync(swarmDir, { recursive: true })
  writeFileSync(join(swarmDir, 'members.json'), JSON.stringify({
    title: 'Cache Swarm',
    members: { worker1: { conversation_id: MEMBER, role: 'worker', wake_mode: 'mentions' } },
  }))
  const logDir = join(root, MEMBER, '.system_generated', 'logs')
  mkdirSync(logDir, { recursive: true })
  writeFileSync(join(logDir, 'transcript.jsonl'), JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'hello' }) + '\n')
  mkdirSync(join(root, LIVE, '.system_generated'), { recursive: true })
  return root
}

describe('snapshot cache: extended swarm fingerprint', () => {
  it('reuses the snapshot until a member transcript or subagent dir changes', async () => {
    const root = makeTree()
    try {
      const reader = new AgyBrainReader({ get: () => ({ acpSessionId: COORD }) }, [root])
      const s1 = await reader.getWorkbenchSnapshot('sess-1')
      const s2 = await reader.getWorkbenchSnapshot('sess-1')
      assert.equal(s1, s2, 'unchanged poll must return the identical object')
      assert.equal(s2.updatedAt, s1.updatedAt)
      assert.equal(s2.members[0]?.name, 'worker1')

      // Member transcript append -> new object, member stepCount changes.
      appendFileSync(join(root, MEMBER, '.system_generated', 'logs', 'transcript.jsonl'), JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'step two' }) + '\n')
      const s3 = await reader.getWorkbenchSnapshot('sess-1')
      assert.notEqual(s3, s2, 'member transcript append must bust the cache')
      assert.equal(s3.members[0]?.stepCount, 2)

      // Register a live subagent with a conversation, stabilize, then mutate its dir.
      reader.recordToolUpdate({
        dshSessionId: 'sess-1',
        acpSessionId: COORD,
        state: {
          acpToolCallId: 'tc-1', kind: 'tool', title: 'Live worker', name: 'invoke_subagent',
          status: 'in_progress', rawInput: { TypeName: 'live-worker' }, rawOutput: { conversationId: LIVE },
        },
        meta: {},
      })
      const s4 = await reader.getWorkbenchSnapshot('sess-1')
      const s5 = await reader.getWorkbenchSnapshot('sess-1')
      assert.equal(s4, s5, 'poll after registration must stabilize')
      const before = s5.subagents.find(sub => sub.conversationId === LIVE)
      assert.ok(before, 'live subagent must be listed')
      writeFileSync(join(root, LIVE, 'artifact.txt'), 'new artifact')
      const s6 = await reader.getWorkbenchSnapshot('sess-1')
      assert.notEqual(s6, s5, 'subagent conversation directory mutation must bust the cache')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('invalidates cached snapshot on live subagent dir mutation even without members.json', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-subagents-snapcache-'))
    try {
      // Coordinator dir exists without any .system_generated/swarm/members.json (pure subagents mode).
      mkdirSync(join(root, COORD, '.system_generated'), { recursive: true })
      mkdirSync(join(root, LIVE, '.system_generated'), { recursive: true })

      const reader = new AgyBrainReader({ get: () => ({ acpSessionId: COORD }) }, [root])
      reader.recordToolUpdate({
        dshSessionId: 'sess-pure',
        acpSessionId: COORD,
        state: {
          acpToolCallId: 'tc-pure-1', kind: 'tool', title: 'Pure subagent', name: 'invoke_subagent',
          status: 'in_progress', rawInput: { TypeName: 'researcher' }, rawOutput: { conversationId: LIVE },
        },
        meta: {},
      })
      const s1 = await reader.getWorkbenchSnapshot('sess-pure')
      const s2 = await reader.getWorkbenchSnapshot('sess-pure')
      assert.equal(s1, s2, 'unchanged poll must hit cache')

      // Mutate live subagent dir (new artifact) -> must bust cache despite absent members.json.
      writeFileSync(join(root, LIVE, 'report.md'), '# report')
      const bumped = new Date(Date.now() + 2000)
      utimesSync(join(root, LIVE), bumped, bumped)
      const s3 = await reader.getWorkbenchSnapshot('sess-pure')
      assert.notEqual(s3, s2, 'live subagent dir mutation must bust cache without members.json')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('isolates per-session cache invalidation: recordToolUpdate on s1 does not invalidate s2', async () => {
    const root = makeTree()
    try {
      const reader = new AgyBrainReader({ get: () => ({ acpSessionId: COORD }) }, [root])
      const s1Before = await reader.getWorkbenchSnapshot('sess-1')
      const s2Before = await reader.getWorkbenchSnapshot('sess-2')

      reader.recordToolUpdate({
        dshSessionId: 'sess-1',
        acpSessionId: COORD,
        state: {
          acpToolCallId: 'tc-iso-1', kind: 'tool', title: 'Scoped worker', name: 'invoke_subagent',
          status: 'in_progress', rawInput: { TypeName: 'scoped-worker' }, rawOutput: { conversationId: LIVE },
        },
        meta: {},
      })

      const s1After = await reader.getWorkbenchSnapshot('sess-1')
      const s2After = await reader.getWorkbenchSnapshot('sess-2')
      assert.notEqual(s1After, s1Before, 'recordToolUpdate(s1) must invalidate s1 snapshot cache')
      assert.equal(s2After, s2Before, 'recordToolUpdate(s1) must not invalidate s2 snapshot cache')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('coalesces concurrent getWorkbenchSnapshot calls for the same session via single-flight', async () => {
    const root = makeTree()
    try {
      const reader = new AgyBrainReader({ get: () => ({ acpSessionId: COORD }) }, [root])
      const [first, second] = await Promise.all([
        reader.getWorkbenchSnapshot('sess-sf'),
        reader.getWorkbenchSnapshot('sess-sf'),
      ])
      assert.equal(first, second, 'concurrent same-session polls must coalesce into the identical snapshot object')
      assert.equal(first.members[0]?.name, 'worker1')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
