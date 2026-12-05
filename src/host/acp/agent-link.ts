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

export interface AgyTierInfo {
  readonly id: string | null
  readonly name: string | null
}

export interface SessionOpenOptions {
  readonly mcpServers?: McpServer[]
  readonly systemPromptAppend?: string
  readonly signal?: AbortSignal
}

const activeLinks = new Set<AcpAgentLink>()
const tierObservers = new Set<(tier: AgyTierInfo | null) => void>()
let lastObservedTier: AgyTierInfo | null = null
let lastObservedCommands: readonly AgyAvailableCommand[] = []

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
    const cmds = acpSessionId ? link.getSessionCommands(acpSessionId) : link.getCachedAvailableCommands()
    if (cmds.length > 0) return cmds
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

function recordObservedTier(tier: AgyTierInfo): void {
  lastObservedTier = tier
  for (const observer of [...tierObservers]) {
    try {
      observer({ ...tier })
    } catch {
      // isolate listener failures
    }
  }
}

function extractTierFromMeta(meta: unknown): AgyTierInfo | undefined {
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

function normalizeOpenOptions(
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

function flattenSelectOptions(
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

function normalizeAvailableCommands(raw: readonly AvailableCommand[] | undefined | null): AgyAvailableCommand[] {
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

  const efforts = thoughtOpt
    ? flattenSelectOptions(thoughtOpt.options).map((o) => ({ id: o.value, name: o.name }))
    : []
  const defaultEffort = thoughtOpt?.currentValue

  const models: AgyAdvertisedModel[] = modelOpt
    ? flattenSelectOptions(modelOpt.options).map((o) => ({
        id: o.value,
        name: o.name,
        ...(o.description ? { description: o.description } : {}),
        contextWindow: knownWindows?.get(o.value) ?? contextWindowForAgyModel(o.value),
        efforts,
        ...(defaultEffort ? { defaultEffort } : {}),
      }))
    : []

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
export class AcpAgentLink {
  private readonly sessionHandlers = new Map<string, SessionCallbacks>()
  private readonly sessionCommands = new Map<string, readonly AgyAvailableCommand[]>()
  private readonly sessionModes = new Map<string, AcpSessionMode>()
  private readonly sessionAvailableModes = new Map<string, readonly AcpSessionMode[]>()
  private readonly observedContextWindows = new Map<string, number>()
  private cachedAvailableCommands: readonly AgyAvailableCommand[] = []
  private readonly connection: ClientConnection
  private initResponse: InitializeResponse | undefined
  private tierState: AgyTierInfo | undefined
  private catalogState: AcpCatalogState = {
    models: [],
    modelOptionId: null,
    thoughtOptionId: null,
    modeOptionId: null,
  }

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly onCatalogUpdate?: (catalog: AcpCatalogState) => void,
    private readonly onClosed?: (error?: unknown) => void,
  ) {
    activeLinks.add(this)
    const writable = Writable.toWeb(child.stdin) as WritableStream<Uint8Array>
    const readable = Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>
    const stream = ndJsonStream(writable, readable)

    const app = client({ name: PLUGIN_ID })
      .onNotification(CLIENT_METHODS.session_update, ({ params }) => {
        // Capture commands/modes at link level BEFORE session/new resolves so pre-Turn-1 updates are never lost.
        this.handleMetaSessionUpdate(params.sessionId, params.update)
        const handler = this.sessionHandlers.get(params.sessionId)
        handler?.onUpdate(params.update)
      })
      .onRequest(CLIENT_METHODS.session_request_permission, async ({ params, signal }) => {
        const handler = this.sessionHandlers.get(params.sessionId)
        if (!handler || signal.aborted) {
          return { outcome: { outcome: 'cancelled' } }
        }
        try {
          return await handler.onPermission(params, signal)
        } catch {
          return { outcome: { outcome: 'cancelled' } }
        }
      })

    this.connection = app.connect(stream)
    void this.connection.closed.then(
      () => {
        activeLinks.delete(this)
        this.onClosed?.()
      },
      (err) => {
        activeLinks.delete(this)
        this.onClosed?.(err)
      },
    )
    child.once('exit', () => {
      activeLinks.delete(this)
      this.onClosed?.()
    })
  }

  get closed(): boolean {
    return this.connection.signal.aborted || this.child.exitCode !== null || this.child.killed
  }

  get catalog(): AcpCatalogState {
    return this.catalogState
  }

  get tier(): AgyTierInfo | undefined {
    return this.tierState
  }

  get capabilities(): InitializeResponse['agentCapabilities'] | undefined {
    return this.initResponse?.agentCapabilities
  }

  getSessionCommands(acpSessionId: string): readonly AgyAvailableCommand[] {
    return this.sessionCommands.get(acpSessionId) ?? this.cachedAvailableCommands
  }

  getCachedAvailableCommands(): readonly AgyAvailableCommand[] {
    return this.cachedAvailableCommands
  }

  getSessionMode(acpSessionId: string): AcpSessionMode {
    return this.sessionModes.get(acpSessionId) ?? 'default'
  }

  getSessionAvailableModes(acpSessionId: string): readonly AcpSessionMode[] {
    return this.sessionAvailableModes.get(acpSessionId) ?? [...ACP_SESSION_MODES]
  }

  updateModelContextWindow(modelId: string, size: number): void {
    if (!modelId || !Number.isFinite(size) || size <= 0) return
    const normalized = Math.floor(size)
    if (this.observedContextWindows.get(modelId) === normalized) return
    this.observedContextWindows.set(modelId, normalized)

    let changed = false
    const updatedModels = this.catalogState.models.map((m) => {
      if (m.id !== modelId || m.contextWindow === normalized) return m
      changed = true
      return { ...m, contextWindow: normalized }
    })
    if (changed) {
      this.catalogState = { ...this.catalogState, models: updatedModels }
      this.onCatalogUpdate?.(this.catalogState)
    }
  }

  registerSession(acpSessionId: string, callbacks: SessionCallbacks): () => void {
    this.sessionHandlers.set(acpSessionId, callbacks)
    return () => {
      if (this.sessionHandlers.get(acpSessionId) === callbacks) {
        this.sessionHandlers.delete(acpSessionId)
      }
    }
  }

  async initialize(signal?: AbortSignal): Promise<InitializeResponse> {
    if (this.initResponse) return this.initResponse
    const res = await this.connection.agent.request(
      AGENT_METHODS.initialize,
      {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: PLUGIN_ID, version: '0.1.0' },
        clientCapabilities: {},
      },
      { cancellationSignal: signal },
    )
    this.initResponse = res
    return res
  }

  private handleMetaSessionUpdate(acpSessionId: string, update: SessionUpdate): void {
    if (update.sessionUpdate === 'available_commands_update') {
      const cmds = normalizeAvailableCommands(update.availableCommands)
      this.sessionCommands.set(acpSessionId, cmds)
      if (cmds.length > 0) {
        this.cachedAvailableCommands = cmds
        lastObservedCommands = cmds
      }
      return
    }
    if (update.sessionUpdate === 'current_mode_update') {
      this.sessionModes.set(acpSessionId, normalizeAcpSessionMode(update.currentModeId))
      return
    }
    if (update.sessionUpdate === 'config_option_update') {
      const cfg = (update as { configOptions?: readonly SessionConfigOption[] | null }).configOptions
      if (Array.isArray(cfg)) {
        this.updateCatalog(cfg, acpSessionId)
      }
    }
  }

  private captureModesFromState(acpSessionId: string, modes: SessionModeState | null | undefined): void {
    if (!modes) return
    if (modes.currentModeId) {
      this.sessionModes.set(acpSessionId, normalizeAcpSessionMode(modes.currentModeId))
    }
    if (Array.isArray(modes.availableModes) && modes.availableModes.length > 0) {
      const filtered = modes.availableModes
        .map((m) => m.id)
        .filter((id): id is AcpSessionMode => (ACP_SESSION_MODES as readonly string[]).includes(id))
      if (filtered.length > 0) {
        this.sessionAvailableModes.set(acpSessionId, filtered)
      }
    }
  }

  private updateCatalog(
    configOptions: readonly SessionConfigOption[] | null | undefined,
    acpSessionId?: string,
  ): void {
    if (acpSessionId && Array.isArray(configOptions)) {
      for (const opt of configOptions) {
        if (opt.type === 'select' && (opt.category === 'mode' || opt.id === 'mode')) {
          if (opt.currentValue) {
            this.sessionModes.set(acpSessionId, normalizeAcpSessionMode(opt.currentValue))
          }
          const avail = flattenSelectOptions(opt.options)
            .map((o) => o.value)
            .filter((id): id is AcpSessionMode => (ACP_SESSION_MODES as readonly string[]).includes(id))
          if (avail.length > 0) {
            this.sessionAvailableModes.set(acpSessionId, avail)
          }
        }
      }
    }

    const next = extractCatalogFromConfigOptions(configOptions, this.observedContextWindows)
    if (next.models.length > 0) {
      this.catalogState = next
      this.onCatalogUpdate?.(next)
    } else if (next.modeOptionId !== null || next.thoughtOptionId !== null || next.modelOptionId !== null) {
      this.catalogState = {
        ...this.catalogState,
        modelOptionId: next.modelOptionId ?? this.catalogState.modelOptionId,
        thoughtOptionId: next.thoughtOptionId ?? this.catalogState.thoughtOptionId,
        modeOptionId: next.modeOptionId ?? this.catalogState.modeOptionId,
      }
    }
  }

  private captureTierFromResponse(res: unknown): void {
    if (!res || typeof res !== 'object') return
    const tier = extractTierFromMeta((res as { _meta?: unknown })._meta)
    if (tier) {
      this.tierState = tier
      recordObservedTier(tier)
    }
  }

  async newSession(
    cwd: string,
    signalOrOptions?: AbortSignal | SessionOpenOptions,
    maybeSignal?: AbortSignal,
  ): Promise<NewSessionResponse> {
    const opts = normalizeOpenOptions(signalOrOptions, maybeSignal)
    const append = opts.systemPromptAppend?.trim()
    const res = await this.connection.agent.request(
      AGENT_METHODS.session_new,
      {
        cwd,
        mcpServers: opts.mcpServers ?? [],
        ...(append ? { _meta: { antigravity: { systemPrompt: { append } } } } : {}),
      },
      { cancellationSignal: opts.signal },
    )
    this.updateCatalog(res.configOptions, res.sessionId)
    this.captureModesFromState(res.sessionId, res.modes)
    this.captureTierFromResponse(res)
    return res
  }

  async loadSession(
    acpSessionId: string,
    cwd: string,
    signalOrOptions?: AbortSignal | SessionOpenOptions,
    maybeSignal?: AbortSignal,
  ): Promise<LoadSessionResponse | void> {
    const opts = normalizeOpenOptions(signalOrOptions, maybeSignal)
    const append = opts.systemPromptAppend?.trim()
    const res = await this.connection.agent.request(
      AGENT_METHODS.session_load,
      {
        sessionId: acpSessionId,
        cwd,
        mcpServers: opts.mcpServers ?? [],
        ...(append ? { _meta: { antigravity: { systemPrompt: { append } } } } : {}),
      },
      { cancellationSignal: opts.signal },
    )
    if (res && typeof res === 'object') {
      if ('configOptions' in res) {
        this.updateCatalog((res as LoadSessionResponse).configOptions, acpSessionId)
      }
      if ('modes' in res) {
        this.captureModesFromState(acpSessionId, (res as LoadSessionResponse).modes)
      }
    }
    this.captureTierFromResponse(res)
    return res
  }

  async setSessionMode(
    acpSessionId: string,
    mode: AcpSessionMode,
    signal?: AbortSignal,
  ): Promise<void> {
    const normalized = normalizeAcpSessionMode(mode)
    if (this.catalogState.modeOptionId) {
      await this.setConfigOption(acpSessionId, this.catalogState.modeOptionId, normalized, signal)
      this.sessionModes.set(acpSessionId, normalized)
      return
    }
    await this.connection.agent.request(
      AGENT_METHODS.session_set_mode,
      { sessionId: acpSessionId, modeId: normalized },
      { cancellationSignal: signal },
    )
    this.sessionModes.set(acpSessionId, normalized)
  }

  async logout(signal?: AbortSignal): Promise<void> {
    await this.connection.agent.request(
      AGENT_METHODS.logout,
      {},
      { cancellationSignal: signal },
    )
    this.tierState = undefined
    clearObservedAgyTier()
  }

  async setConfigOption(
    acpSessionId: string,
    configId: string,
    value: string,
    signal?: AbortSignal,
  ): Promise<SetSessionConfigOptionResponse> {
    const res = await this.connection.agent.request(
      AGENT_METHODS.session_set_config_option,
      { sessionId: acpSessionId, configId, value },
      { cancellationSignal: signal },
    )
    this.updateCatalog(res.configOptions, acpSessionId)
    return res
  }

  async prompt(
    acpSessionId: string,
    prompt: ContentBlock[],
    signal?: AbortSignal,
  ): Promise<PromptResponse> {
    return this.connection.agent.request(
      AGENT_METHODS.session_prompt,
      { sessionId: acpSessionId, prompt },
      { cancellationSignal: signal },
    )
  }

  async cancel(acpSessionId: string): Promise<void> {
    if (this.closed) return
    await this.connection.agent.notify(AGENT_METHODS.session_cancel, { sessionId: acpSessionId })
  }

  async close(): Promise<void> {
    activeLinks.delete(this)
    this.sessionHandlers.clear()
    this.connection.close()
    if (this.child.exitCode === null && !this.child.killed) {
      this.child.kill('SIGTERM')
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (this.child.exitCode === null) this.child.kill('SIGKILL')
          resolve()
        }, 1500)
        this.child.once('exit', () => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
  }
}
