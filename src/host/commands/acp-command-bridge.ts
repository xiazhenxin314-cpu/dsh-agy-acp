import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import {
  ACP_SESSION_MODES,
  AGY_PROVIDER_ID,
  type AcpSessionMode,
} from '../../shared/constants.js'
import type { AgyAvailableCommand } from '../../shared/contracts.js'
import { familyOfProvider } from '../../shared/family.js'
import {
  getAcpSessionMode,
  getActiveAcpLink,
  getLatestAcpCommands,
  type AcpAgentLink,
} from '../acp/agent-link.js'
import type { AgyProcessPool } from '../acp/process-pool.js'
import type { AcpSessionStore } from '../acp/session-store.js'
import {
  clearSessionTurboAutoApprove,
  setSessionTurboAutoApprove,
} from '../approval/permission-bridge.js'
import type { AgyAcpPluginConfig } from '../config.js'
import type { AgyRuntimeProjectionState } from '../gate/projection.js'
import { getOptionalService } from '../service-lookup.js'

const DSH_COMMAND_GROUP_NAMES = new Set([
  'plan',
  'compact',
  'goal',
  'permission',
  'model',
  'export',
  'file',
  'feedback',
])

const perSessionDesiredMode = new Map<string, AcpSessionMode>()

export function setSessionDesiredAcpMode(dshSessionId: string, mode: AcpSessionMode): void {
  if (!dshSessionId) return
  perSessionDesiredMode.set(dshSessionId, mode)
}

export function getSessionDesiredAcpMode(
  dshSessionId: string | undefined,
  agent: Agent | undefined,
  config?: Partial<AgyAcpPluginConfig>,
): AcpSessionMode {
  if (dshSessionId && perSessionDesiredMode.has(dshSessionId)) {
    return perSessionDesiredMode.get(dshSessionId)!
  }

  // Infer from DSH session events (`plan/mode`, `sandbox/mode`, `approval/policy`) if present.
  const snapshotEvents = (agent?.session as { snapshotEvents?: () => readonly { type?: string; data?: Record<string, unknown> }[] } | undefined)?.snapshotEvents
  if (typeof snapshotEvents === 'function') {
    try {
      let planActive = false
      let sandbox: unknown
      let approval: unknown
      for (const evt of snapshotEvents.call(agent!.session)) {
        if (evt.type === 'plan/mode') planActive = Boolean(evt.data?.active)
        else if (evt.type === 'sandbox/mode') sandbox = evt.data?.mode
        else if (evt.type === 'approval/policy') approval = evt.data?.policy
      }
      if (planActive) return 'plan'
      if (sandbox === 'read-only') return 'plan'
      if (sandbox === 'danger-full-access' && approval === 'never') return 'accept-edits'
      if (sandbox === 'workspace-write' && approval === 'ask') return 'default'
    } catch {
      // ignore snapshot failure
    }
  }

  const fallback = config?.acpPermissionMode?.get?.()
  if (fallback && (ACP_SESSION_MODES as readonly string[]).includes(fallback)) {
    return fallback
  }
  return config?.turboAutoApprove?.get?.() ? 'accept-edits' : 'default'
}

export function clearSessionCommandState(dshSessionId: string): void {
  perSessionDesiredMode.delete(dshSessionId)
  clearSessionTurboAutoApprove(dshSessionId)
}

interface CommandInvocationLike {
  readonly commandId: unknown
  readonly agent: Agent
  readonly rawInput: string
  readonly attachments: readonly unknown[]
  readonly signal: AbortSignal
}

interface CommandDefinitionLike {
  readonly definitionId?: unknown
  readonly name: string
  readonly description: string
  readonly input?: { readonly hint: string; readonly attachments?: boolean }
  readonly recordInput?: boolean
  readonly handler: (invocation: CommandInvocationLike) => { kind: 'success' | 'error'; text?: string } | Promise<{ kind: 'success' | 'error'; text?: string }>
}

interface CommandRuntimeLike {
  register(definition: CommandDefinitionLike): () => void
}

interface SkillListEntry {
  readonly path?: string
  readonly name: string
  readonly description: string
  readonly whenToUse?: string
  readonly modelInvocable: boolean
}

