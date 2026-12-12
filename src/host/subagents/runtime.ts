/**
 * Native DSH `ctx.subagents` (`provider: 'spawn'`, `delivery: 'caller'`)
 * runtime exposed to Antigravity ACP over loopback MCP.
 *
 * - Inherits DSH's `maxActiveSubagents`, `maxDepth`, grandchildren support,
 *   and native sidebar tree catalog (`subagent/catalog` v3) directly.
 * - Uses `delivery: 'caller'` so `SubagentManager` never invokes
 *   `parent.steer()` / `parent.followup()` on the AGY root Agent.
 * - Returns immediately from `dsh_subagent_spawn` (decoupled from turn-scoped
 *   MCP tenant abort signals) and emits `SubagentWakeupEvent` upon settlement.
 *
 * @module host/subagents/runtime
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { McpBridgeCallResult } from '../mcp/mcp-bridge.js'
import { getOptionalService } from '../service-lookup.js'
import type { SubagentsConfigWriter } from '../subagents-config.js'
import type { SubagentsHostContract, SubagentWakeupEvent, SubagentWakeupListener } from '../subagents-host.js'
import { listSelectableSubagentModels, resolveSubagentRoute } from './model-resolver.js'
import {
  DSH_SUBAGENT_TOOL_DESCRIPTORS,
  DSH_SUBAGENT_TOOL_NAMES,
  extractResultText,
  formatSettlementWakeup,
  textResult,
  type SubagentResultLike,
} from './tools.js'

export { DSH_SUBAGENT_TOOL_NAMES }

interface SubagentActivationLike {
  readonly childId: string
  readonly name: string
  readonly result: Promise<SubagentResultLike>
  dispose(): Promise<void>
}

interface SubagentDescendantLike {
  readonly id: string
  readonly name?: string
  readonly label?: string
  readonly status?: string
  readonly depth?: number
  readonly parentId?: string
  readonly provider?: string
  readonly model?: string
}

interface SubagentServiceLike {
  resolveMaxDepth?(configured?: number | 'provider-managed'): number | undefined
  startActivation(spec: {
    readonly provider: string
    readonly label: string
    readonly name?: string
    readonly prompt: readonly { readonly type: 'text'; readonly text: string }[]
    readonly parent: Agent
    readonly agentPreset?: string
    readonly agentOptions?: {
      readonly provider?: string
      readonly model?: string
      readonly reasoningEffort?: string
    }
    readonly maxDepth?: number
    readonly signal: AbortSignal
    readonly delivery: 'parent' | 'caller'
  }): Promise<SubagentActivationLike>
  sendMessage?(
    sender: Agent,
    targetId: string,
    content: readonly { readonly type: 'text'; readonly text: string }[],
    options: { readonly signal: AbortSignal },
  ): Promise<unknown>
  interrupt?(targetSessionId: string, authority: { readonly kind: 'ancestor'; readonly agent: Agent }): void
  listDescendants?(rootSessionId: string, signal?: AbortSignal): Promise<readonly SubagentDescendantLike[]>
}

const ACTIVE_DESCENDANT_STATUSES = new Set<string>(['running', 'active', 'pending', 'starting'])

interface TrackedActivation {
  readonly childId: string
  readonly name: string
  readonly provider: string
  readonly model: string
  readonly activation: SubagentActivationLike
  suppressed: boolean
}

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
}

function asNonEmptyString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined
}

interface SessionEventsLike {
  /** Synchronous event array when a future Session exposes one. */
  readonly events?: readonly unknown[]
  /** Next sequence number; the real DSH `Session` exposes its log length here. */
  readonly seq?: number
  readEvents?(fromSeq?: number): unknown
}

/** How far back a child's final turn is scanned for its last tool call. */
const CHILD_TAIL_EVENTS = 120

/** Read a bounded event-log tail; DSH's real `Session.readEvents()` is async. */
async function readChildEventTail(session: SessionEventsLike): Promise<readonly unknown[] | undefined> {
  if (Array.isArray(session.events)) return session.events
  if (typeof session.readEvents !== 'function') return undefined
  const fromSeq = typeof session.seq === 'number' && Number.isFinite(session.seq) ? Math.max(0, session.seq - CHILD_TAIL_EVENTS) : undefined
  try {
    const loaded: unknown = await session.readEvents(fromSeq)
    return Array.isArray(loaded) ? loaded : undefined
  } catch {
    return undefined
  }
}

function parseToolArguments(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw === 'string') {
    try { return asRecord(JSON.parse(raw)) } catch { return undefined }
  }
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined
}

