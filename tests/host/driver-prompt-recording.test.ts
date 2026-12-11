/**
 * Regression suite for v3 standalone ACP system/message + `<system-reminder>` recording
 * and 1:1 ACP prompt forwarding, verified against pinned DSH V4 validators.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { buildSessionHeader, KNOWN_SESSION_EVENT_TYPES, Session, SessionId, validateSessionLog } from '@deepseek-ai/dsh-session'
import { AcpAgentDriver } from '../../lib/host/driver/acp-agent-driver.js'
import { buildAcpSystemMessage } from '../../lib/host/driver/driver-prompt-recording.js'
import { apply as applyBridge } from '../../lib/host/bridge.js'
import { getActiveBridgeRuntime } from '../../lib/host/bridge-host.js'
import { artifactOf, loadPinnedFormatValidators } from '../helpers/pinned-dsh.ts'

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('timed out waiting for driver turn settlement')
    await new Promise((r) => setTimeout(r, 10))
  }
}

describe('v3 AcpAgentDriver system/message and <system-reminder> recording & forwarding', () => {
  it('records canonical V4 system/message + agent-instructions/runtime-context/time-context reminders on Turn 1, forwards them to ACP without wrapping Turn 1 in sync, and avoids duplicating unchanged preamble on Turn 2', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'agy-prompt-rec-'))
    writeFileSync(join(workDir, 'AGENTS.md'), 'Always keep responses concise and verify results.')
    const sessId = SessionId('prompt-rec-sess-1')
    const header = buildSessionHeader(sessId, { cwd: workDir, delegationDepth: 0 })
    const session = Session.create(sessId, undefined, header as never)
    const disposers: Array<() => void> = []

    try {
      const ctx: any = {
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        effect: (fn: () => () => void) => { const d = fn(); disposers.push(d); return d },
        on: () => () => {},
        tools: {
          getAll: () => [
            { name: 'present', description: 'Present deliverable files', parameters: { type: 'object', properties: { paths: { type: 'array' } }, required: ['paths'] } },
          ],
        },
        agents: {
          turnBoundaryOf: (s: Session) => {
            let lastTurn = 0
            for (const ev of s.snapshotEvents()) {
              if (ev.type === 'turn/start' && typeof ev.data.turn === 'number') lastTurn = Math.max(lastTurn, ev.data.turn)
            }
            return { lastTurn }
          },
        },
        systemPrompt: {
          assemble: async () => ({
            sections: [
              { name: 'deployment:harness-identity', order: -1000, text: 'DSH identity should be stripped' },
              { name: 'deployment:soul', order: 0, text: 'Workspace SOUL rule.' },
              { name: 'deployment:memory', order: 10, text: 'Workspace MEMORY fact.' },
            ],
            contexts: [
              { name: 'sandbox:policy', order: 10, text: 'Current DSH file policy: read-only' },
              { name: 'custom:workspace-note', order: 20, text: 'Active deployment target: staging.' },
            ],
            variables: {},
            tools: [],
            systemUpdates: () => [],
          }),
        },
      }
      applyBridge(ctx)

      const capturedNewSessions: Array<{ cwd: string; systemPromptAppend?: string }> = []
      const capturedPrompts: Array<Array<{ type: string; text?: string }>> = []
      const handlers = new Map<string, { onUpdate: (u: any) => void }>()

      const link: any = {
        identity: 'link-prompt-rec',
        supportsLoadSession: true,
        supportsCloseSession: true,
        catalog: { models: [], modelOptionId: null, thoughtOptionId: null, modeOptionId: null },
        newSession: async (cwd: string, opts?: { systemPromptAppend?: string }) => {
          capturedNewSessions.push({ cwd, systemPromptAppend: opts?.systemPromptAppend })
          return { sessionId: 'acp-rec-1' }
        },
        loadSession: async () => ({}),
        registerSession: (id: string, cb: { onUpdate: (u: any) => void }) => {
          handlers.set(id, cb)
          return () => { handlers.delete(id) }
        },
        prompt: async (id: string, blocks: Array<{ type: string; text?: string }>) => {
          capturedPrompts.push(blocks)
          handlers.get(id)?.onUpdate({
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Done.' },
          })
          return {
            stopReason: 'end_turn',
            usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
          }
        },
        cancel: async () => {},
      }

      const records = new Map<string, any>()
      const store: any = {
        stateOf: () => ({ family: 'agy-acp', turnStarted: false, model: 'gemini-4-hydrogen' }),
        isChanging: () => false,
        saveEngine: async () => {},
        get: (id: string) => records.get(id),
        serialize: async (_id: string, fn: () => Promise<unknown>) => fn(),
        set: async (id: string, rec: unknown) => { records.set(id, rec) },
      }

      const agent: any = {
        id: sessId,
        session,
        status: 'idle',
        ctx,
        runMaintenance: (task: (signal: AbortSignal) => Promise<unknown>) => task(new AbortController().signal),
      }

      const driver = new AcpAgentDriver({
        ctx,
        pool: { ensureLink: async () => link } as any,
        sessionStore: store,
        mcpBridge: {
          start: async () => {},
          releaseTenant: () => {},
          registerTenant: () => ({ tenantKey: 't1', url: 'http://127.0.0.1:1/mcp', headers: [] }),
        } as any,
        mcpCatalog: {
          describeForAgent: () => [{
            name: 'present',
            description: 'Present deliverable files',
            inputSchema: { type: 'object', properties: { paths: { type: 'array' } }, required: ['paths'] },
          }],
          getImageGenGuidance: () => null,
        } as any,
        config: {
          soulMemoryEnabled: { get: () => true, set() {} },
          forwardWorkspaceInstructions: { get: () => true, set() {} },
        } as any,
        brainReader: { recordToolUpdate: () => {} } as any,
      })

      try {
        // Turn 1
        const msg1 = createUserMessage({
          content: [{ type: 'text', text: 'Hello Turn 1' }],
          source: { kind: 'user', rpcId: 'rpc-1', clientTimeZone: 'Asia/Shanghai' },
        })
        await driver.admitMessage(agent, msg1, new AbortController().signal)
        await waitFor(() => !driver.isActive(agent))

        const turn1Events = session.snapshotEvents()
        const sysEvents = turn1Events.filter((e) => e.type === 'system/message')
        assert.equal(sysEvents.length, 1, 'Turn 1 must record exactly one initial system/message')
        const sysMsg = (sysEvents[0]!.data as { message: any }).message
        assert.deepEqual(
          sysMsg.source.sections.map((s: any) => s.name),
          ['dsh:soul', 'dsh:memory', 'dsh:mcp-tools', 'dsh:present-guidance'],
        )
        // System message must be recorded BEFORE user/message (node 0 on surface)
        assert.equal(session.surface.nodes[0], sysEvents[0]!.seq)
        // Exact 1:1 parity with _meta.antigravity.systemPrompt.append
        assert.equal(
          capturedNewSessions[0]?.systemPromptAppend,
          sysMsg.content.map((b: any) => b.text).join('\n\n'),
        )

        // Canonical request/header exposes real bridged mcp_dsh_* tool schemas for Trajectory Tools tab
        const headerEvents = turn1Events.filter((e) => e.type === 'request/header')
        assert.equal(headerEvents.length, 1, 'Turn 1 must record initial request/header')
        const headerPayload = headerEvents[0]!.data as { header: any; reason: string }
        assert.equal(headerPayload.reason, 'initial')
        assert.equal(headerPayload.header.config.provider, 'agy-acp')
        assert.equal(headerPayload.header.config.model, 'gemini-4-hydrogen')
        assert.deepEqual(headerPayload.header.tools, [{
          name: 'mcp_dsh_present',
          description: 'Present deliverable files',
          parameters: { type: 'object', properties: { paths: { type: 'array' } }, required: ['paths'] },
        }])

        const userEvents = turn1Events.filter((e) => e.type === 'user/message')
        const kinds = userEvents.map((e) => (e.data as any).source?.kind)
        assert.deepEqual(kinds, ['agent-instructions', 'runtime-context', 'time-context', 'user'])

        // Verify exact <system-reminder> contents in Trajectory log
        const wsText = (userEvents[0]!.data as any).content[0].text
        assert.match(wsText, /<system-reminder>/)
        assert.match(wsText, /Always keep responses concise/)

        const rtText = (userEvents[1]!.data as any).content[0].text
        assert.match(rtText, /<system-reminder>/)
        assert.match(rtText, /Active deployment target: staging\./)
        assert.equal(rtText.includes('Current DSH file policy'), false)

        const timeText = (userEvents[2]!.data as any).content[0].text
        assert.match(timeText, /<system-reminder>/)
        assert.match(timeText, /Time sampled while preparing turn 1, step 1:.*\[Asia\/Shanghai\]/)
        assert.match(timeText, /Browser time zone for this turn: Asia\/Shanghai\./)

        // Verify ACP prompt received user prompt + all 3 <system-reminder> blocks WITHOUT <session_context_sync>
        const turn1Prompt = capturedPrompts[0]!
        assert.equal(turn1Prompt.some((b) => b.text?.startsWith('<session_context_sync>')), false)
        assert.equal(turn1Prompt[0]?.text, 'Hello Turn 1')
        assert.equal(turn1Prompt.some((b) => b.text?.includes('Always keep responses concise')), true)
        assert.equal(turn1Prompt.some((b) => b.text?.includes('Active deployment target: staging.')), true)
        assert.equal(turn1Prompt.some((b) => b.text?.includes('Time sampled while preparing turn 1, step 1:')), true)

        // Turn 2 immediately after: unchanged system prompt / runtime-context / workspace instructions / <10min clock -> zero duplicate rows!
        const msg2 = createUserMessage({
          content: [{ type: 'text', text: 'Follow-up Turn 2' }],
          source: { kind: 'user', rpcId: 'rpc-2', clientTimeZone: 'Asia/Shanghai' },
        })
        await driver.admitMessage(agent, msg2, new AbortController().signal)
        await waitFor(() => !driver.isActive(agent))

        const turn2Events = session.snapshotEvents()
        assert.equal(turn2Events.filter((e) => e.type === 'system/message').length, 1, 'unchanged system prompt is not duplicated on Turn 2')
        assert.equal(turn2Events.filter((e) => e.type === 'request/header').length, 1, 'unchanged request/header is not duplicated on Turn 2')
        assert.deepEqual(
          turn2Events.filter((e) => e.type === 'user/message').map((e) => (e.data as any).source?.kind),
          ['agent-instructions', 'runtime-context', 'time-context', 'user', 'user'],
        )
        assert.deepEqual(capturedPrompts[1], [{ type: 'text', text: 'Follow-up Turn 2' }])

        // Real pinned DSH V4 validators MUST PASS on the full 2-turn recorded artifact!
        const { restoreReleasedV4Artifact, assertReleasedV4Relationships } = await loadPinnedFormatValidators()
        const artifact = artifactOf(session as never)
        validateSessionLog(artifact.header as never, artifact.events as never, artifact.inheritedEventCount)
        restoreReleasedV4Artifact(artifact, KNOWN_SESSION_EVENT_TYPES)
        assertReleasedV4Relationships(artifact, KNOWN_SESSION_EVENT_TYPES)

        // Delta system/message when a section updates produces valid V4 source attribution
        const delta = buildAcpSystemMessage(session, [
          { name: 'dsh:soul', order: 0, text: '<dsh_soul>\nUpdated SOUL rule.\n</dsh_soul>', interpolate: false },
          { name: 'dsh:memory', order: 10, text: '<dsh_memory>\nWorkspace MEMORY fact.\n</dsh_memory>', interpolate: false },
        ])
        assert.ok(delta)
        assert.deepEqual(
          (delta.source as any).sections.map((s: any) => ({ name: s.name, state: s.state })),
          [
            { name: 'dsh:soul', state: 'active' },
            { name: 'dsh:mcp-tools', state: 'retired' },
            { name: 'dsh:present-guidance', state: 'retired' },
          ],
        )
      } finally {
        await driver.dispose()
      }
    } finally {
      for (const d of disposers.reverse()) d()
      getActiveBridgeRuntime()?.clearSession(String(sessId))
      rmSync(workDir, { recursive: true, force: true })
    }
  })

  it('respects forwardWorkspaceInstructions=false by omitting agent-instructions from both Trajectory and ACP prompt', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'agy-prompt-nowsi-'))
    writeFileSync(join(workDir, 'AGENTS.md'), 'Should not be forwarded when disabled.')
    const sessId = SessionId('prompt-rec-sess-2')
    const header = buildSessionHeader(sessId, { cwd: workDir, delegationDepth: 0 })
    const session = Session.create(sessId, undefined, header as never)
    const capturedPrompts: Array<Array<{ type: string; text?: string }>> = []
    const handlers = new Map<string, { onUpdate: (u: any) => void }>()

    const ctx: any = {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      agents: { turnBoundaryOf: () => ({ lastTurn: 0 }) },
    }
    const link: any = {
      identity: 'link-nowsi',
      supportsLoadSession: true,
      supportsCloseSession: true,
      catalog: { models: [], modelOptionId: null, thoughtOptionId: null, modeOptionId: null },
      newSession: async () => ({ sessionId: 'acp-nowsi-1' }),
      registerSession: (id: string, cb: { onUpdate: (u: any) => void }) => {
        handlers.set(id, cb)
        return () => { handlers.delete(id) }
      },
      prompt: async (id: string, blocks: Array<{ type: string; text?: string }>) => {
        capturedPrompts.push(blocks)
        handlers.get(id)?.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Ok' } })
        return { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }
      },
      cancel: async () => {},
    }
    const agent: any = {
      id: sessId,
      session,
      status: 'idle',
      ctx,
      runMaintenance: (task: (signal: AbortSignal) => Promise<unknown>) => task(new AbortController().signal),
    }
    const driver = new AcpAgentDriver({
      ctx,
      pool: { ensureLink: async () => link } as any,
      sessionStore: {
        stateOf: () => ({ family: 'agy-acp', turnStarted: false, model: 'gemini-4-hydrogen' }),
        isChanging: () => false,
        saveEngine: async () => {},
        get: () => undefined,
        serialize: async (_id: string, fn: () => Promise<unknown>) => fn(),
        set: async () => {},
      } as any,
      mcpBridge: { start: async () => {}, releaseTenant: () => {} } as any,
      mcpCatalog: { describeForAgent: () => [], getImageGenGuidance: () => null } as any,
      config: { forwardWorkspaceInstructions: { get: () => false, set() {} } } as any,
      brainReader: { recordToolUpdate: () => {} } as any,
    })

    try {
      await driver.admitMessage(
        agent,
        createUserMessage({ content: [{ type: 'text', text: 'No workspace instructions' }], source: { kind: 'user', rpcId: 'rpc-nw' } }),
        new AbortController().signal,
      )
      await waitFor(() => !driver.isActive(agent))

      const userKinds = session.snapshotEvents()
        .filter((e) => e.type === 'user/message')
        .map((e) => (e.data as any).source?.kind)
      assert.deepEqual(userKinds, ['time-context', 'user'])
      assert.equal(capturedPrompts[0]?.some((b) => b.text?.includes('Should not be forwarded')), false)
      assert.equal(capturedPrompts[0]?.some((b) => b.text?.includes('Time sampled while preparing turn 1, step 1:')), true)
    } finally {
      await driver.dispose()
      rmSync(workDir, { recursive: true, force: true })
    }
  })
})
