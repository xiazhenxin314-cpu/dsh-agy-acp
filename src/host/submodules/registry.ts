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

function normalizeSectionText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  return value.trim().length > 0 ? value.trim() : null
}

/**
 * Concurrency-safe in-process registry shared by `@xiaoxia/dsh-agy-acp` and its
 * optional subpath plugins (`./memory`, `./cordis`, `./present`, `./image-gen`,
 * `./telemetry`, `./swarm`).
 *
 * Tracks reference-counted plugin activation, per-agent captured `deployment:soul`
 * and `deployment:memory` prompt sections, per-session `cordisEnabled` overrides,
 * and reactive change subscribers.
 */
export class SubmoduleRegistry {
  private readonly pluginCounts: Record<SubmoduleKind, number> = {
    memory: 0,
    cordis: 0,
    present: 0,
    'image-gen': 0,
    telemetry: 0,
    swarm: 0,
  }
  private readonly promptSections = new Map<string, CapturedPromptSections>()
  private readonly sessionCordisOverrides = new Map<string, boolean>()
  private readonly listeners = new Set<SubmoduleRegistryListener>()

  /** Register an active subpath plugin instance; returns an idempotent disposer. */
  registerPlugin(kind: SubmoduleKind): () => void {
    const wasEnabled = this.pluginCounts[kind] > 0
    this.pluginCounts[kind] += 1
    if (!wasEnabled) {
      this.emit({ type: 'plugin', submodule: kind, enabled: true })
    }

    let released = false
    return () => {
      if (released) return
      released = true
      const current = this.pluginCounts[kind]
      const next = Math.max(0, current - 1)
      this.pluginCounts[kind] = next
      if (current > 0 && next === 0) {
        if (kind === 'memory') {
          this.promptSections.clear()
        }
        this.emit({ type: 'plugin', submodule: kind, enabled: false })
      }
    }
  }

  /** Whether at least one instance of the given subpath plugin is currently active. */
  isPluginEnabled(kind: SubmoduleKind): boolean {
    return this.pluginCounts[kind] > 0
  }

  /** Snapshot of all optional subpath plugin activation flags. */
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

  /** Store or update captured `deployment:soul` / `deployment:memory` sections for an agent. */
  setCapturedPromptSections(agentId: string, sections: CapturedPromptSectionsInput): void {
    if (!agentId) return
    const prev = this.promptSections.get(agentId)
    const nextSoul = sections.soul === undefined ? (prev?.soul ?? null) : normalizeSectionText(sections.soul)
    const nextMemory = sections.memory === undefined ? (prev?.memory ?? null) : normalizeSectionText(sections.memory)

    if (nextSoul === null && nextMemory === null) {
      if (this.promptSections.delete(agentId)) {
        this.emit({ type: 'prompt-sections', agentId })
      }
      return
    }

    if (prev && prev.soul === nextSoul && prev.memory === nextMemory) return

    this.promptSections.set(agentId, {
      soul: nextSoul,
      memory: nextMemory,
      updatedAt: Date.now(),
    })
    this.emit({ type: 'prompt-sections', agentId })
  }

  /** Retrieve an immutable snapshot of captured SOUL/MEMORY sections for an agent. */
  getCapturedPromptSections(agentId: string): CapturedPromptSections | undefined {
    const entry = this.promptSections.get(agentId)
    return entry ? { ...entry } : undefined
  }

  /** Remove captured SOUL/MEMORY sections for a disposed or reset agent. */
  clearCapturedPromptSections(agentId: string): void {
    if (this.promptSections.delete(agentId)) {
      this.emit({ type: 'prompt-sections', agentId })
    }
  }

  /** Set or update the pre-Turn-1 per-session Cordis toolbox override. */
  setSessionCordisEnabled(sessionId: string, enabled: boolean): void {
    if (!sessionId) return
    const prev = this.sessionCordisOverrides.get(sessionId)
    if (prev === enabled) return
    this.sessionCordisOverrides.set(sessionId, enabled)
    this.emit({ type: 'session-cordis', sessionId, cordisEnabled: enabled })
  }