/**
 * Mirror DSH's native `omitClosingText` semantics without reaching into
 * `dsh-subagent` internals: did the child's most recent turn end with a
 * `send_message` tool call addressed to its parent (`lead`)?
 *
 * Anything else — another tool call after the message, a turn with no tool
 * call, or an unreadable session — answers `false`, because deduplication must
 * never suppress a wakeup on a guess.
 */
async function didChildMessageParentLast(ctx: Context, childId: string): Promise<boolean> {
  try {
    const session = getOptionalService<{ get?(id: string): SessionEventsLike | undefined }>(ctx, 'sessions')?.get?.(childId)
      ?? getOptionalService<{ get?(id: string): { session?: SessionEventsLike } | undefined }>(ctx, 'agents')
        ?.get?.(childId)?.session
    if (!session) return false
    const events = await readChildEventTail(session)
    if (!events) return false
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = asRecord(events[index])
      if (event.type === 'turn/start') return false
      if (event.type !== 'tool/call') continue
      const data = asRecord(event.data)
      if (data.name !== 'send_message') return false
      const args = parseToolArguments(data.arguments)
      return args?.agent === 'lead' || args?.target === 'lead'
    }
    return false
  } catch {
    return false
  }
}

export interface SubagentsRuntimeHandle extends SubagentsHostContract {
  dispose(): Promise<void>
}

