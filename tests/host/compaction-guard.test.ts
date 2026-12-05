import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildAcpPromptForTurn, buildAuxiliaryPrompt } from '../../lib/host/adapter/compaction-guard.js'
import { AgyAcpLlmAdapter } from '../../lib/host/adapter/llm-adapter.js'
import { TurnBridgeManager } from '../../lib/host/acp/turn-bridge.js'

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

  it('falls back to a continue prompt when nothing renderable remains', () => {
    const result = buildAcpPromptForTurn([msg('system', 'SYS')] as any, 0, false)
    assert.deepEqual(texts(result.blocks), ['Continue.'])
    assert.equal(result.nextSyncedCount, 0)
  })
})

describe('buildAuxiliaryPrompt', () => {
  it('flattens system, user and assistant roles for auxiliary calls', () => {
    const blocks = buildAuxiliaryPrompt({
      system: 'SYS',
      messages: convo(['system', 'extra'], ['user', 'u0'], ['assistant', 'a1']) as any,
    })
    assert.deepEqual(blocks, [{ type: 'text', text: 'System:\nSYS\n\nSystem:\nextra\n\nUser:\nu0\n\nAssistant:\na1' }])
  })

  it('falls back to a summarize instruction when there is nothing to flatten', () => {
    assert.deepEqual(buildAuxiliaryPrompt({ messages: [] }), [{ type: 'text', text: 'Summarize concisely.' }])
  })
})

const SESSION_ID = 's1'

function harness(options: { saved?: Record<string, any>; replaceGeneration?: number; cwd?: string; loadThrows?: boolean } = {}) {
  const calls: any[][] = []
  const link = {
    capabilities: { loadSession: true },
    catalog: { modelOptionId: 'model', thoughtOptionId: 'thought_level' },
    async loadSession(acpSessionId: string) {
      calls.push(['loadSession', acpSessionId])
      if (options.loadThrows) throw new Error('link lost the session')
    },
    async newSession(cwd: string) {
      calls.push(['newSession', cwd])
      return { sessionId: 'acp-new' }
    },
    async setConfigOption(acpSessionId: string, option: string, value: string) {
      calls.push(['setConfigOption', acpSessionId, option, value])
    },
    async cancel(acpSessionId: string) {
      calls.push(['cancel', acpSessionId])
    },
    registerSession(acpSessionId: string) {
      calls.push(['registerSession', acpSessionId])
      return () => calls.push(['unregister', acpSessionId])
    },
    async prompt(acpSessionId: string, blocks: any[]) {
      calls.push(['prompt', acpSessionId, blocks])
      return { stopReason: 'end_turn' }
    },
  }
  const store = new Map<string, any>()
  if (options.saved) store.set(SESSION_ID, options.saved)
  const hasAgent = options.replaceGeneration !== undefined || options.cwd !== undefined
  const agent = hasAgent
    ? {
        session: {
          header: { cwd: options.cwd ?? process.cwd() },
          surface: { replaceGeneration: options.replaceGeneration ?? 0 },
        },
        model: { current: () => undefined },
      }
    : undefined
  const adapter = new AgyAcpLlmAdapter(
    {
      logger: { debug() {}, info() {}, warn() {} },
      ...(agent ? { agents: { get: () => agent, turnBoundaryOf: () => ({ lastTurn: 1 }) } } : {}),
    } as any,
    { getCachedModels: () => [], discoverModels: async () => [], ensureLink: async () => link } as any,
    { get: (id: string) => store.get(id), set: async (id: string, value: any) => void store.set(id, value) } as any,
    new TurnBridgeManager(),
  )
  return { adapter, calls, store, prompts: () => calls.filter((call) => call[0] === 'prompt') }
}

async function drain(adapter: any, options: Record<string, any>) {
  const chunks: any[] = []
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('adapter stream did not terminate')), 5_000)
  })
  try {
    await Promise.race([
      (async () => {
        for await (const chunk of adapter.stream({ provider: 'agy-acp', model: 'm1', sessionId: SESSION_ID, ...options })) chunks.push(chunk)
      })(),
      timeout,
    ])
  } finally {
    clearTimeout(timer)
  }
  return chunks
}

