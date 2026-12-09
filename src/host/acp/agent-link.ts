/** Thin typed wrapper over `@agentclientprotocol/sdk` v1 `ClientConnection`. */
import {
  AGENT_METHODS,
  CLIENT_METHODS,
  PROTOCOL_VERSION,
  client,
  ndJsonStream,
  type ClientConnection,
  type ContentBlock,
  type InitializeResponse,
  type LoadSessionResponse,
  type NewSessionResponse,
  type PromptResponse,
  type SessionConfigOption,
  type SessionModeState,
  type SessionUpdate,
  type SetSessionConfigOptionResponse,
} from '@agentclientprotocol/sdk'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { Readable, Writable } from 'node:stream'
import { ACP_SESSION_MODES, PLUGIN_ID, type AcpSessionMode } from '../../shared/constants.js'
import type { AgyAvailableCommand } from '../../shared/contracts.js'

import {
  activeLinks, areAgyCommandsEqual, bumpAcpCommandsRevision, clearObservedAgyTier,
  extractCatalogFromConfigOptions, extractTierFromMeta, flattenSelectOptions,
  normalizeAcpSessionMode, normalizeAvailableCommands, normalizeOpenOptions,
  recordObservedTier, setLastObservedCommands,
  type AcpCatalogState, type AgyTierInfo, type ObservedModelEffort,
  type SessionCallbacks, type SessionOpenOptions,
} from './agent-link-helpers.js'
export {
  clearObservedAgyTier, closeAllActiveAcpLinks, extractCatalogFromConfigOptions,
  getAcpCommandsRevision, getAcpSessionAvailableModes, getAcpSessionMode,
  getActiveAcpLink, getLatestAcpCommands, getObservedAgyTier, hasObservedAcpCommands,
  normalizeAcpSessionMode, subscribeObservedAgyTier,
  type AcpCatalogState, type AgyTierInfo, type ObservedModelEffort,
  type SessionCallbacks, type SessionOpenOptions,
} from './agent-link-helpers.js'

