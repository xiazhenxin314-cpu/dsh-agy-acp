/**
 * Host-side automatic AGY command/skill discovery with async skill-root
 * fingerprinting, per-cwd revision tracking, and cooldown-guarded re-probing.
 *
 * @module host/commands/agy-command-discovery
 */
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AcpSessionMode } from '../../shared/constants.js'
import type { AgyAvailableCommand, AgyCommandsSnapshot } from '../../shared/contracts.js'
import {
  getAcpCommandsRevision,
  getAcpSessionAvailableModes,
  getAcpSessionMode,
  hasObservedAcpCommands,
} from '../acp/agent-link.js'
import type { AgyProcessPool } from '../acp/process-pool.js'
import type { AcpSessionStore } from '../acp/session-store.js'
import type { AgyAcpPluginConfig } from '../config.js'
import { getOptionalService } from '../service-lookup.js'
import { filterAgySkillCommands } from './command-helpers.js'
import { isAgySessionId } from './skill-catalog.js'

const DEFAULT_REFRESH_COOLDOWN_MS = 5_000
const MAX_TRACKED_CWDS = 64

export interface SkillRootsFingerprint {
  readonly globalFp: string
  readonly workspaceFp: string
  readonly hasWorkspaceSkills: boolean
}

export interface AgyCommandDiscoveryDeps {
  readonly ctx: Context
  readonly config: AgyAcpPluginConfig
  readonly pool: AgyProcessPool
  readonly sessionStore: AcpSessionStore
  readonly observedAgySessions: ReadonlySet<string>
  readonly getDesiredModeForSession?: (sessionId: string) => AcpSessionMode
  readonly cooldownMs?: number
  readonly homeDir?: string
  readonly now?: () => number
  readonly computeFingerprint?: (cwd: string | undefined) => Promise<SkillRootsFingerprint>
}

interface CwdDiscoveryState {
  globalFp: string
  workspaceFp: string
  lastAttemptAt: number
  refreshedRevision: number
  commands?: readonly AgyAvailableCommand[]
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  if (!signal) return promise
  if (signal.aborted) return Promise.resolve(undefined)
  return new Promise<T | undefined>((resolve, reject) => {
    const onAbort = () => resolve(undefined)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(signal.aborted ? undefined : value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        if (signal.aborted) resolve(undefined)
        else reject(err)
      },
    )
  })
}

async function statMtime(path: string): Promise<string> {
  try {
    const info = await stat(path)
    return `${Math.trunc(info.mtimeMs)}`
  } catch {
    return 'missing'
  }
}

async function fingerprintSkillDir(root: string, includePluginSubdirs: boolean): Promise<{ fp: string; present: boolean }> {
  const rootMtime = await statMtime(root)
  if (rootMtime === 'missing') return { fp: `${root}:missing`, present: false }
  let names: string[] = []
  try {
    const entries = await readdir(root, { withFileTypes: true })
    names = entries
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink() || entry.name.endsWith('.md'))
      .map((entry) => entry.name)
      .sort()
  } catch {
    return { fp: `${root}:${rootMtime}:unreadable`, present: true }
  }
  const childParts = await Promise.all(names.map(async (name) => {
    const child = join(root, name)
    const childMtime = await statMtime(child)
    if (!includePluginSubdirs) {
      const skillMtime = await statMtime(join(child, 'SKILL.md'))
      return `${name}=${childMtime}:${skillMtime}`
    }
    const skillsDir = join(child, 'skills')
    const skillsDirMtime = await statMtime(skillsDir)
    if (skillsDirMtime === 'missing') return `${name}=${childMtime}`
    let nested: string[] = []
    try {
      nested = (await readdir(skillsDir)).sort()
    } catch {
      return `${name}=${childMtime}:${skillsDirMtime}`
    }
    const nestedParts = await Promise.all(nested.map(async (sub) => {
      const subDir = join(skillsDir, sub)
      return `${sub}=${await statMtime(subDir)}:${await statMtime(join(subDir, 'SKILL.md'))}`
    }))
    return `${name}=${childMtime}:${skillsDirMtime}[${nestedParts.join(',')}]`
  }))
  return { fp: `${root}:${rootMtime}(${childParts.join(';')})`, present: true }
}