interface SessionSkillCatalogLike {
  list(request: { readonly sessionId: string }, signal: AbortSignal): Promise<{ readonly skills: readonly SkillListEntry[] }>
}

function appendPlanModeEvent(agent: Agent, active: boolean): void {
  const session = agent.session as unknown as {
    append?: (type: 'plan/mode', data: { active: boolean }) => unknown
    snapshotEvents?: () => readonly { type?: string; data?: { active?: unknown } }[]
  }
  if (typeof session.append !== 'function') return
  try {
    let current = false
    if (typeof session.snapshotEvents === 'function') {
      for (const evt of session.snapshotEvents()) {
        if (evt.type === 'plan/mode') current = Boolean(evt.data?.active)
      }
    }
    if (current !== active) {
      session.append('plan/mode', { active })
    }
  } catch {
    // Ignore if session is detached or read-only in unit tests.
  }
}

function isAgentOnAgy(
  agent: Agent,
  projectionHandle?: ProjectionHandle<AgyRuntimeProjectionState>,
): boolean {
  const current = agent.model.current()
  if (current) {
    return familyOfProvider(current.provider) === 'agy-acp'
  }
  if (projectionHandle) {
    try {
      const st = projectionHandle.stateOf(agent.session)
      if (st.family !== null) return st.family === 'agy-acp'
    } catch {
      // ignore
    }
  }
  return false
}

async function resolveActiveLinkAndSession(
  pool: AgyProcessPool,
  sessionStore: AcpSessionStore,
  dshSessionId: string,
  signal?: AbortSignal,
): Promise<{ link: AcpAgentLink | undefined; acpSessionId: string | undefined }> {
  const saved = sessionStore.get(dshSessionId)
  const link = getActiveAcpLink()
  if (saved?.acpSessionId && link) {
    return { link, acpSessionId: saved.acpSessionId }
  }
  if (saved?.acpSessionId) {
    try {
      const ensured = await pool.ensureLink(signal)
      return { link: ensured, acpSessionId: saved.acpSessionId }
    } catch {
      return { link: undefined, acpSessionId: saved.acpSessionId }
    }
  }
  return { link, acpSessionId: undefined }
}

export function mapAgyCommandsToSkillEntries(
  commands: readonly AgyAvailableCommand[],
): SkillListEntry[] {
  return commands
    .filter((cmd) => !DSH_COMMAND_GROUP_NAMES.has(cmd.name))
    .map((cmd) => ({
      name: cmd.name,
      description: cmd.description || `Antigravity /${cmd.name}`,
      ...(cmd.inputHint ? { whenToUse: cmd.inputHint } : {}),
      modelInvocable: true,
    }))
}

export interface AcpCommandBridgeDeps {
  readonly ctx: Context
  readonly config: AgyAcpPluginConfig
  readonly pool: AgyProcessPool
  readonly sessionStore: AcpSessionStore
  readonly getRuntimeProjectionHandle: () => ProjectionHandle<AgyRuntimeProjectionState> | undefined
  readonly observedAgySessions: ReadonlySet<string>
}

/**
 * Mounts:
 * 1. Agent-scoped slash command shadows (`/plan`, `/goal`, `/permission`) on `agent.ctx`
 *    whenever `agy-acp` is active on an agent (including pre-Turn-1 toggle).
 * 2. DSH `permission/preset` / `sandbox/mode` / `approval/policy` sync to ACP mode + Turbo.
 * 3. `ctx.sessionSkillCatalog.list` Host wrapper so `agy-acp` sessions only see
 *    Antigravity's native commands/skills (`available_commands_update`), zero `~/.dsh/skills` leak.
 */
