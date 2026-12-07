/** P0-07 boundary tests: conversation ownership and confined brain paths (synthetic fixtures only). */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { openBrainConversation, readConversationBytes } from '../../lib/host/workbench/brain-path.js'
import { AgyBrainReader } from '../../lib/host/workbench/brain-reader.js'

const ROOT_CONV = '11111111-1111-4111-8111-111111111111'
const CHILD_CONV = '22222222-2222-4222-8222-222222222222'
const MEMBER_CONV = '33333333-3333-4333-8333-333333333333'
const OTHER_CONV = '44444444-4444-4444-8444-444444444444'
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

interface Fixture {
  readonly tmp: string
  readonly brainRoot: string
  readonly reader: AgyBrainReader
}

function fakeStore(map: Record<string, string>) {
  return {
    get: (id: string) => {
      const acpSessionId = map[id]
      if (!acpSessionId) return undefined
      return { acpSessionId, cwd: '/', syncedMessageCount: 0, lastSurfaceReplaceGeneration: 0 }
    },
  }
}

describe('P0-07 brain boundary', () => {
  const temps: string[] = []

  afterEach(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  const fixture = (): Fixture => {
    const tmp = mkdtempSync(join(tmpdir(), 'agy-brain-boundary-'))
    temps.push(tmp)
    const brainRoot = join(tmp, 'brain')
    for (const convId of [ROOT_CONV, CHILD_CONV, MEMBER_CONV, OTHER_CONV]) {
      mkdirSync(join(brainRoot, convId), { recursive: true })
    }
    const reader = new AgyBrainReader(fakeStore({ 'sess-a': ROOT_CONV, 'sess-b': OTHER_CONV }) as never, [brainRoot])
    return { tmp, brainRoot, reader }
  }

  it('owns only the mapped root, its live child, and its roster members', async () => {
    const { brainRoot, reader } = fixture()
    assert.equal(await reader.ownsConversation('sess-a', ROOT_CONV), true)
    assert.equal(await reader.ownsConversation('sess-a', OTHER_CONV), false)
    assert.equal(await reader.ownsConversation('sess-b', ROOT_CONV), false)
    assert.equal(await reader.ownsConversation('sess-not-mapped', ROOT_CONV), false)
    assert.equal(await reader.ownsConversation('sess-a', ''), false)
    assert.equal(await reader.ownsConversation('sess-a', '../outside'), false)

    reader.recordToolUpdate({
      dshSessionId: 'sess-a',
      acpSessionId: ROOT_CONV,
      state: {
        acpToolCallId: 'call-1',
        kind: 'other',
        title: 'delegate',
        name: 'invoke_subagent',
        status: 'completed',
        content: [],
        locations: [],
        rawInput: { SubagentType: 'worker', Task: 'do work' },
        rawOutput: { conversationId: CHILD_CONV },
      },
      meta: { title: 'delegate', status: 'completed', kind: 'other', toolName: 'invoke_subagent' },
    } as never)
    assert.equal(await reader.ownsConversation('sess-a', CHILD_CONV), true)
    assert.equal(await reader.ownsConversation('sess-b', CHILD_CONV), false)

    const swarmDir = join(brainRoot, ROOT_CONV, '.system_generated', 'swarm')
    mkdirSync(swarmDir, { recursive: true })
    writeFileSync(join(swarmDir, 'members.json'), JSON.stringify({
      title: 'boundary swarm',
      members: { worker: { conversation_id: MEMBER_CONV } },
    }))
    assert.equal(await reader.ownsConversation('sess-a', MEMBER_CONV), true)
    assert.equal(await reader.ownsConversation('sess-b', MEMBER_CONV), false)
  })

  it('serves confined artifacts and refuses links, svg, and escaped subtrees', async () => {
    const { tmp, brainRoot, reader } = fixture()
    const convDir = join(brainRoot, ROOT_CONV)
    writeFileSync(join(convDir, 'diagram.png'), PNG)
    writeFileSync(join(convDir, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    const outsideDir = join(tmp, 'outside')
    mkdirSync(outsideDir, { recursive: true })
    writeFileSync(join(outsideDir, 'secret.png'), PNG)
    symlinkSync(join(outsideDir, 'secret.png'), join(convDir, 'escape.png'))

    const ok = await reader.readArtifactFile(ROOT_CONV, 'diagram.png')
    assert.ok(ok && ok !== 'forbidden')
    assert.equal(ok.mimeType, 'image/png')
    assert.equal(await reader.readArtifactFile(ROOT_CONV, 'escape.png'), 'forbidden')
    assert.equal(await reader.readArtifactFile(ROOT_CONV, 'logo.svg'), 'forbidden')
    assert.equal(await reader.readArtifactFile(ROOT_CONV, '../outside/secret.png'), 'forbidden')
    assert.equal(await reader.readArtifactFile('../bad', 'diagram.png'), 'forbidden')
    assert.equal(await reader.readArtifactFile(OTHER_CONV, 'diagram.png'), null)

    const logsDir = join(convDir, '.system_generated', 'logs')
    mkdirSync(logsDir, { recursive: true })
    writeFileSync(join(logsDir, 'transcript.jsonl'), JSON.stringify({ type: 'USER_INPUT', content: 'hello' }) + '\n')
    const entries = await reader.getTranscript(ROOT_CONV)
    assert.equal(entries.some((e) => e.type === 'user' && e.text === 'hello'), true)
    const artifacts = entries[entries.length - 1]?.artifacts ?? []
    assert.deepEqual(artifacts.map((a) => a.name).sort(), ['diagram.png'])

    // A symlinked .system_generated subtree must not be followed for logs or swarm data.
    mkdirSync(join(outsideDir, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(
      join(outsideDir, '.system_generated', 'logs', 'transcript.jsonl'),
      JSON.stringify({ type: 'USER_INPUT', content: 'leak' }) + '\n',
    )
    symlinkSync(join(outsideDir, '.system_generated'), join(brainRoot, OTHER_CONV, '.system_generated'))
    assert.deepEqual(await reader.getTranscript(OTHER_CONV), [])

    // A transcript larger than the tail window is still tailed, not refused.
    const filler = Array.from({ length: 60000 }, (_, i) => JSON.stringify({ type: 'GENERIC', output: 'row' + i }))
    writeFileSync(
      join(logsDir, 'transcript.jsonl'),
      filler.join('\n') + '\n' + JSON.stringify({ type: 'USER_INPUT', content: 'tail-visible' }) + '\n',
    )
    assert.equal((await reader.getTranscript(ROOT_CONV)).some((e) => e.text === 'tail-visible'), true)
  })
  it('fails closed when the conversation directory is swapped after open', async () => {
    // Benign race fixture: rename the checked directory and put a fresh one in its place.
    const swapped = fixture()
    const convDir = join(swapped.brainRoot, ROOT_CONV)
    writeFileSync(join(convDir, 'diagram.png'), PNG)
    const ctxBeforeSwap = await openBrainConversation([swapped.brainRoot], ROOT_CONV)
    assert.ok(ctxBeforeSwap)
    renameSync(convDir, join(swapped.tmp, 'moved-conv'))
    mkdirSync(convDir)
    writeFileSync(join(convDir, 'diagram.png'), Buffer.from('not the checked image'))
    assert.equal((await readConversationBytes(ctxBeforeSwap, 'diagram.png', 1024)).kind, 'forbidden')

    // Same inode behind a fresh symlink: the path checks pass, the descriptor target does not.
    const aliased = fixture()
    const aliasedDir = join(aliased.brainRoot, ROOT_CONV)
    writeFileSync(join(aliasedDir, 'diagram.png'), PNG)
    const ctxBeforeAlias = await openBrainConversation([aliased.brainRoot], ROOT_CONV)
    assert.ok(ctxBeforeAlias)
    const movedDir = join(aliased.tmp, 'aliased-conv')
    renameSync(aliasedDir, movedDir)
    symlinkSync(movedDir, aliasedDir)
    assert.equal((await readConversationBytes(ctxBeforeAlias, 'diagram.png', 1024)).kind, 'forbidden')
  })
})