export async function computeDefaultSkillRootsFingerprint(
  home: string,
  cwd: string | undefined,
): Promise<SkillRootsFingerprint> {
  const globalRoots: Array<readonly [string, boolean]> = [
    [join(home, '.gemini', 'config', 'skills'), false],
    [join(home, '.gemini', 'config', 'plugins'), true],
    [join(home, '.agents', 'skills'), false],
  ]
  const workspaceRoots: Array<readonly [string, boolean]> = cwd
    ? [
        [join(cwd, '.agents', 'skills'), false],
        [join(cwd, '.gemini', 'skills'), false],
      ]
    : []

  const [globalRes, wsRes] = await Promise.all([
    Promise.all(globalRoots.map(([dir, isPlugin]) => fingerprintSkillDir(dir, isPlugin))),
    Promise.all(workspaceRoots.map(([dir, isPlugin]) => fingerprintSkillDir(dir, isPlugin))),
  ])

  return {
    globalFp: globalRes.map((r) => r.fp).join('|'),
    workspaceFp: wsRes.map((r) => r.fp).join('|'),
    hasWorkspaceSkills: wsRes.some((r) => r.present),
  }
}

function resolveSessionCwd(deps: AgyCommandDiscoveryDeps, sessionId: string): string {
  const agentsSvc = getOptionalService<{ get?(id: unknown): Agent | undefined }>(deps.ctx, 'agents')
  const agent = sessionId ? agentsSvc?.get?.(sessionId) : undefined
  const workingDirSvc = getOptionalService<{ get?(session: unknown): string | undefined }>(deps.ctx, 'workingDirectory')
  if (agent && workingDirSvc && typeof workingDirSvc.get === 'function') {
    try {
      const live = workingDirSvc.get(agent.session)?.trim()
      if (live) return live
    } catch {
      // Fall through to header/store cwd.
    }
  }
  const headerCwd = (agent?.session as { header?: { cwd?: unknown } } | undefined)?.header?.cwd
  if (typeof headerCwd === 'string' && headerCwd.trim()) return headerCwd.trim()
  const recordCwd = sessionId ? deps.sessionStore.get(sessionId)?.cwd?.trim() : undefined
  if (recordCwd) return recordCwd
  return process.cwd()
}

export interface AgyCommandDiscovery {
  captureBaseline(cwd?: string): Promise<void>
  getCommandsSnapshot(sessionId: string, signal?: AbortSignal): Promise<AgyCommandsSnapshot>
}

