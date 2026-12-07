import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { isWithinRoot, openBrainConversation } from '../../lib/host/workbench/brain-path.js'
import { createSnapshotReadBudget, isValidConvId } from '../../lib/host/workbench/brain-parsers.js'
import { readSwarmSnapshot } from '../../lib/host/workbench/brain-snapshot.js'
import { AgyBrainReader } from '../../lib/host/workbench/brain-reader.js'

describe('PBT: swarm workbench boundaries, CE-5, CE-7 & mtime cache', () => {
  it('P0-07 & CE-5: isWithinRoot rejects empty roots and isValidConvId rejects traversal', () => {
    assert.equal(isWithinRoot('', '/etc/passwd'), false)
    assert.equal(isWithinRoot('/tmp/root', ''), false)
    for (const bad of ['../etc', 'a/../b', 'v1/r/../leaf', 'id\0x', 'id\\x', 'id%2fx']) {
      assert.equal(isValidConvId(bad), false)
    }
  })

  it('CE-7: truncated plan.json reports degraded=true', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarm-ce7-'))
    try {
      const cid = '22222222-2222-3333-4444-555555555555'
      const sdir = join(root, cid, '.system_generated', 'swarm')
      mkdirSync(sdir, { recursive: true })
      const bigPlan = { title: 'Big', tasks: Array.from({ length: 3000 }, (_, i) => ({ id: `t${i}`, title: 'z'.repeat(80), status: 'pending' })) }
      writeFileSync(join(sdir, 'plan.json'), JSON.stringify(bigPlan))
      const ctx = await openBrainConversation([root], cid)
      const snap = await readSwarmSnapshot(ctx, createSnapshotReadBudget(), (id) => openBrainConversation([root], id))
      assert.equal(snap.degraded, true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('Perf: AgyBrainReader caches unchanged swarm snapshots and invalidates on disk write', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarm-cache-'))
    try {
      const cid = '11111111-2222-3333-4444-555555555555'
      const sdir = join(root, cid, '.system_generated', 'swarm')
      mkdirSync(sdir, { recursive: true })
      writeFileSync(join(sdir, 'members.json'), JSON.stringify({ title: 'S1', members: {} }))
      const reader = new AgyBrainReader({ get: () => ({ acpSessionId: cid }) }, [root])
      const s1 = await reader.getWorkbenchSnapshot('sess-1')
      const s2 = await reader.getWorkbenchSnapshot('sess-1')
      assert.equal(s1, s2, 'unchanged poll must hit mtime cache')
      writeFileSync(join(sdir, 'members.json'), JSON.stringify({ title: 'S2-updated', members: {} }))
      const s3 = await reader.getWorkbenchSnapshot('sess-1')
      assert.notEqual(s3, s2, 'disk mutation must bust mtime cache')
      assert.equal(s3.swarmTitle, 'S2-updated')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('CE-7: plan.json at the exact 256 KiB limit parses; one byte over degrades', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarm-ce7-exact-'))
    try {
      const cid = '44444444-4444-4444-4444-555555555555'
      const sdir = join(root, cid, '.system_generated', 'swarm')
      mkdirSync(sdir, { recursive: true })
      const planPath = join(sdir, 'plan.json')
      const planOf = (notesLen: number) => ({ goal: 'Exact size', tasks: [{ id: 't1', title: 'T', status: 'pending' }], notes: 'x'.repeat(notesLen) })
      // Every padding character is one ASCII byte: derive the length in one step.
      const skeletonBytes = Buffer.byteLength(JSON.stringify(planOf(0)))
      const notesLen = 256 * 1024 - skeletonBytes
      writeFileSync(planPath, JSON.stringify(planOf(notesLen)))
      assert.equal(statSync(planPath).size, 256 * 1024, 'plan.json must be exactly 256 KiB')
      const ctx = await openBrainConversation([root], cid)
      const snap = await readSwarmSnapshot(ctx, createSnapshotReadBudget(), (id) => openBrainConversation([root], id))
      assert.equal(snap.degraded, false)
      assert.ok(snap.plan !== null, 'an exact-limit plan must still parse')

      writeFileSync(planPath, JSON.stringify(planOf(notesLen)) + ' ')
      assert.equal(statSync(planPath).size, 256 * 1024 + 1)
      const over = await readSwarmSnapshot(ctx, createSnapshotReadBudget(), (id) => openBrainConversation([root], id))
      assert.equal(over.degraded, true)
      assert.equal(over.plan, null)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('CE-7: board.jsonl at the exact 2 MiB limit stays healthy; over degrades but keeps complete tail lines', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarm-ce7-board-'))
    try {
      const cid = '55555555-5555-5555-5555-555555555555'
      const sdir = join(root, cid, '.system_generated', 'swarm')
      mkdirSync(sdir, { recursive: true })
      const boardPath = join(sdir, 'board.jsonl')
      const LIMIT = 2 * 1024 * 1024
      const msg = (seq: number, text: string) => JSON.stringify({ seq, agent: 'coordinator', text, time: 1 }) + '\n'
      const lines: string[] = [msg(1, 'hello'), msg(2, 'world')]
      const padLen = LIMIT - lines.join('').length - msg(999, '').length
      assert.ok(padLen >= 0, 'padding must be non-negative')
      lines.push(msg(999, 'y'.repeat(padLen)))
      writeFileSync(boardPath, lines.join(''))
      assert.equal(statSync(boardPath).size, LIMIT, 'board.jsonl must be exactly 2 MiB')
      const ctx = await openBrainConversation([root], cid)
      const snap = await readSwarmSnapshot(ctx, createSnapshotReadBudget(), (id) => openBrainConversation([root], id))
      assert.notEqual(snap.degraded, true)

      writeFileSync(boardPath, lines.join('') + ' ')
      assert.equal(statSync(boardPath).size, LIMIT + 1)
      const over = await readSwarmSnapshot(ctx, createSnapshotReadBudget(), (id) => openBrainConversation([root], id))
      assert.equal(over.degraded, true)
      assert.ok(over.board.some(row => row.seq === 999), 'the final complete line must survive truncation')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
