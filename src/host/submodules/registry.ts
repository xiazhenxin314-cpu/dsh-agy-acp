/**
 * Concurrency-safe in-process registry shared by `@xiaoxia/dsh-agy-acp` and its
 * optional subpath plugins (`./bridge`, `./telemetry`, `./swarm`).
 *
 * @module host/submodules/registry
 */
import type { AgySubmodulesStatus } from '../../shared/contracts.js'

export type SubmoduleKind = 'bridge' | 'telemetry' | 'swarm' | 'subagents'

export type SubmoduleChangeEvent =
  | { readonly type: 'plugin'; readonly submodule: SubmoduleKind; readonly enabled: boolean }
  | { readonly type: 'session-cordis'; readonly sessionId: string; readonly cordisEnabled: boolean | undefined }

export type SubmoduleRegistryListener = (event: SubmoduleChangeEvent) => void

export class SubmoduleRegistry {
  private readonly pluginCounts: Record<SubmoduleKind, number> = {
    bridge: 0,
    telemetry: 0,
    swarm: 0,
    subagents: 0,
  }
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
        this.emit({ type: 'plugin', submodule: kind, enabled: false })
      }
    }
  }

  isPluginEnabled(kind: SubmoduleKind): boolean {
    return this.pluginCounts[kind] > 0
  }

  getSubmodulesStatus(): AgySubmodulesStatus {
    return {
      bridgePluginEnabled: this.pluginCounts.bridge > 0,
      telemetryPluginEnabled: this.pluginCounts.telemetry > 0,
      swarmPluginEnabled: this.pluginCounts.swarm > 0,
      subagentsPluginEnabled: this.pluginCounts.subagents > 0,
    }
  }

  emitSessionCordisChange(sessionId: string, cordisEnabled: boolean | undefined): void {
    if (!sessionId) return
    this.emit({ type: 'session-cordis', sessionId, cordisEnabled })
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
export const isBridgePluginEnabled = () => submoduleRegistry.isPluginEnabled('bridge')
export const isTelemetryPluginEnabled = () => submoduleRegistry.isPluginEnabled('telemetry')
export const isSwarmPluginEnabled = () => submoduleRegistry.isPluginEnabled('swarm')
export const isSubagentsPluginEnabled = () => submoduleRegistry.isPluginEnabled('subagents')
export const getSubmodulesStatus = () => submoduleRegistry.getSubmodulesStatus()
export const subscribeSubmoduleRegistry = (listener: SubmoduleRegistryListener) => submoduleRegistry.subscribe(listener)
export const emitSessionCordisChange = (sessionId: string, cordisEnabled: boolean | undefined) =>
  submoduleRegistry.emitSessionCordisChange(sessionId, cordisEnabled)
