/** Session mode state, skill mapping, and ACP link resolution helpers for AcpCommandBridge. */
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


export const DSH_COMMAND_GROUP_NAMES = new Set([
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

export interface CommandInvocationLike {
  readonly commandId: unknown
  readonly agent: Agent
  readonly rawInput: string
  readonly attachments: readonly unknown[]
  readonly signal: AbortSignal
}

export interface CommandDefinitionLike {
  readonly definitionId?: unknown
  readonly name: string
  readonly description: string
  readonly input?: { readonly hint: string; readonly attachments?: boolean }
  readonly recordInput?: boolean
  readonly handler: (invocation: CommandInvocationLike) => { kind: 'success' | 'error'; text?: string } | Promise<{ kind: 'success' | 'error'; text?: string }>
}

export interface CommandRuntimeLike {
  register(definition: CommandDefinitionLike): () => void
}

export interface SkillListEntry {
  readonly path?: string
  readonly name: string
  readonly description: string
  readonly whenToUse?: string
  readonly modelInvocable: boolean
}

export interface SessionSkillCatalogLike {
  list(request: { readonly sessionId: string }, signal: AbortSignal): Promise<{ readonly skills: readonly SkillListEntry[] }>
}

export function appendPlanModeEvent(agent: Agent, active: boolean): void {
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

export function isAgentOnAgy(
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

export async function resolveActiveLinkAndSession(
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