export class AcpAgentLink {
  private readonly sessionHandlers = new Map<string, SessionCallbacks>()
  private readonly sessionCommands = new Map<string, readonly AgyAvailableCommand[]>()
  private readonly sessionCommandRevisions = new Map<string, number>()
  private readonly sessionModes = new Map<string, AcpSessionMode>()
  private readonly sessionAvailableModes = new Map<string, readonly AcpSessionMode[]>()
  private readonly observedContextWindows = new Map<string, number>()
  private readonly observedModelEfforts = new Map<string, ObservedModelEffort>()
  private cachedAvailableCommands: readonly AgyAvailableCommand[] | undefined = undefined
  private readonly connection: ClientConnection
  private initResponse: InitializeResponse | undefined
  private tierState: AgyTierInfo | undefined
  /**
   * Identity of the spawned process behind this link. An ACP session id only
   * addresses sessions of the process that created it, so a saved id may be
   * reused only while this value is unchanged.
   */
  readonly identity: string
  private catalogState: AcpCatalogState = {
    models: [],
    modelOptionId: null,
    thoughtOptionId: null,
    modeOptionId: null,
  }
  private static readonly STDERR_TAIL_MAX = 4096
  /** Set by the child's own `exit` event; `exitCode`/`killed` cannot report death by signal. */
  private exited = false
  private stderrTail = ''
  private exitInfo: { readonly code: number | null; readonly signal: NodeJS.Signals | null } | undefined
  private readonly closeGraceMs: number
  /**
   * AGY data root (the directory containing `conversations/`) for this link's
   * sessions. Unset means the process default; a bridged child isolates HOME,
   * so its pool injects `join(isolatedHome, '.gemini', 'antigravity-cli')`.
   */
  readonly conversationDataRoot: string | undefined

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly onCatalogUpdate?: (catalog: AcpCatalogState) => void,
    private readonly onClosed?: (error?: unknown) => void,
    options?: { readonly identity?: string; readonly closeGraceMs?: number; readonly conversationDataRoot?: string },
  ) {
    this.identity = options?.identity ?? randomUUID()
    this.closeGraceMs = options?.closeGraceMs ?? 1500
    this.conversationDataRoot = options?.conversationDataRoot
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
    child.stderr?.on('data', (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      if (!text) return
      const next = this.stderrTail + text
      this.stderrTail = next.length > AcpAgentLink.STDERR_TAIL_MAX ? next.slice(-AcpAgentLink.STDERR_TAIL_MAX) : next
    })
    child.once('exit', (code, sig) => {
      this.exited = true
      this.exitInfo = { code, signal: sig }
      activeLinks.delete(this)
      try { this.connection.close() } catch {}
      this.onClosed?.()
    })
  }

  get closed(): boolean {
    return this.exited || this.connection.signal.aborted || this.child.exitCode !== null || this.child.killed
  }

  getDiagnosticSummary(): string {
    const parts: string[] = []
    if (this.exitInfo) {
      const { code, signal } = this.exitInfo
      parts.push(signal ? `exited via ${signal}` : `exited with code ${code ?? 'unknown'}`)
    }
    const tail = this.stderrTail.trim()
    if (tail) parts.push(`stderr: ${tail}`)
    return parts.join('; ')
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

  /** The agent advertises `session/load` for a session id it created earlier. */
  get supportsLoadSession(): boolean {
    return this.initResponse?.agentCapabilities?.loadSession === true
  }

  /** The agent advertises `session/close`, so a superseded session can be released. */
  get supportsCloseSession(): boolean {
    const capabilities = this.initResponse?.agentCapabilities as
      | { sessionCapabilities?: { close?: unknown } | null }
      | undefined
    return Boolean(capabilities?.sessionCapabilities?.close)
  }

  hasSessionCommands(acpSessionId: string): boolean { return this.sessionCommands.has(acpSessionId) }

  getSessionCommandsRevision(acpSessionId: string): number { return this.sessionCommandRevisions.get(acpSessionId) ?? 0 }

  hasCachedAvailableCommands(): boolean { return this.cachedAvailableCommands !== undefined }

  getSessionCommands(acpSessionId: string): readonly AgyAvailableCommand[] {
    return this.sessionCommands.get(acpSessionId) ?? this.cachedAvailableCommands ?? []
  }

  getCachedAvailableCommands(): readonly AgyAvailableCommand[] { return this.cachedAvailableCommands ?? [] }

  getSessionMode(acpSessionId: string): AcpSessionMode {
    return this.sessionModes.get(acpSessionId) ?? 'default'
  }

  getSessionAvailableModes(acpSessionId: string): readonly AcpSessionMode[] {
    return this.sessionAvailableModes.get(acpSessionId) ?? [...ACP_SESSION_MODES]
  }

  hasObservedModelEfforts(modelId: string): boolean {
    return this.observedModelEfforts.has(modelId)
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
      { cancellationSignal: signal, stopWaitingOnCancel: true },
    )
    this.initResponse = res
    return res
  }

  async authenticate(methodId: string, signal?: AbortSignal): Promise<void> {
    await this.connection.agent.request(AGENT_METHODS.authenticate, { methodId }, { cancellationSignal: signal, stopWaitingOnCancel: true })
  }

  private handleMetaSessionUpdate(acpSessionId: string, update: SessionUpdate): void {
    if (update.sessionUpdate === 'available_commands_update') {
      const cmds = normalizeAvailableCommands(update.availableCommands)
      const prev = this.sessionCommands.get(acpSessionId)
      this.sessionCommands.set(acpSessionId, cmds)
      this.cachedAvailableCommands = cmds
      let rev = setLastObservedCommands(cmds)
      if (prev !== undefined && !areAgyCommandsEqual(prev, cmds)) rev = bumpAcpCommandsRevision()
      this.sessionCommandRevisions.set(acpSessionId, rev)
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

    const hasConfigOptions = Array.isArray(configOptions) && configOptions.length > 0
    const next = extractCatalogFromConfigOptions(
      configOptions,
      this.observedContextWindows,
      this.observedModelEfforts,
    )
    if (next.models.length > 0) {
      this.catalogState = {
        models: next.models,
        modelOptionId: next.modelOptionId ?? this.catalogState.modelOptionId,
        thoughtOptionId: hasConfigOptions ? next.thoughtOptionId : this.catalogState.thoughtOptionId,
        modeOptionId: next.modeOptionId ?? this.catalogState.modeOptionId,
      }
      this.onCatalogUpdate?.(this.catalogState)
    } else if (hasConfigOptions) {
      this.catalogState = {
        ...this.catalogState,
        modelOptionId: next.modelOptionId ?? this.catalogState.modelOptionId,
        thoughtOptionId: next.thoughtOptionId,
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
      { cancellationSignal: opts.signal, stopWaitingOnCancel: true },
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
      { cancellationSignal: opts.signal, stopWaitingOnCancel: true },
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

  /**
   * Release one session on this link when the agent advertises `session/close`.
   * Sessions whose id the agent no longer holds (or an agent without the
   * capability) are left alone, so a failure here never breaks a turn.
   * @param acpSessionId - session created or loaded on this link.
   * @param signal - cancellation for the close request.
   * @returns whether the agent was asked to close it.
   */
  async closeSession(acpSessionId: string, signal?: AbortSignal): Promise<boolean> {
    if (this.closed || !this.supportsCloseSession) return false
    await this.connection.agent.request(
      AGENT_METHODS.session_close,
      { sessionId: acpSessionId },
      { cancellationSignal: signal, stopWaitingOnCancel: true },
    )
    this.sessionHandlers.delete(acpSessionId)
    this.sessionCommands.delete(acpSessionId)
    this.sessionCommandRevisions.delete(acpSessionId)
    this.sessionModes.delete(acpSessionId)
    this.sessionAvailableModes.delete(acpSessionId)
    return true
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
      { cancellationSignal: signal, stopWaitingOnCancel: true },
    )
    this.sessionModes.set(acpSessionId, normalized)
  }

  async logout(signal?: AbortSignal): Promise<void> {
    await this.connection.agent.request(
      AGENT_METHODS.logout,
      {},
      { cancellationSignal: signal, stopWaitingOnCancel: true },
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
      { cancellationSignal: signal, stopWaitingOnCancel: true },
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
      { cancellationSignal: signal, stopWaitingOnCancel: true },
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
    if (this.exited) return
    // `exitCode`/`killed` cannot report death by signal, so exit is tracked by the child's own event.
    const waitExit = (ms: number): Promise<void> => new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms)
      this.child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
    this.child.kill('SIGTERM')
    await waitExit(this.closeGraceMs)
    if (this.exited) return
    this.child.kill('SIGKILL')
    await waitExit(1000)
  }
}
