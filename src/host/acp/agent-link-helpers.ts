/** Pure ACP config/command/tier parsers and active link registry helpers. */
import {
  AGENT_METHODS,
  CLIENT_METHODS,
  PROTOCOL_VERSION,
  client,
  ndJsonStream,
  type AvailableCommand,
  type ClientConnection,
  type ContentBlock,
  type InitializeResponse,
  type LoadSessionResponse,
  type McpServer,
  type NewSessionResponse,
  type PromptResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type SessionConfigSelectGroup,
  type SessionConfigSelectOption,
  type SessionModeState,
  type SessionUpdate,
  type SetSessionConfigOptionResponse,
} from '@agentclientprotocol/sdk'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { Readable, Writable } from 'node:stream'
import {
  ACP_SESSION_MODES,
  contextWindowForAgyModel,
  PLUGIN_ID,
  type AcpSessionMode,
} from '../../shared/constants.js'
import type { AgyAdvertisedModel, AgyAvailableCommand } from '../../shared/contracts.js'

import type { AcpAgentLink } from './agent-link.js'

export interface SessionCallbacks {
  onUpdate(update: SessionUpdate): void
  onPermission(req: RequestPermissionRequest, signal: AbortSignal): Promise<RequestPermissionResponse>
}

export interface AcpCatalogState {
  models: readonly AgyAdvertisedModel[]
  modelOptionId: string | null
  thoughtOptionId: string | null
  modeOptionId: string | null
}

export interface ObservedModelEffort {
  readonly efforts: readonly { readonly id: string; readonly name: string }[]
  readonly defaultEffort?: string
}

export interface AgyTierInfo {
  readonly id: string | null
  readonly name: string | null
}

export interface SessionOpenOptions {
  readonly mcpServers?: McpServer[]
  readonly systemPromptAppend?: string
  readonly signal?: AbortSignal
}

export const activeLinks = new Set<AcpAgentLink>()
const tierObservers = new Set<(tier: AgyTierInfo | null) => void>()
let lastObservedTier: AgyTierInfo | null = null
let commandsRevision = 0
let hasObservedCommands = false
export let lastObservedCommands: readonly AgyAvailableCommand[] = []

export function getObservedAgyTier(): AgyTierInfo | null {
  return lastObservedTier ? { ...lastObservedTier } : null
}

export function clearObservedAgyTier(): void {
  lastObservedTier = null
  for (const observer of [...tierObservers]) {
    try {
      observer(null)
    } catch {
      // isolate listener failures
    }
  }
}

export function subscribeObservedAgyTier(observer: (tier: AgyTierInfo | null) => void): () => void {
  tierObservers.add(observer)
  return () => {
    tierObservers.delete(observer)
  }
}

export function getActiveAcpLink(): AcpAgentLink | undefined {
  for (const link of activeLinks) {
    if (!link.closed) return link
  }
  return undefined
}

export function getLatestAcpCommands(acpSessionId?: string): readonly AgyAvailableCommand[] {
  const link = getActiveAcpLink()
  if (link) {
    if (acpSessionId && link.hasSessionCommands(acpSessionId)) {
      return link.getSessionCommands(acpSessionId)
    }
    if (link.hasCachedAvailableCommands()) {
      return link.getCachedAvailableCommands()
    }
  }
  return lastObservedCommands
}

export function getAcpSessionMode(acpSessionId?: string): AcpSessionMode {
  if (!acpSessionId) return 'default'
  const link = getActiveAcpLink()
  return link ? link.getSessionMode(acpSessionId) : 'default'
}

export function getAcpSessionAvailableModes(acpSessionId?: string): readonly AcpSessionMode[] {
  const link = getActiveAcpLink()
  if (link && acpSessionId) return link.getSessionAvailableModes(acpSessionId)
  return [...ACP_SESSION_MODES]
}

export async function closeAllActiveAcpLinks(): Promise<void> {
  await Promise.all([...activeLinks].map((link) => link.close().catch(() => {})))
}

export function recordObservedTier(tier: AgyTierInfo): void {
  lastObservedTier = tier
  for (const observer of [...tierObservers]) {
    try {
      observer({ ...tier })
    } catch {
      // isolate listener failures
    }
  }
}

export function extractTierFromMeta(meta: unknown): AgyTierInfo | undefined {
  if (!meta || typeof meta !== 'object') return undefined
  const agy = (meta as { antigravity?: unknown }).antigravity
  if (!agy || typeof agy !== 'object') return undefined
  const tier = (agy as { tier?: unknown }).tier
  if (typeof tier === 'string') {
    const trimmed = tier.trim()
    return trimmed ? { id: null, name: trimmed } : undefined
  }
  if (!tier || typeof tier !== 'object') return undefined
  const rawId = (tier as { id?: unknown }).id
  const rawName = (tier as { name?: unknown }).name
  const id = typeof rawId === 'string' && rawId.trim() ? rawId.trim() : null
  const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : null
  return id !== null || name !== null ? { id, name } : undefined
}

export function normalizeOpenOptions(
  signalOrOptions?: AbortSignal | SessionOpenOptions,
  maybeSignal?: AbortSignal,
): SessionOpenOptions {
  if (signalOrOptions && typeof signalOrOptions === 'object' && 'aborted' in signalOrOptions) {
    return { signal: signalOrOptions as AbortSignal }
  }
  const opts = (signalOrOptions as SessionOpenOptions | undefined) ?? {}
  const signal = opts.signal ?? maybeSignal
  return signal ? { ...opts, signal } : opts
}

