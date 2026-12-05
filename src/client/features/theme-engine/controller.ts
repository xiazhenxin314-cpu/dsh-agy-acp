/** Resolves the theme independently of rendered UI, and persists optimistic mutations. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import { API_CONFIG_PATH, PLUGIN_ID, type ThemePresetId } from '../../../shared/constants.js'
import type { AgyThemeConfigSnapshot, UpdateAgyConfigRequest } from '../../../shared/contracts.js'
import { createState } from '../../state.js'
import type { EngineStore } from '../engine-toggle/store.js'
import { presetTokens } from './presets.js'
import { resolveActiveTheme } from './priority.js'

interface ThemeState {
  available: boolean
  active: ThemePresetId
  config?: AgyThemeConfigSnapshot
  saving: boolean
  saveFailed: boolean
}

export function createThemeController(ctx: Context, engine: EngineStore) {
  const state = createState<ThemeState>({ available: false, active: 'dsh-native', saving: false, saveFailed: false })
  const lifetime = new AbortController()
  let installed = false

  function update(patch: Partial<ThemeState> = {}) {
    const previous = state.getSnapshot()
    const { status, family } = engine.getSnapshot()
    const config = patch.config ?? previous.config ?? status?.themeConfig
    const available = installed && status?.themesEnabled === true && config !== undefined
    const active = config ? resolveActiveTheme(available, family === 'agy-acp', config) : 'dsh-native'
    if (config !== previous.config || available !== previous.available || active !== previous.active || Object.keys(patch).length) {
      state.set({ ...previous, ...patch, config, available, active })
    }
  }

  ctx.effect(() => {
    const stop = engine.subscribe(() => update())
    update()
    return () => { stop(); lifetime.abort() }
  }, 'agy-acp: theme priority and config requests')

  ctx.inject(['theme'], scope => {
    scope.effect(() => {
      const root = typeof document === 'undefined' ? undefined : document.documentElement
      let disposeTokens: (() => void) | undefined
      let applied: ThemePresetId = 'dsh-native'
      const sync = () => {
        const { active } = state.getSnapshot()
        if (applied === active) return
        const remove = disposeTokens
        disposeTokens = active === 'dsh-native' ? undefined : scope.theme.overrideTokens(PLUGIN_ID, presetTokens[active])
        if (active === 'dsh-native') root?.removeAttribute('data-agy-theme')
        else root?.setAttribute('data-agy-theme', active)
        applied = active
        remove?.()
      }
      const stop = state.subscribe(sync)
      installed = true
      update()
      return () => {
        stop()
        disposeTokens?.()
        if (applied !== 'dsh-native' && root?.getAttribute('data-agy-theme') === applied) root.removeAttribute('data-agy-theme')
        installed = false
        update()
      }
    }, 'agy-acp: hybrid token layer')
  })

  async function persist(changes: UpdateAgyConfigRequest) {
    const { config, available, saving } = state.getSnapshot()
    if (!config || !available || saving || lifetime.signal.aborted) return
    update({ config: { ...config, ...changes }, saving: true, saveFailed: false })
    try {
      const response = await fetch(API_CONFIG_PATH, {
        method: 'POST', credentials: 'same-origin', signal: lifetime.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes),
      })
      if (!response.ok) throw new Error(`AGY config HTTP ${response.status}`)
      const saved = await response.json() as AgyThemeConfigSnapshot
      if (!lifetime.signal.aborted) update({ config: saved, saving: false })
    } catch {
      if (!lifetime.signal.aborted) update({ config, saving: false, saveFailed: true })
    }
  }

  return {
    getSnapshot: state.getSnapshot,
    subscribe: state.subscribe,
    choose: (activeTheme: ThemePresetId) => persist({ activeTheme, manualOverride: true }),
    follow: () => persist({ manualOverride: false }),
    autoLink: (agyAutoLink: boolean) => persist(agyAutoLink ? { agyAutoLink, manualOverride: false } : { agyAutoLink }),
    setAutoTheme: (agyAutoTheme: ThemePresetId) => persist({ agyAutoTheme }),
  }
}

export type ThemeController = ReturnType<typeof createThemeController>
