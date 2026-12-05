/**
 * Concurrency-safe in-process registry shared by `@xiaoxia/dsh-agy-acp` and its
 * optional subpath plugins (`./memory`, `./cordis`, `./present`, `./image-gen`,
 * `./telemetry`, `./swarm`).
 *
 * @module host/submodules/registry
 */
import type { AgySubmodulesStatus } from '../../shared/contracts.js'

export type SubmoduleKind = 'memory' | 'cordis' | 'present' | 'image-gen' | 'telemetry' | 'swarm'

export interface CapturedPromptSections {
  readonly soul: string | null
  readonly memory: string | null
  readonly updatedAt: number
}

export interface CapturedPromptSectionsInput {
  readonly soul?: string | null
  readonly memory?: string | null
}

export type SubmoduleChangeEvent =
  | { readonly type: 'plugin'; readonly submodule: SubmoduleKind; readonly enabled: boolean }
  | { readonly type: 'prompt-sections'; readonly agentId: string }
  | { readonly type: 'session-cordis'; readonly sessionId: string; readonly cordisEnabled: boolean | undefined }

export type SubmoduleRegistryListener = (event: SubmoduleChangeEvent) => void

const normalizeText = (v: string | null | undefined): string | null =>
  typeof v === 'string' && v.trim().length > 0 ? v.trim() : null

export class SubmoduleRegistry {
  private readonly pluginCounts: Record<SubmoduleKind, number> = {
    memory: 0, cordis: 0, present: 0, 'image-gen': 0, telemetry: 0, swarm: 0,
  }
  private readonly promptSections = new Map<string, CapturedPromptSections>()
  private readonly sessionCordisOverrides = new Map<string, boolean>()
  private readonly listeners = new Set<SubmoduleRegistryListener>()

  registerPlugin(kind: SubmoduleKind): () => void {
    const wasEnabled = this.pluginCounts[kind] > 0
    this.pluginCounts[kind] += 1
    if (!wasEnabled) this.emit({ type: 'plugin', submodule: kind, enabled: true })

    let released = false
    return () => {
      if (released) return
      released = true
      const current = this.pluginCounts[kind]
      const next = Math.max(0, current - 1)
      this.pluginCounts[kind] = next
      if (current > 0 && next === 0) {
        if (kind === 'memory') this.promptSections.clear()
        this.emit({ type: 'plugin', submodule: kind, enabled: false })
      }
    }
  }

  isPluginEnabled(kind: SubmoduleKind): boolean {
    return this.pluginCounts[kind] > 0
  }

  getSubmodulesStatus(): AgySubmodulesStatus {
    return {
      memoryPluginEnabled: this.pluginCounts.memory > 0,
      cordisPluginEnabled: this.pluginCounts.cordis > 0,
      presentPluginEnabled: this.pluginCounts.present > 0,
      imageGenPluginEnabled: this.pluginCounts['image-gen'] > 0,
      telemetryPluginEnabled: this.pluginCounts.telemetry > 0,
      swarmPluginEnabled: this.pluginCounts.swarm > 0,
    }
  }

  setCapturedPromptSections(agentId: string, sections: CapturedPromptSectionsInput): void {
    if (!agentId) return
    const prev = this.promptSections.get(agentId)
    const nextSoul = sections.soul === undefined ? (prev?.soul ?? null) : normalizeText(sections.soul)
    const nextMemory = sections.memory === undefined ? (prev?.memory ?? null) : normalizeText(sections.memory)

    if (nextSoul === null && nextMemory === null) {
      if (this.promptSections.delete(agentId)) this.emit({ type: 'prompt-sections', agentId })
      return
    }
    if (prev && prev.soul === nextSoul && prev.memory === nextMemory) return
    this.promptSections.set(agentId, { soul: nextSoul, memory: nextMemory, updatedAt: Date.now() })
    this.emit({ type: 'prompt-sections', agentId })
  }

  getCapturedPromptSections(agentId: string): CapturedPromptSections | undefined {
    const entry = this.promptSections.get(agentId)
    return entry ? { ...entry } : undefined
  }