  /** Return the explicit per-session Cordis override if set, otherwise `undefined`. */
  getSessionCordisOverride(sessionId: string): boolean | undefined {
    return this.sessionCordisOverrides.get(sessionId)
  }

  /**
   * Resolve effective Cordis state for a session: requires the `./cordis` subpath
   * plugin to be active and combines any per-session override with `defaultEnabled`.
   */
  isSessionCordisEnabled(sessionId: string | undefined | null, defaultEnabled: boolean): boolean {
    if (!this.isPluginEnabled('cordis')) return false
    if (sessionId && this.sessionCordisOverrides.has(sessionId)) {
      return this.sessionCordisOverrides.get(sessionId) === true
    }
    return defaultEnabled
  }

  /** Clear any per-session Cordis override. */
  clearSessionCordisEnabled(sessionId: string): void {
    if (this.sessionCordisOverrides.delete(sessionId)) {
      this.emit({ type: 'session-cordis', sessionId, cordisEnabled: undefined })
    }
  }

  /** Clear all per-session/per-agent state when a session or agent is disposed. */
  clearSession(sessionOrAgentId: string): void {
    this.clearCapturedPromptSections(sessionOrAgentId)
    this.clearSessionCordisEnabled(sessionOrAgentId)
  }

  /** Subscribe to plugin activation, prompt-section capture, and session Cordis changes. */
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
      try {
        listener(event)
      } catch {
        // Isolate subscriber errors so registry state remains consistent.
      }
    }
  }
}

export const submoduleRegistry = new SubmoduleRegistry()

export function registerSubmoduleActivation(kind: SubmoduleKind): () => void {
  return submoduleRegistry.registerPlugin(kind)
}

export function isMemoryPluginEnabled(): boolean {
  return submoduleRegistry.isPluginEnabled('memory')
}

export function isCordisPluginEnabled(): boolean {
  return submoduleRegistry.isPluginEnabled('cordis')
}

export function isPresentPluginEnabled(): boolean {
  return submoduleRegistry.isPluginEnabled('present')
}

export function isImageGenPluginEnabled(): boolean {
  return submoduleRegistry.isPluginEnabled('image-gen')
}

export function isTelemetryPluginEnabled(): boolean {
  return submoduleRegistry.isPluginEnabled('telemetry')
}

export function isSwarmPluginEnabled(): boolean {
  return submoduleRegistry.isPluginEnabled('swarm')
}

export function getSubmodulesStatus(): AgySubmodulesStatus {
  return submoduleRegistry.getSubmodulesStatus()
}

export function subscribeSubmoduleRegistry(listener: SubmoduleRegistryListener): () => void {
  return submoduleRegistry.subscribe(listener)
}

export function setCapturedPromptSections(agentId: string, sections: CapturedPromptSectionsInput): void {
  submoduleRegistry.setCapturedPromptSections(agentId, sections)
}

export function getCapturedPromptSections(agentId: string): CapturedPromptSections | undefined {
  return submoduleRegistry.getCapturedPromptSections(agentId)
}

export function clearCapturedPromptSections(agentId: string): void {
  submoduleRegistry.clearCapturedPromptSections(agentId)
}

export function setSessionCordisEnabled(sessionId: string, enabled: boolean): void {
  submoduleRegistry.setSessionCordisEnabled(sessionId, enabled)
}

export function getSessionCordisOverride(sessionId: string): boolean | undefined {
  return submoduleRegistry.getSessionCordisOverride(sessionId)
}

export function isSessionCordisEnabled(sessionId: string | undefined | null, defaultEnabled: boolean): boolean {
  return submoduleRegistry.isSessionCordisEnabled(sessionId, defaultEnabled)
}

export function clearSessionCordisEnabled(sessionId: string): void {
  submoduleRegistry.clearSessionCordisEnabled(sessionId)
}

export function clearSubmoduleSessionState(sessionOrAgentId: string): void {
  submoduleRegistry.clearSession(sessionOrAgentId)
}
