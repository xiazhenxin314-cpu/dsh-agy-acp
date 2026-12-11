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
import type { McpBridgeCallResult, McpBridgeToolDescriptor } from '../mcp/mcp-bridge.js'
import { getOptionalService } from '../service-lookup.js'
import type { SubagentsConfigWriter } from '../subagents-config.js'
import type { SubagentsHostContract, SubagentWakeupEvent, SubagentWakeupListener } from '../subagents-host.js'
import { listSelectableSubagentModels, resolveSubagentRoute } from './model-resolver.js'

interface SubagentResultLike {
  readonly output?: readonly { readonly type?: string; readonly text?: string }[]
  readonly structured?: unknown
  readonly diagnostic?: string
  readonly stopReason?: string
}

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

export const DSH_SUBAGENT_TOOL_NAMES = new Set<string>([
  'dsh_subagent_list_models',
  'dsh_subagent_spawn',
  'dsh_subagent_send_message',
  'dsh_subagent_list',
  'dsh_subagent_interrupt',
])

const TOOL_DESCRIPTORS: readonly McpBridgeToolDescriptor[] = [
  {
    name: 'dsh_subagent_list_models',
    description:
      'List DSH ctx.llm models available for spawning DSH multi-provider subagents, together with the currently configured default subagent model.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'dsh_subagent_spawn',
    description:
      'Asynchronously spawn a DSH native subagent (ReactLoopAgent) using a DSH ctx.llm provider/model. Returns immediately with the child handle; when the subagent finishes, its result is delivered back asynchronously.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Complete self-contained task instruction for the DSH subagent.' },
        label: { type: 'string', description: 'Short task title shown in the DSH sidebar subagent tree.' },
        name: { type: 'string', description: 'Optional lowercase identifier (1-32 letters/digits/hyphens, not "lead").' },
        provider: { type: 'string', description: 'Optional DSH provider id; must be paired with `model`. Omit to use the configured default.' },
        model: { type: 'string', description: 'Optional DSH model id; requires `provider`.' },
        reasoning_effort: { type: 'string', description: 'Optional reasoning effort id for the selected model.' },
        agent_preset: { type: 'string', description: 'Optional DSH agent preset id.' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_subagent_send_message',
    description: 'Send a follow-up message or steering instruction to an existing DSH subagent in this session tree.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Subagent name (e.g. "agent-1") or child session id.' },
        message: { type: 'string', description: 'Message text to deliver to the subagent.' },
      },
      required: ['target', 'message'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_subagent_list',
    description: 'List all DSH subagents (and grandchildren) belonging to the current session tree.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'dsh_subagent_interrupt',
    description: 'Interrupt an active DSH subagent in this session tree by name or child session id.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Subagent name or child session id to interrupt.' },
      },
      required: ['target'],
      additionalProperties: false,
    },
  },
]

interface TrackedActivation {
  readonly childId: string
  readonly name: string
  readonly provider: string
  readonly model: string
  readonly activation: SubagentActivationLike
}

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
}

function asNonEmptyString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined
}

function textResult(text: string, isError = false): McpBridgeCallResult {
  return { ...(isError ? { isError: true } : {}), content: [{ type: 'text', text }] }
}

function extractResultText(result: SubagentResultLike): string {
  const parts: string[] = []
  if (Array.isArray(result.output)) {
    for (const block of result.output) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        parts.push(block.text.trim())
      }
    }
  }
  if (parts.length === 0 && result.structured !== undefined) {
    try { parts.push(JSON.stringify(result.structured, null, 2)) } catch { /* ignore */ }
  }
  if (result.diagnostic && result.diagnostic.trim()) {
    parts.push(`[diagnostic] ${result.diagnostic.trim()}`)
  }
  return parts.join('\n\n') || '(no text output)'
}

function formatSettlementWakeup(
  childName: string,
  childId: string,
  provider: string,
  model: string,
  result: SubagentResultLike,
): string {
  const status = result.stopReason || 'completed'
  const body = extractResultText(result)
  return [
    `[DSH Subagent Settled] name=${childName} id=${childId} model=${provider}/${model} status=${status}`,
    body,
  ].join('\n\n')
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
  const closedSessions = new Set<string>()
  const wakeupListeners = new Set<SubagentWakeupListener>()
  let disposed = false

  function emitWakeup(event: SubagentWakeupEvent): void {
    if (disposed || closedSessions.has(event.parentSessionId)) return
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

  async function resolveTargetChildId(
    svc: SubagentServiceLike,
    parent: Agent,
    target: string,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    const tracked = sessions.get(String(parent.id))
    if (tracked) {
      for (const item of tracked.values()) {
        if (item.childId === target || item.name === target) return item.childId
      }
    }
    if (typeof svc.listDescendants === 'function') {
      const descendants = await svc.listDescendants(String(parent.id), signal)
      const hit = descendants.find((d) => d.id === target || d.name === target)
      if (hit) return hit.id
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

    const label = asNonEmptyString(args.label) ?? prompt.slice(0, 60)
    const name = asNonEmptyString(args.name)
    const agentPreset = asNonEmptyString(args.agent_preset)
    const maxDepth = svc.resolveMaxDepth?.(undefined)

    // `signal` only guards startup publication; post-publication lifetime is owned by `clearSession`/`dispose`.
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

    closedSessions.delete(sessionId)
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
    }
    bucket.set(activation.childId, entry)

    void activation.result.then(
      (result) => {
        sessions.get(sessionId)?.delete(activation.childId)
        emitWakeup({
          parentSessionId: sessionId,
          childId: activation.childId,
          childName: activation.name,
          kind: 'subagent-settled',
          text: formatSettlementWakeup(activation.name, activation.childId, route.provider, route.model, result),
        })
      },
      (err: unknown) => {
        sessions.get(sessionId)?.delete(activation.childId)
        const msg = err instanceof Error ? err.message : String(err)
        emitWakeup({
          parentSessionId: sessionId,
          childId: activation.childId,
          childName: activation.name,
          kind: 'subagent-settled',
          text: `[DSH Subagent Failed] name=${activation.name} id=${activation.childId} model=${route.provider}/${route.model}\n\n${msg}`,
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
    describeTools: () => (disposed ? [] : TOOL_DESCRIPTORS),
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
      closedSessions.add(sessionOrAgentId)
      const bucket = sessions.get(sessionOrAgentId)
      if (!bucket) return
      sessions.delete(sessionOrAgentId)
      for (const item of bucket.values()) {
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
          all.push(item.activation.dispose().catch(() => {}))
        }
      }
      sessions.clear()
      wakeupListeners.clear()
      await Promise.allSettled(all)
    },
  }
}