export function flattenSelectOptions(
  options: Array<SessionConfigSelectOption> | Array<SessionConfigSelectGroup>,
): SessionConfigSelectOption[] {
  const flat: SessionConfigSelectOption[] = []
  for (const item of options) {
    if ('options' in item && Array.isArray(item.options)) {
      flat.push(...item.options)
    } else if ('value' in item) {
      flat.push(item as SessionConfigSelectOption)
    }
  }
  return flat
}

export function normalizeAcpSessionMode(raw: unknown): AcpSessionMode {
  if (typeof raw === 'string' && (ACP_SESSION_MODES as readonly string[]).includes(raw)) {
    return raw as AcpSessionMode
  }
  return 'default'
}

export function normalizeAvailableCommands(raw: readonly AvailableCommand[] | undefined | null): AgyAvailableCommand[] {
  if (!Array.isArray(raw)) return []
  const out: AgyAvailableCommand[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item.name !== 'string') continue
    const name = item.name.trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    const description = typeof item.description === 'string' ? item.description.trim() : ''
    const hint = typeof item.input?.hint === 'string' && item.input.hint.trim()
      ? item.input.hint.trim()
      : undefined
    out.push({
      name,
      description,
      ...(hint ? { inputHint: hint } : {}),
    })
  }
  return out
}

export function extractCatalogFromConfigOptions(
  configOptions: readonly SessionConfigOption[] | null | undefined,
  knownWindows?: ReadonlyMap<string, number>,
  knownEfforts?: Map<string, ObservedModelEffort>,
): AcpCatalogState {
  if (!configOptions || configOptions.length === 0) {
    return { models: [], modelOptionId: null, thoughtOptionId: null, modeOptionId: null }
  }

  let modelOpt: (SessionConfigOption & { type: 'select' }) | undefined
  let thoughtOpt: (SessionConfigOption & { type: 'select' }) | undefined
  let modeOpt: (SessionConfigOption & { type: 'select' }) | undefined

  for (const opt of configOptions) {
    if (opt.type !== 'select') continue
    if (opt.category === 'model' || opt.id === 'model') modelOpt = opt
    else if (opt.category === 'thought_level' || opt.id === 'thought_level') thoughtOpt = opt
    else if (opt.category === 'mode' || opt.id === 'mode') modeOpt = opt
  }

  const currentEfforts = thoughtOpt
    ? flattenSelectOptions(thoughtOpt.options).map((o) => ({ id: o.value, name: o.name }))
    : []
  const currentDefaultEffort = thoughtOpt?.currentValue || undefined
  const currentModelId = typeof modelOpt?.currentValue === 'string' && modelOpt.currentValue
    ? modelOpt.currentValue
    : undefined

  if (knownEfforts && currentModelId) {
    knownEfforts.set(currentModelId, {
      efforts: currentEfforts,
      ...(currentDefaultEffort ? { defaultEffort: currentDefaultEffort } : {}),
    })
  }

  const flatModels = modelOpt ? flattenSelectOptions(modelOpt.options) : []
  const models: AgyAdvertisedModel[] = flatModels.map((o) => {
    let modelEffort: ObservedModelEffort | undefined
    if (knownEfforts) {
      modelEffort = knownEfforts.get(o.value)
    } else if (currentModelId) {
      if (o.value === currentModelId) {
        modelEffort = {
          efforts: currentEfforts,
          ...(currentDefaultEffort ? { defaultEffort: currentDefaultEffort } : {}),
        }
      }
    } else if (flatModels.length === 1) {
      modelEffort = {
        efforts: currentEfforts,
        ...(currentDefaultEffort ? { defaultEffort: currentDefaultEffort } : {}),
      }
    }

    return {
      id: o.value,
      name: o.name,
      ...(o.description ? { description: o.description } : {}),
      contextWindow: knownWindows?.get(o.value) ?? contextWindowForAgyModel(o.value),
      efforts: modelEffort?.efforts ?? [],
      ...(modelEffort?.defaultEffort ? { defaultEffort: modelEffort.defaultEffort } : {}),
    }
  })

  return {
    models,
    modelOptionId: modelOpt?.id ?? null,
    thoughtOptionId: thoughtOpt?.id ?? null,
    modeOptionId: modeOpt?.id ?? null,
  }
}

/**
 * Thin typed wrapper over `@agentclientprotocol/sdk` v1 `ClientConnection`.
 * Routes `session/update` synchronously in arrival order (capturing connection/session-level
 * commands & modes even before `session/new` resolves) and dispatches
 * `session/request_permission` to the active session handler.
 */
export function areAgyCommandsEqual(
  left: readonly AgyAvailableCommand[] | undefined,
  right: readonly AgyAvailableCommand[] | undefined,
): boolean {
  if (left === right) return true
  if (!left || !right || left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!
    const b = right[i]!
    if (a.name !== b.name || a.description !== b.description || a.inputHint !== b.inputHint) {
      return false
    }
  }
  return true
}

export function getAcpCommandsRevision(): number { return commandsRevision }

export function bumpAcpCommandsRevision(): number {
  commandsRevision += 1
  return commandsRevision
}

export function hasObservedAcpCommands(): boolean { return hasObservedCommands }

export function setLastObservedCommands(cmds: readonly AgyAvailableCommand[]): number {
  if (!hasObservedCommands || !areAgyCommandsEqual(lastObservedCommands, cmds)) {
    commandsRevision += 1
  }
  lastObservedCommands = cmds
  hasObservedCommands = true
  return commandsRevision
}