  clearCapturedPromptSections(agentId: string): void {
    if (this.promptSections.delete(agentId)) this.emit({ type: 'prompt-sections', agentId })
  }

  setSessionCordisEnabled(sessionId: string, enabled: boolean): void {
    if (!sessionId || this.sessionCordisOverrides.get(sessionId) === enabled) return
    this.sessionCordisOverrides.set(sessionId, enabled)
    this.emit({ type: 'session-cordis', sessionId, cordisEnabled: enabled })
  }

  getSessionCordisOverride(sessionId: string): boolean | undefined {
    return this.sessionCordisOverrides.get(sessionId)
  }

  isSessionCordisEnabled(sessionId: string | undefined | null, defaultEnabled: boolean): boolean {
    if (!this.isPluginEnabled('cordis')) return false
    return sessionId && this.sessionCordisOverrides.has(sessionId)
      ? this.sessionCordisOverrides.get(sessionId) === true
      : defaultEnabled
  }

  clearSessionCordisEnabled(sessionId: string): void {
    if (this.sessionCordisOverrides.delete(sessionId)) {
      this.emit({ type: 'session-cordis', sessionId, cordisEnabled: undefined })
    }
  }

  clearSession(sessionOrAgentId: string): void {
    this.clearCapturedPromptSections(sessionOrAgentId)
    this.clearSessionCordisEnabled(sessionOrAgentId)
  }

  subscribe(listener: SubmoduleRegistryListener): () => void {
    this.listeners.add(listener)
    let unsubscribed = false
    return () => {
      if (unsubscribed) return
      unsubscribed = true
      this.listeners.delete(listener)
    }
  }

  private emit(event: SubmoduleChangeEvent): void {
    for (const listener of [...this.listeners]) {
      if (!this.listeners.has(listener)) continue
      try { listener(event) } catch { /* isolate subscriber errors */ }
    }
  }
}

export const submoduleRegistry = new SubmoduleRegistry()

export const registerSubmoduleActivation = (kind: SubmoduleKind) => submoduleRegistry.registerPlugin(kind)
export const isMemoryPluginEnabled = () => submoduleRegistry.isPluginEnabled('memory')
export const isCordisPluginEnabled = () => submoduleRegistry.isPluginEnabled('cordis')
export const isPresentPluginEnabled = () => submoduleRegistry.isPluginEnabled('present')
export const isImageGenPluginEnabled = () => submoduleRegistry.isPluginEnabled('image-gen')
export const isTelemetryPluginEnabled = () => submoduleRegistry.isPluginEnabled('telemetry')
export const isSwarmPluginEnabled = () => submoduleRegistry.isPluginEnabled('swarm')
export const getSubmodulesStatus = () => submoduleRegistry.getSubmodulesStatus()
export const subscribeSubmoduleRegistry = (listener: SubmoduleRegistryListener) => submoduleRegistry.subscribe(listener)
export const setCapturedPromptSections = (agentId: string, sections: CapturedPromptSectionsInput) =>
  submoduleRegistry.setCapturedPromptSections(agentId, sections)
export const getCapturedPromptSections = (agentId: string) => submoduleRegistry.getCapturedPromptSections(agentId)
export const clearCapturedPromptSections = (agentId: string) => submoduleRegistry.clearCapturedPromptSections(agentId)
export const setSessionCordisEnabled = (sessionId: string, enabled: boolean) =>
  submoduleRegistry.setSessionCordisEnabled(sessionId, enabled)
export const getSessionCordisOverride = (sessionId: string) => submoduleRegistry.getSessionCordisOverride(sessionId)
export const isSessionCordisEnabled = (sessionId: string | undefined | null, defaultEnabled: boolean) =>
  submoduleRegistry.isSessionCordisEnabled(sessionId, defaultEnabled)
export const clearSessionCordisEnabled = (sessionId: string) => submoduleRegistry.clearSessionCordisEnabled(sessionId)
export const clearSubmoduleSessionState = (sessionOrAgentId: string) => submoduleRegistry.clearSession(sessionOrAgentId)