export function createSubagentsRuntime(deps: {
  readonly ctx: Context
  readonly writer: SubagentsConfigWriter
  readonly providerName?: string
}): SubagentsRuntimeHandle {
  const spawnProviderName = deps.providerName ?? 'spawn'
  const sessions = new Map<string, Map<string, TrackedActivation>>()
  /** Bounded per-session epoch bumped only while `inFlightSpawns > 0` to fence startActivation TOCTOU races. */
  const sessionEpochs = new Map<string, number>()
  const inFlightSpawns = new Map<string, number>()
  const wakeupListeners = new Set<SubagentWakeupListener>()
  let disposed = false

  function emitWakeup(event: SubagentWakeupEvent): void {
    if (disposed) return
    for (const listener of [...wakeupListeners]) {
      if (!wakeupListeners.has(listener)) continue
      try { listener(event) } catch { /* isolate listener errors */ }
    }
  }

  function getSubagentService(): SubagentServiceLike {
    const svc = getOptionalService<SubagentServiceLike>(deps.ctx, 'subagents')
    if (!svc || typeof svc.startActivation !== 'function') {
      throw new Error('dsh-agy-acp/subagents: DSH `ctx.subagents` service is unavailable.')
    }
    return svc
  }

  /**
   * Resolve a target by exact child ID first, then by name (preferring active
   * entries and throwing an explicit ambiguity error when multiple active
   * descendants share the same name).
   */
  async function resolveTargetChildId(
    svc: SubagentServiceLike,
    parent: Agent,
    target: string,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    const tracked = sessions.get(String(parent.id))
    if (tracked?.has(target)) return target

    const descendants = typeof svc.listDescendants === 'function'
      ? await svc.listDescendants(String(parent.id), signal)
      : undefined
    const exactDesc = descendants?.find((d) => d.id === target)
    if (exactDesc) return exactDesc.id

    if (tracked) {
      const activeTracked = [...tracked.values()].filter((item) => item.name === target)
      if (activeTracked.length === 1) return activeTracked[0]!.childId
      if (activeTracked.length > 1) {
        const ids = activeTracked.map((item) => item.childId).join(', ')
        throw new Error(`Ambiguous subagent name "${target}": multiple active subagents match (${ids}). Specify the child session id.`)
      }
    }

    if (descendants) {
      const byName = descendants.filter((d) => d.name === target)
      if (byName.length === 0) return undefined
      const activeMatches = byName.filter((d) => d.status && ACTIVE_DESCENDANT_STATUSES.has(d.status))
      if (activeMatches.length === 1) return activeMatches[0]!.id
      if (activeMatches.length > 1) {
        const ids = activeMatches.map((d) => d.id).join(', ')
        throw new Error(`Ambiguous subagent name "${target}": multiple active subagents match (${ids}). Specify the child session id.`)
      }
      if (byName.length === 1) return byName[0]!.id
      const ids = byName.map((d) => d.id).join(', ')
      throw new Error(`Ambiguous subagent name "${target}": multiple subagents match (${ids}). Specify the child session id.`)
    }
    return undefined
  }

  async function handleListModels(): Promise<McpBridgeCallResult> {
    const pool = await listSelectableSubagentModels(deps.ctx)
    const def = deps.writer.snapshot()
    const payload = {
      defaultModel: def,
      allowlistSource: pool.allowlistSource,
      models: pool.selectableModels.map((m) => ({
        provider: m.provider,
        providerName: m.providerName,
        model: m.model,
        name: m.name,
        efforts: m.efforts.map((e) => e.id),
        ...(m.defaultEffort ? { defaultEffort: m.defaultEffort } : {}),
      })),
    }
    return textResult(JSON.stringify(payload, null, 2))
  }

  async function handleSpawn(
    sessionId: string,
    agent: Agent,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<McpBridgeCallResult> {
    const prompt = asNonEmptyString(args.prompt)
    if (!prompt) return textResult('dsh_subagent_spawn requires a non-empty `prompt`.', true)

    const svc = getSubagentService()
    const startEpoch = sessionEpochs.get(sessionId) ?? 0
    inFlightSpawns.set(sessionId, (inFlightSpawns.get(sessionId) ?? 0) + 1)

    try {
      const route = await resolveSubagentRoute({
        ctx: deps.ctx,
        requested: {
          provider: asNonEmptyString(args.provider),
          model: asNonEmptyString(args.model),
          reasoningEffort: asNonEmptyString(args.reasoning_effort),
        },
        agyDefaultModel: deps.writer.snapshot(),
        signal,
      })

      if (disposed || (sessionEpochs.get(sessionId) ?? 0) !== startEpoch) {
        return textResult('Parent session was closed before starting DSH subagent.', true)
      }

      const label = asNonEmptyString(args.label) ?? prompt.slice(0, 60)
      const name = asNonEmptyString(args.name)
      const agentPreset = asNonEmptyString(args.agent_preset)
      const maxDepth = svc.resolveMaxDepth?.(undefined)

      const activation = await svc.startActivation({
        provider: spawnProviderName,
        label,
        ...(name ? { name } : {}),
        prompt: [{ type: 'text', text: prompt }],
        parent: agent,
        ...(agentPreset ? { agentPreset } : {}),
        agentOptions: {
          provider: route.provider,
          model: route.model,
          ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}),
        },
        ...(maxDepth !== undefined ? { maxDepth } : {}),
        signal,
        delivery: 'caller',
      })

      if (disposed || (sessionEpochs.get(sessionId) ?? 0) !== startEpoch) {
        await activation.dispose().catch(() => {})
        return textResult('Parent session was closed while starting DSH subagent.', true)
      }

      let bucket = sessions.get(sessionId)
      if (!bucket) {
        bucket = new Map()
        sessions.set(sessionId, bucket)
      }
      const entry: TrackedActivation = {
        childId: activation.childId,
        name: activation.name,
        provider: route.provider,
        model: route.model,
        activation,
        suppressed: false,
      }
      bucket.set(activation.childId, entry)

      void activation.result.then(
        (result) => {
          const cur = sessions.get(sessionId)
          cur?.delete(activation.childId)
          if (cur && cur.size === 0) sessions.delete(sessionId)
          if (entry.suppressed) return
          const wakeup: SubagentWakeupEvent = {
            parentSessionId: sessionId,
            childId: activation.childId,
            childName: activation.name,
            kind: 'subagent-settled',
            text: formatSettlementWakeup(activation.name, activation.childId, route.provider, route.model, result),
            body: extractResultText(result),
            stopReason: result.stopReason || 'completed',
          }
          const emit = (messagedParentLast: boolean) => { if (!entry.suppressed) emitWakeup({ ...wakeup, messagedParentLast }) }
          // Reading the child's log is async, so the flag settles before the wakeup is emitted.
          void didChildMessageParentLast(deps.ctx, activation.childId).then(emit, () => emit(false))
        },
        (err: unknown) => {
          const cur = sessions.get(sessionId)
          cur?.delete(activation.childId)
          if (cur && cur.size === 0) sessions.delete(sessionId)
          if (entry.suppressed) return
          const msg = err instanceof Error ? err.message : String(err)
          emitWakeup({
            parentSessionId: sessionId,
            childId: activation.childId,
            childName: activation.name,
            kind: 'subagent-settled',
            text: `[DSH Subagent Failed] name=${activation.name} id=${activation.childId} model=${route.provider}/${route.model}\n\n${msg}`,
            stopReason: 'error',
            messagedParentLast: false,
          })
        },
      )

      return textResult(
        JSON.stringify({
          status: 'started',
          name: activation.name,
          childId: activation.childId,
          provider: route.provider,
          model: route.model,
          ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}),
          routeSource: route.source,
        }),
      )
    } finally {
      const remaining = (inFlightSpawns.get(sessionId) ?? 1) - 1
      if (remaining <= 0) {
        inFlightSpawns.delete(sessionId)
        sessionEpochs.delete(sessionId)
      } else {
        inFlightSpawns.set(sessionId, remaining)
      }
    }
  }

  async function handleSendMessage(
    agent: Agent,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<McpBridgeCallResult> {
    const target = asNonEmptyString(args.target)
    const message = asNonEmptyString(args.message)
    if (!target || !message) {
      return textResult('dsh_subagent_send_message requires non-empty `target` and `message`.', true)
    }
    const svc = getSubagentService()
    if (typeof svc.sendMessage !== 'function') {
      return textResult('DSH ctx.subagents.sendMessage is unavailable in this runtime.', true)
    }
    const childId = await resolveTargetChildId(svc, agent, target, signal)
    if (!childId) {
      return textResult(`Subagent "${target}" was not found in this session tree.`, true)
    }
    await svc.sendMessage(agent, childId, [{ type: 'text', text: message }], { signal })
    return textResult(JSON.stringify({ status: 'sent', target, childId }))
  }

  async function handleList(agent: Agent, signal: AbortSignal): Promise<McpBridgeCallResult> {
    const svc = getSubagentService()
    if (typeof svc.listDescendants === 'function') {
      const list = await svc.listDescendants(String(agent.id), signal)
      return textResult(JSON.stringify({ subagents: list }, null, 2))
    }
    const tracked = [...(sessions.get(String(agent.id))?.values() ?? [])].map((t) => ({
      id: t.childId,
      name: t.name,
      provider: t.provider,
      model: t.model,
      status: 'running',
    }))
    return textResult(JSON.stringify({ subagents: tracked }, null, 2))
  }

  async function handleInterrupt(
    agent: Agent,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<McpBridgeCallResult> {
    const target = asNonEmptyString(args.target)
    if (!target) return textResult('dsh_subagent_interrupt requires a non-empty `target`.', true)
    const svc = getSubagentService()
    if (typeof svc.interrupt !== 'function') {
      return textResult('DSH ctx.subagents.interrupt is unavailable in this runtime.', true)
    }
    const childId = await resolveTargetChildId(svc, agent, target, signal)
    if (!childId) {
      return textResult(`Subagent "${target}" was not found in this session tree.`, true)
    }
    svc.interrupt(childId, { kind: 'ancestor', agent })
    return textResult(JSON.stringify({ status: 'interrupted', target, childId }))
  }

  return {
    describeTools: () => (disposed ? [] : DSH_SUBAGENT_TOOL_DESCRIPTORS),
    ownsTool: (name: string) => DSH_SUBAGENT_TOOL_NAMES.has(name),
    async callTool(sessionId, agent, name, rawArgs, signal) {
      if (disposed) return textResult('dsh-agy-acp/subagents is disposed.', true)
      const args = asRecord(rawArgs)
      try {
        switch (name) {
          case 'dsh_subagent_list_models': return await handleListModels()
          case 'dsh_subagent_spawn': return await handleSpawn(sessionId, agent, args, signal)
          case 'dsh_subagent_send_message': return await handleSendMessage(agent, args, signal)
          case 'dsh_subagent_list': return await handleList(agent, signal)
          case 'dsh_subagent_interrupt': return await handleInterrupt(agent, args, signal)
          default: return textResult(`Unknown subagent tool: ${name}`, true)
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return textResult(msg, true)
      }
    },
    clearSession(sessionOrAgentId: string) {
      if ((inFlightSpawns.get(sessionOrAgentId) ?? 0) > 0) {
        sessionEpochs.set(sessionOrAgentId, (sessionEpochs.get(sessionOrAgentId) ?? 0) + 1)
      }
      const bucket = sessions.get(sessionOrAgentId)
      if (!bucket) return
      sessions.delete(sessionOrAgentId)
      for (const item of bucket.values()) {
        item.suppressed = true
        void item.activation.dispose().catch(() => {})
      }
    },
    subscribeWakeup(listener: SubagentWakeupListener) {
      wakeupListeners.add(listener)
      let unsubscribed = false
      return () => {
        if (unsubscribed) return
        unsubscribed = true
        wakeupListeners.delete(listener)
      }
    },
    async dispose() {
      disposed = true
      const all: Promise<void>[] = []
      for (const bucket of sessions.values()) {
        for (const item of bucket.values()) {
          item.suppressed = true
          all.push(item.activation.dispose().catch(() => {}))
        }
      }
      sessions.clear()
      sessionEpochs.clear()
      wakeupListeners.clear()
      await Promise.allSettled(all)
    },
  }
}