export function installAcpCommandBridge(deps: AcpCommandBridgeDeps): () => void {
  const { ctx, config, pool, sessionStore, getRuntimeProjectionHandle, observedAgySessions } = deps
  const mountedByAgent = new Map<string, () => void>()
  const agentLookup = new Map<string, Agent>()
  const disposers: Array<() => void> = []

  const syncAgentCommands = (agent: Agent, providerOverride?: string): void => {
    const wantsAgy = providerOverride !== undefined
      ? familyOfProvider(providerOverride) === 'agy-acp'
      : isAgentOnAgy(agent, getRuntimeProjectionHandle())
    const existingDispose = mountedByAgent.get(agent.id)

    if (!wantsAgy) {
      if (existingDispose) {
        mountedByAgent.delete(agent.id)
        try {
          existingDispose()
        } catch {
          // ignore
        }
      }
      return
    }

    if (existingDispose) return

    // Inject `commands` on `agent.ctx` so registrations belong to this agent's ScopedLayer!
    const injectFn = (agent.ctx as {
      inject?: (deps: string[], fn: (scopedCtx: Context) => void) => { dispose?: () => void }
    }).inject
    if (typeof injectFn === 'function') {
      const scope = injectFn.call(agent.ctx, ['commands'], (cmdCtx: Context) => {
        const commands = getOptionalService<CommandRuntimeLike>(cmdCtx, 'commands')
        if (!commands || typeof commands.register !== 'function') return
        registerScopedCommands(cmdCtx, commands, agent)
      })
      const cleanup = (): void => {
        try {
          scope?.dispose?.()
        } catch {
          // ignore
        }
      }
      mountedByAgent.set(agent.id, cleanup)
    } else {
      const commands = getOptionalService<CommandRuntimeLike>(agent.ctx, 'commands')
      if (!commands || typeof commands.register !== 'function') return
      const unregs = registerScopedCommands(agent.ctx, commands, agent)
      mountedByAgent.set(agent.id, () => {
        for (const u of unregs.reverse()) {
          try {
            u()
          } catch {
            // ignore
          }
        }
      })
    }
  }

  const applyModeAndTurbo = async (
    agent: Agent,
    mode: AcpSessionMode,
    turbo: boolean | undefined,
    signal?: AbortSignal,
  ): Promise<void> => {
    setSessionDesiredAcpMode(agent.id, mode)
    if (turbo !== undefined) {
      setSessionTurboAutoApprove(agent.id, turbo)
    }
    appendPlanModeEvent(agent, mode === 'plan')

    const { link, acpSessionId } = await resolveActiveLinkAndSession(pool, sessionStore, agent.id, signal)
    if (link && acpSessionId) {
      await link.setSessionMode(acpSessionId, mode, signal).catch((err) => {
        ctx.logger.warn(`dsh-agy-acp: setSessionMode(${mode}) failed for ${agent.id}:`, err)
      })
    }
  }

  const registerScopedCommands = (
    cmdCtx: Context,
    commands: CommandRuntimeLike,
    targetAgent: Agent,
  ): Array<() => void> => {
    const regDisposers: Array<() => void> = []

    const registerOne = (def: CommandDefinitionLike): void => {
      try {
        const off = commands.register(def)
        regDisposers.push(off)
        cmdCtx.effect?.(() => off, `dsh-agy-acp: command /${def.name}`)
      } catch (err) {
        ctx.logger.warn(`dsh-agy-acp: failed to register scoped /${def.name}:`, err)
      }
    }

    // 1. Shadow /plan -> sync ACP session mode ('plan' / 'default') + DSH `plan/mode` event
    registerOne({
      definitionId: brandString('@deepseek-ai/dsh-plan-mode'),
      name: 'plan',
      description: 'Enter or leave Antigravity Plan mode',
      input: { hint: '[off|message]', attachments: true },
      handler: async ({ agent, rawInput, attachments, signal }) => {
        const trimmed = rawInput.trim()
        const lower = trimmed.toLowerCase()
        if (lower === 'off' && attachments.length > 0) {
          return { kind: 'error', text: 'Attachments cannot accompany /plan off.' }
        }
        if (lower === 'off') {
          await applyModeAndTurbo(agent, 'default', undefined, signal)
          return { kind: 'success', text: 'Antigravity Plan mode off (default mode).' }
        }

        await applyModeAndTurbo(agent, 'plan', undefined, signal)
        if ((trimmed !== '' && lower !== 'on') || attachments.length > 0) {
          agent.followup(createUserMessage({
            content: [
              ...(attachments as never[]),
              ...(trimmed === '' || lower === 'on' ? [] : [{ type: 'text' as const, text: trimmed }]),
            ],
            source: { kind: 'user' },
          }))
        }
        return {
          kind: 'success',
          text: 'Antigravity Plan mode on (read-only planning). Use /plan off to leave.',
        }
      },
    })

    // 2. Shadow /goal -> direct pass-through to Antigravity native /goal (bypasses DSH goal-round-driver)
    registerOne({
      definitionId: brandString('@deepseek-ai/dsh-command-goal'),
      name: 'goal',
      description: 'Forward /goal directly to Antigravity native goal runner',
      input: { hint: '<objective>', attachments: true },
      handler: ({ agent, rawInput, attachments }) => {
        const trimmed = rawInput.trim()
        if (!trimmed && attachments.length === 0) {
          return {
            kind: 'error',
            text: 'Usage: /goal <objective> (sent directly to Antigravity native /goal).',
          }
        }
        const promptLine = trimmed ? `/goal ${trimmed}` : '/goal'
        agent.followup(createUserMessage({
          content: [
            ...(attachments as never[]),
            { type: 'text', text: promptLine },
          ],
          source: { kind: 'user' },
        }))
        return {
          kind: 'success',
          text: `Forwarded to Antigravity native ${promptLine}`,
        }
      },
    })

    // 3. Shadow /permission -> default | accept-edits | plan | turbo (plus DSH presets)
    registerOne({
      definitionId: brandString('@deepseek-ai/dsh-permission-presets'),
      name: 'permission',
      description: 'Switch Antigravity permission mode (default, accept-edits, plan, turbo)',
      input: { hint: '<default|accept-edits|plan|turbo>' },
      handler: async ({ agent, rawInput, signal }) => {
        const arg = rawInput.trim().toLowerCase()
        if (!arg) {
          const mode = getSessionDesiredAcpMode(agent.id, agent, config)
          const saved = sessionStore.get(agent.id)
          const liveMode = saved?.acpSessionId ? getAcpSessionMode(saved.acpSessionId) : mode
          return {
            kind: 'success',
            text: `Antigravity permission mode: ${liveMode} (available: default, accept-edits, plan, turbo)`,
          }
        }

        const presetsSvc = getOptionalService<{
          names?: readonly string[]
          resolve?(name: string): { sandbox: string; approval: string }
          set?(session: Agent['session'], name: string): void
        }>(ctx, 'permissionPresets')

        if (arg === 'turbo' || arg === 'danger-full-access') {
          if (presetsSvc?.names?.includes('danger-full-access')) {
            try {
              presetsSvc.set?.(agent.session, 'danger-full-access')
            } catch {
              // ignore if projection not ready
            }
          }
          await applyModeAndTurbo(agent, 'accept-edits', true, signal)
          return {
            kind: 'success',
            text: 'Antigravity Turbo mode enabled (accept-edits + auto-approve; system denylist still enforced).',
          }
        }

        if (arg === 'default' || arg === 'workspace-write') {
          if (presetsSvc?.names?.includes('workspace-write')) {
            try {
              presetsSvc.set?.(agent.session, 'workspace-write')
            } catch {
              // ignore
            }
          }
          await applyModeAndTurbo(agent, 'default', false, signal)
          return {
            kind: 'success',
            text: 'Antigravity permission set to default (ask on approval).',
          }
        }

        if (arg === 'accept-edits') {
          if (presetsSvc?.names?.includes('workspace-write')) {
            try {
              presetsSvc.set?.(agent.session, 'workspace-write')
            } catch {
              // ignore
            }
          }
          await applyModeAndTurbo(agent, 'accept-edits', false, signal)
          return {
            kind: 'success',
            text: 'Antigravity permission set to accept-edits (edits auto-approved; commands ask).',
          }
        }

        if (arg === 'plan' || arg === 'read-only') {
          await applyModeAndTurbo(agent, 'plan', false, signal)
          return {
            kind: 'success',
            text: 'Antigravity permission set to plan (read-only planning).',
          }
        }

        if (presetsSvc?.names?.includes(arg) && typeof presetsSvc.resolve === 'function') {
          try {
            const spec = presetsSvc.resolve(arg)
            presetsSvc.set?.(agent.session, arg)
            if (spec.sandbox === 'danger-full-access' && spec.approval === 'never') {
              await applyModeAndTurbo(agent, 'accept-edits', true, signal)
              return { kind: 'success', text: `Antigravity permission preset "${arg}" (turbo auto-approve)` }
            }
            if (spec.sandbox === 'read-only') {
              await applyModeAndTurbo(agent, 'plan', false, signal)
              return { kind: 'success', text: `Antigravity permission preset "${arg}" (plan mode)` }
            }
            await applyModeAndTurbo(agent, 'default', false, signal)
            return { kind: 'success', text: `Antigravity permission preset "${arg}" (default ask)` }
          } catch (err) {
            return { kind: 'error', text: err instanceof Error ? err.message : String(err) }
          }
        }

        return {
          kind: 'error',
          text: `Unknown permission mode "${arg}". Available: default, accept-edits, plan, turbo.`,
        }
      },
    })

    return regDisposers
  }

  // Sync DSH Composer permission dropdown changes (`permissionPresets.set` / `sandbox/mode` / `approval/policy`)
  disposers.push(
    ctx.on('session/event', (session, event) => {
      const evtType: string = event.type
      if (evtType === 'model/selection') {
        const agent = agentLookup.get(session.id)
        if (agent) {
          const sel = event.data as { provider?: string } | undefined
          syncAgentCommands(agent, sel?.provider)
        }
        return
      }
      if (evtType === 'permission/preset' || evtType === 'sandbox/mode' || evtType === 'approval/policy') {
        const agent = agentLookup.get(session.id)
        if (!agent || !isAgentOnAgy(agent, getRuntimeProjectionHandle())) return

        const snapshotEvents = (session as { snapshotEvents?: () => readonly { type?: string; data?: Record<string, unknown> }[] }).snapshotEvents
        if (typeof snapshotEvents !== 'function') return
        let sandbox: unknown
        let approval: unknown
        let preset: unknown
        for (const evt of snapshotEvents.call(session)) {
          if (evt.type === 'sandbox/mode') sandbox = evt.data?.mode
          else if (evt.type === 'approval/policy') approval = evt.data?.policy
          else if (evt.type === 'permission/preset') preset = evt.data?.preset
        }

        if (sandbox === 'danger-full-access' && approval === 'never') {
          setSessionTurboAutoApprove(agent.id, true)
          setSessionDesiredAcpMode(agent.id, 'accept-edits')
          const saved = sessionStore.get(agent.id)
          const link = getActiveAcpLink()
          if (saved?.acpSessionId && link) {
            void link.setSessionMode(saved.acpSessionId, 'accept-edits').catch(() => {})
          }
        } else if (sandbox === 'read-only') {
          setSessionTurboAutoApprove(agent.id, false)
          setSessionDesiredAcpMode(agent.id, 'plan')
          const saved = sessionStore.get(agent.id)
          const link = getActiveAcpLink()
          if (saved?.acpSessionId && link) {
            void link.setSessionMode(saved.acpSessionId, 'plan').catch(() => {})
          }
        } else if (sandbox === 'workspace-write' || preset === 'workspace-write') {
          setSessionTurboAutoApprove(agent.id, false)
          setSessionDesiredAcpMode(agent.id, 'default')
          const saved = sessionStore.get(agent.id)
          const link = getActiveAcpLink()
          if (saved?.acpSessionId && link) {
            void link.setSessionMode(saved.acpSessionId, 'default').catch(() => {})
          }
        }
      }
    }),
  )

  disposers.push(
    ctx.on('agent/created', ({ agent }) => {
      agentLookup.set(agent.id, agent)
      syncAgentCommands(agent)
      return undefined
    }),
  )

  disposers.push(
    ctx.on('agent/disposed', ({ agent }) => {
      agentLookup.delete(agent.id)
      const off = mountedByAgent.get(agent.id)
      if (off) {
        mountedByAgent.delete(agent.id)
        try {
          off()
        } catch {
          // ignore
        }
      }
      clearSessionCommandState(agent.id)
    }),
  )

  const agentsSvc = getOptionalService<{ list?: () => readonly Agent[] }>(ctx, 'agents')
  for (const existing of agentsSvc?.list?.() ?? []) {
    agentLookup.set(existing.id, existing)
    syncAgentCommands(existing)
  }

  // Wrap `ctx.sessionSkillCatalog.list` (same pattern as rpc-gate wrapping `sessionController.selectModel`)
  // so `agy-acp` sessions (live, cold-loaded, or blank with agy default) see ONLY AGY native commands/skills.
  const isAgySessionId = async (sessionId: string): Promise<boolean> => {
    const live = agentLookup.get(sessionId)
      ?? getOptionalService<{ get?(id: unknown): Agent | undefined }>(ctx, 'agents')?.get?.(sessionId)
    if (live) {
      const sel = live.model.current()
      if (sel) return familyOfProvider(sel.provider) === 'agy-acp'
      const proj = getRuntimeProjectionHandle()?.stateOf(live.session)
      if (proj?.family !== null && proj?.family !== undefined) return proj.family === 'agy-acp'
    }

    if (sessionStore.get(sessionId) !== undefined || observedAgySessions.has(sessionId)) {
      return true
    }

    const sessionQuery = getOptionalService<{
      observeSession?: (id: string) => Promise<{
        projections?: { values?: Record<string, unknown> }
        [Symbol.dispose]?: () => void
      }>
    }>(ctx, 'sessionQuery')
    if (sessionQuery && typeof sessionQuery.observeSession === 'function') {
      try {
        const obs = await sessionQuery.observeSession(sessionId)
        try {
          const values = obs.projections?.values
          const rt = values?.agyAcpRuntime as { family?: unknown } | undefined
          if (rt?.family === 'agy-acp') return true
          if (rt?.family === 'dsh') return false
        } finally {
          obs[Symbol.dispose]?.()
        }
      } catch {
        // ignore if session not found; delegate to original
      }
    }

    // Blank session with no model selection yet -> consult agentDefaultModel
    const defaultsSvc = getOptionalService<{
      currentSelection?(): { provider?: string } | undefined
    }>(ctx, 'agentDefaultModel')
    const defProvider = defaultsSvc?.currentSelection?.()?.provider
    if (defProvider) {
      return familyOfProvider(defProvider) === 'agy-acp'
    }
    return false
  }

  const injectSkillCatalog = (ctx as {
    inject?: (deps: string[], fn: (c: Context) => void) => { dispose?: () => void }
  }).inject
  if (typeof injectSkillCatalog === 'function') {
    const skillScope = injectSkillCatalog.call(ctx, ['sessionSkillCatalog'], (scopedCtx: Context) => {
      const catalog = getOptionalService<SessionSkillCatalogLike>(scopedCtx, 'sessionSkillCatalog')
      if (!catalog || typeof catalog.list !== 'function') return

      const originalList = catalog.list
      const wrappedList = async function (
        this: unknown,
        request: { readonly sessionId: string },
        signal: AbortSignal,
      ): Promise<{ readonly skills: readonly SkillListEntry[] }> {
        const sessionId = typeof request?.sessionId === 'string' ? request.sessionId : ''
        if (sessionId && await isAgySessionId(sessionId)) {
          const acpSessionId = sessionStore.get(sessionId)?.acpSessionId
          let commands = getLatestAcpCommands(acpSessionId)
          if (commands.length === 0) {
            try {
              const info = await pool.probeBinary()
              if (info.installed) {
                await pool.discoverModels(process.cwd(), signal)
                commands = getLatestAcpCommands(acpSessionId)
              }
            } catch {
              // Return empty AGY skills rather than leaking ~/.dsh/skills.
            }
          }
          return { skills: mapAgyCommandsToSkillEntries(commands) }
        }
        return originalList.call(this, request, signal)
      }

      catalog.list = wrappedList as typeof catalog.list
      scopedCtx.effect(() => () => {
        if (catalog.list === wrappedList) {
          catalog.list = originalList
        }
      }, 'dsh-agy-acp: sessionSkillCatalog wrapper')
    })
    if (skillScope?.dispose) {
      disposers.push(() => void skillScope.dispose?.())
    }
  }

  return () => {
    for (const d of disposers.splice(0).reverse()) {
      try {
        d()
      } catch {
        // ignore
      }
    }
    for (const off of mountedByAgent.values()) {
      try {
        off()
      } catch {
        // ignore
      }
    }
    mountedByAgent.clear()
    agentLookup.clear()
  }
}
