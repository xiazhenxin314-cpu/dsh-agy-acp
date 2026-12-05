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
  type McpServer,
  type NewSessionResponse,
  type PromptResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type SessionConfigSelectGroup,
  type SessionConfigSelectOption,
  type SessionUpdate,
  type SetSessionConfigOptionResponse,
} from '@agentclientprotocol/sdk'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { Readable, Writable } from 'node:stream'
import { DEFAULT_CONTEXT_WINDOW, PLUGIN_ID } from '../../shared/constants.js'
import type { AgyAdvertisedModel } from '../../shared/contracts.js'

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

export function extractCatalogFromConfigOptions(
  configOptions: readonly SessionConfigOption[] | null | undefined,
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
        contextWindow: DEFAULT_CONTEXT_WINDOW,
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
 * Routes `session/update` synchronously in arrival order and dispatches
 * `session/request_permission` to the active session handler.
 */
export class AcpAgentLink {
  private readonly sessionHandlers = new Map<string, SessionCallbacks>()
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

  private updateCatalog(configOptions: readonly SessionConfigOption[] | null | undefined): void {
    const next = extractCatalogFromConfigOptions(configOptions)
    if (next.models.length > 0) {
      this.catalogState = next
      this.onCatalogUpdate?.(next)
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
    this.updateCatalog(res.configOptions)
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
    if (res && typeof res === 'object' && 'configOptions' in res) {
      this.updateCatalog((res as LoadSessionResponse).configOptions)
    }
    this.captureTierFromResponse(res)
    return res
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
    this.updateCatalog(res.configOptions)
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