const savedAt = (replaceGeneration: number, cwd = process.cwd(), syncedMessageCount = 2) => ({
  acpSessionId: 'acp-old',
  cwd,
  syncedMessageCount,
  lastSurfaceReplaceGeneration: replaceGeneration,
  currentModel: 'm1',
})

describe('AgyAcpLlmAdapter compaction guard', () => {
  it('reuses the stored ACP session and sends only the tail when generation and cwd match', async () => {
    const h = harness({ saved: savedAt(0), replaceGeneration: 0 })
    const chunks = await drain(h.adapter, { messages: convo(['user', 'u0'], ['assistant', 'a1'], ['user', 'u2'], ['assistant', 'a3']) })

    assert.deepEqual(h.calls.filter((call) => call[0] !== 'setConfigOption' && call[0] !== 'registerSession' && call[0] !== 'unregister'), [
      ['loadSession', 'acp-old'],
      ['prompt', 'acp-old', [{ type: 'text', text: 'u2' }]],
    ])
    assert.deepEqual(h.store.get(SESSION_ID), {
      acpSessionId: 'acp-old',
      cwd: process.cwd(),
      syncedMessageCount: 4,
      lastSurfaceReplaceGeneration: 0,
      currentModel: 'm1',
    })
    assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'stop' } })
  })

  it('rebuilds the ACP session with a context prefix when replaceGeneration drifts', async () => {
    const h = harness({ saved: savedAt(0), replaceGeneration: 2 })
    await drain(h.adapter, { messages: convo(['user', 'u0'], ['assistant', 'a1'], ['user', 'u2']) })

    assert.deepEqual(h.calls.filter((call) => call[0] === 'loadSession' || call[0] === 'newSession'), [['newSession', process.cwd()]])
    assert.deepEqual(h.prompts()[0]?.[2], [
      { type: 'text', text: '<session_context_sync>\nUser: u0\n\nAssistant: a1\n</session_context_sync>' },
      { type: 'text', text: 'u2' },
    ])
    assert.equal(h.store.get(SESSION_ID)?.acpSessionId, 'acp-new')
    assert.equal(h.store.get(SESSION_ID)?.lastSurfaceReplaceGeneration, 2)
  })

  it('rebuilds when the session cwd drifts', async () => {
    const h = harness({ saved: savedAt(0), replaceGeneration: 0, cwd: '/other/cwd' })
    await drain(h.adapter, { messages: convo(['user', 'u0'], ['assistant', 'a1']) })
    assert.deepEqual(h.calls.filter((call) => call[0] === 'newSession'), [['newSession', '/other/cwd']])
    assert.equal(h.store.get(SESSION_ID)?.cwd, '/other/cwd')
  })

  it('falls back to a fresh ACP session when loadSession fails', async () => {
    const h = harness({ saved: savedAt(0), replaceGeneration: 0, loadThrows: true })
    await drain(h.adapter, { messages: convo(['user', 'u0']) })
    assert.deepEqual(h.calls.filter((call) => call[0] === 'loadSession' || call[0] === 'newSession'), [
      ['loadSession', 'acp-old'],
      ['newSession', process.cwd()],
    ])
    assert.equal(h.store.get(SESSION_ID)?.acpSessionId, 'acp-new')
  })

  it('isolates purpose calls in their own ACP session without touching main session state', async () => {
    const saved = savedAt(0)
    const h = harness({ saved, replaceGeneration: 0 })
    const chunks = await drain(h.adapter, {
      purpose: 'compaction',
      system: 'SYS',
      messages: convo(['user', 'u0'], ['assistant', 'a1']),
    })

    assert.deepEqual(h.calls.filter((call) => call[0] === 'loadSession' || call[0] === 'newSession'), [['newSession', process.cwd()]])
    assert.deepEqual(h.prompts()[0]?.[2], [{ type: 'text', text: 'System:\nSYS\n\nUser:\nu0\n\nAssistant:\na1' }])
    assert.deepEqual(h.store.get(SESSION_ID), saved)
    assert.equal(h.prompts().some((call) => call[1] === 'acp-old'), false)
    assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'stop' } })
  })
})
