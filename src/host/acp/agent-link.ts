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
      () => this.onClosed?.(),
      (err) => this.onClosed?.(err),
    )
    child.once('exit', () => {
      this.onClosed?.()
    })
  }

  get closed(): boolean {
    return this.connection.signal.aborted || this.child.exitCode !== null || this.child.killed
  }

  get catalog(): AcpCatalogState {
    return this.catalogState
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

  async newSession(cwd: string, signal?: AbortSignal): Promise<NewSessionResponse> {
    const res = await this.connection.agent.request(
      AGENT_METHODS.session_new,
      { cwd, mcpServers: [] },
      { cancellationSignal: signal },
    )
    this.updateCatalog(res.configOptions)
    return res
  }

  async loadSession(acpSessionId: string, cwd: string, signal?: AbortSignal): Promise<LoadSessionResponse | void> {
    const res = await this.connection.agent.request(
      AGENT_METHODS.session_load,
      { sessionId: acpSessionId, cwd, mcpServers: [] },
      { cancellationSignal: signal },
    )
    if (res && typeof res === 'object' && 'configOptions' in res) {
      this.updateCatalog((res as LoadSessionResponse).configOptions)
    }
    return res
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
