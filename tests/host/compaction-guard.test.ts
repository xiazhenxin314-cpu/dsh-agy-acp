/** Truthfulness of the ACP prompt builder the v3 driver calls (no v2 adapter/bridge). */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildAcpPromptForTurn } from '../../lib/host/adapter/compaction-guard.js'

function msg(role: string, text: string) {
  return { role, content: [{ type: 'text', text }] }
}

function convo(...specs: Array<[string, string]>) {
  return specs.map(([role, text]) => msg(role, text))
}

const texts = (blocks: any[]) => blocks.map((block) => block.text)

describe('buildAcpPromptForTurn', () => {
  it('sends only the new user turn for an established ACP session', () => {
    const result = buildAcpPromptForTurn(convo(['user', 'u0'], ['assistant', 'a1'], ['user', 'u2'], ['assistant', 'a3'], ['user', 'u4']) as any, 4, false)
    assert.deepEqual(texts(result.blocks), ['u4'])
    assert.equal(result.nextSyncedCount, 5)
  })

  it('seeds a fresh session with one context prefix plus the latest user turn', () => {
    const result = buildAcpPromptForTurn(convo(['user', 'u0'], ['assistant', 'a1'], ['user', 'u2']) as any, 0, true)
    assert.deepEqual(result.blocks, [
      { type: 'text', text: '<session_context_sync>\nUser: u0\n\nAssistant: a1\n</session_context_sync>' },
      { type: 'text', text: 'u2' },
    ])
    assert.equal(result.nextSyncedCount, 3)
  })

  it('omits a trailing user block when the latest message is not from the user', () => {
    const result = buildAcpPromptForTurn(convo(['user', 'u0'], ['assistant', 'a1'], ['user', 'u2'], ['assistant', 'a3']) as any, 0, true)
    assert.deepEqual(texts(result.blocks), ['<session_context_sync>\nUser: u0\n\nAssistant: a1\n\nUser: u2\n</session_context_sync>'])
  })

  it('ignores system messages and counts only non-system messages as synced', () => {
    const result = buildAcpPromptForTurn([msg('system', 'SYS'), msg('user', 'u0')] as any, 0, true)
    assert.deepEqual(texts(result.blocks), ['u0'])
    assert.equal(result.nextSyncedCount, 1)
  })

  it('clamps an over-counted sync cursor back to the last user turn', () => {
    const result = buildAcpPromptForTurn(convo(['user', 'u0'], ['assistant', 'a1']) as any, 5, false)
    assert.deepEqual(texts(result.blocks), ['u0'])
    assert.equal(result.nextSyncedCount, 2)
  })

  it('renders attachments as inline text placeholders', () => {
    const result = buildAcpPromptForTurn(
      [{ role: 'user', content: [
        { type: 'image', attachment: { name: 'a.png', path: '/a.png' } },
        { type: 'file', attachment: { path: '/b.txt' } },
        { type: 'text', text: 'hi' },
      ] }] as any,
      0,
      false,
    )
    assert.deepEqual(texts(result.blocks), ['[Attached image: a.png (/a.png)]', '[Attached file: file (/b.txt)]', 'hi'])
  })

  it('CE-6: returns an empty block list instead of fabricating a "Continue." prompt', () => {
    const result = buildAcpPromptForTurn([msg('system', 'SYS')] as any, 0, false)
    assert.deepEqual(result.blocks, [])
    assert.equal(result.nextSyncedCount, 0)
  })

  it('CE-6: a conversation without any user message keeps blocks empty and synthesizes no text', () => {
    const result = buildAcpPromptForTurn(convo(['assistant', 'a1'], ['assistant', 'a3']) as any, 0, false)
    assert.deepEqual(result.blocks, [])
    assert.equal(result.nextSyncedCount, 2)
  })
})

describe('AGY history seeding after a DSH compaction', () => {
  const sourced = (role: string, text: string, kind: string) => ({
    role,
    content: [{ type: 'text', text }],
    source: { kind },
  })

  it('never forwards the plugin resume notice to AGY', () => {
    const result = buildAcpPromptForTurn([
      sourced('user', '后台子代理已返回 · 等待 1 分 20 秒', 'agy-acp/notice'),
      msg('assistant', 'a1'),
      msg('user', 'u2'),
    ] as any, 0, true)
    assert.deepEqual(result.blocks, [
      { type: 'text', text: '<session_context_sync>\nAssistant: a1\n</session_context_sync>' },
      { type: 'text', text: 'u2' },
      // The notice is not AGY input, so the sync cursor must not count it either.
    ])
    assert.equal(result.nextSyncedCount, 2)
  })

  it('forwards a DSH compaction checkpoint as established context', () => {
    const result = buildAcpPromptForTurn([
      sourced('user', 'This is an automatically generated checkpoint.<compacted-summary>SUMMARY</compacted-summary>', 'compact-checkpoint'),
      msg('user', 'u1'),
    ] as any, 0, true)
    assert.equal(result.blocks.length, 2)
    assert.match(String(result.blocks[0]!.text), /SUMMARY/u)

    assert.equal(result.blocks[1]!.text, 'u1')
  })
})