export function createAgyCommandDiscovery(deps: AgyCommandDiscoveryDeps): AgyCommandDiscovery {
  const cooldownMs = deps.cooldownMs ?? DEFAULT_REFRESH_COOLDOWN_MS
  const now = deps.now ?? Date.now
  const home = deps.homeDir ?? homedir()
  const computeFp = deps.computeFingerprint ?? ((cwd) => computeDefaultSkillRootsFingerprint(home, cwd))

  let lastInitialAttemptAt = 0
  const cwdStates = new Map<string, CwdDiscoveryState>()
  const inFlightByCwd = new Map<string, Promise<void>>()

  const setCwdState = (cwd: string, state: CwdDiscoveryState): void => {
    if (!cwdStates.has(cwd) && cwdStates.size >= MAX_TRACKED_CWDS) {
      const oldest = cwdStates.keys().next().value
      if (oldest !== undefined) cwdStates.delete(oldest)
    }
    cwdStates.set(cwd, state)
  }

  const runRefresh = async (
    cwd: string,
    fp: SkillRootsFingerprint,
    preferInitialDiscovery: boolean,
    signal?: AbortSignal,
  ): Promise<void> => {
    if (signal?.aborted) return
    const existing = inFlightByCwd.get(cwd)
    if (existing) {
      await raceWithAbort(existing, signal)
      return
    }
    const task = (async () => {
      const attemptAt = now()
      lastInitialAttemptAt = attemptAt
      const prev = cwdStates.get(cwd)
      setCwdState(cwd, {
        globalFp: prev?.globalFp ?? fp.globalFp,
        workspaceFp: prev?.workspaceFp ?? fp.workspaceFp,
        lastAttemptAt: attemptAt,
        refreshedRevision: prev?.refreshedRevision ?? 0,
        ...(prev?.commands ? { commands: prev.commands } : {}),
      })
      try {
        const info = await deps.pool.probeBinary()
        if (!info.installed) return
        if (preferInitialDiscovery) {
          await deps.pool.discoverModels(cwd)
          if (hasObservedAcpCommands() || deps.pool.currentLink()?.hasCachedAvailableCommands()) {
            const cmds = deps.pool.currentLink()?.getCachedAvailableCommands()
            setCwdState(cwd, {
              globalFp: fp.globalFp,
              workspaceFp: fp.workspaceFp,
              lastAttemptAt: attemptAt,
              refreshedRevision: getAcpCommandsRevision(),
              ...(cmds ? { commands: cmds } : {}),
            })
            return
          }
        }
        const commands = await deps.pool.refreshCommands(cwd)
        setCwdState(cwd, {
          globalFp: fp.globalFp,
          workspaceFp: fp.workspaceFp,
          lastAttemptAt: attemptAt,
          refreshedRevision: getAcpCommandsRevision(),
          commands,
        })
      } catch {
        // Keep last good commands on transient probe error; cooldown prevents hammering.
      }
    })().finally(() => {
      if (inFlightByCwd.get(cwd) === task) inFlightByCwd.delete(cwd)
    })
    inFlightByCwd.set(cwd, task)
    await raceWithAbort(task, signal)
  }

  const captureBaseline = async (cwd = process.cwd()): Promise<void> => {
    try {
      const fp = await computeFp(cwd)
      const ts = now()
      lastInitialAttemptAt = ts
      if (!cwdStates.has(cwd)) {
        const link = deps.pool.currentLink()
        const cached = link?.hasCachedAvailableCommands() ? link.getCachedAvailableCommands() : undefined
        setCwdState(cwd, {
          globalFp: fp.globalFp,
          workspaceFp: fp.workspaceFp,
          lastAttemptAt: ts,
          refreshedRevision: cached ? getAcpCommandsRevision() : 0,
          ...(cached ? { commands: cached } : {}),
        })
      }
    } catch {
      // Best-effort baseline capture.
    }
  }

  const getCommandsSnapshot = async (sessionId: string, signal?: AbortSignal): Promise<AgyCommandsSnapshot> => {
    const record = sessionId ? deps.sessionStore.get(sessionId) : undefined
    const link = deps.pool.currentLink()
    const ownedAcpSessionId = record?.acpSessionId && link
      && (record.linkIdentity === undefined || record.linkIdentity === link.identity)
      ? record.acpSessionId
      : null

    const mode = ownedAcpSessionId
      ? getAcpSessionMode(ownedAcpSessionId)
      : sessionId && deps.getDesiredModeForSession
        ? deps.getDesiredModeForSession(sessionId)
        : (deps.config.acpPermissionMode?.get?.() ?? 'default')
    const availableModes = getAcpSessionAvailableModes(ownedAcpSessionId ?? undefined)

    if (!sessionId || !isAgySessionId({
      ctx: deps.ctx,
      pool: deps.pool,
      sessionStore: deps.sessionStore,
      observedAgySessions: deps.observedAgySessions,
    }, sessionId)) {
      return {
        sessionId,
        acpSessionId: null,
        commands: [],
        skills: [],
        commandsRevision: getAcpCommandsRevision(),
        mode,
        availableModes,
      }
    }

    const cwd = resolveSessionCwd(deps, sessionId)
    const fp = await computeFp(cwd)
    if (signal?.aborted) {
      return {
        sessionId,
        acpSessionId: ownedAcpSessionId,
        commands: [],
        skills: [],
        commandsRevision: getAcpCommandsRevision(),
        mode,
        availableModes,
      }
    }

    let state = cwdStates.get(cwd)
    const currentNow = now()
    const noCommandsYet = !hasObservedAcpCommands() && !(link?.hasCachedAvailableCommands())

    if (noCommandsYet) {
      if (currentNow - lastInitialAttemptAt >= cooldownMs || state === undefined) {
        await runRefresh(cwd, fp, true, signal)
      }
    } else if (state === undefined) {
      if (ownedAcpSessionId && link?.hasSessionCommands(ownedAcpSessionId)) {
        state = {
          globalFp: fp.globalFp,
          workspaceFp: fp.workspaceFp,
          lastAttemptAt: 0,
          refreshedRevision: link.getSessionCommandsRevision(ownedAcpSessionId),
          commands: link.getSessionCommands(ownedAcpSessionId),
        }
        setCwdState(cwd, state)
      } else {
        await runRefresh(cwd, fp, false, signal)
      }
    } else {
      const fpChanged = state.globalFp !== fp.globalFp
        || state.workspaceFp !== fp.workspaceFp
        || state.commands === undefined
      if (fpChanged && currentNow - state.lastAttemptAt >= cooldownMs) {
        await runRefresh(cwd, fp, false, signal)
      }
    }

    const activeLink = deps.pool.currentLink()
    const updatedState = cwdStates.get(cwd)
    let commands: readonly AgyAvailableCommand[]
    if (ownedAcpSessionId && activeLink?.hasSessionCommands(ownedAcpSessionId)) {
      const sessionRev = activeLink.getSessionCommandsRevision(ownedAcpSessionId)
      if (updatedState?.commands && updatedState.refreshedRevision > sessionRev) {
        commands = updatedState.commands
      } else {
        commands = activeLink.getSessionCommands(ownedAcpSessionId)
      }
    } else if (updatedState?.commands) {
      commands = updatedState.commands
    } else {
      commands = []
    }

    return {
      sessionId,
      acpSessionId: ownedAcpSessionId,
      commands,
      skills: filterAgySkillCommands(commands),
      commandsRevision: getAcpCommandsRevision(),
      mode,
      availableModes,
    }
  }

  return { captureBaseline, getCommandsSnapshot }
}
