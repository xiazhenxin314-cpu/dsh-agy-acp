/** Resolves per-engine persisted themes independently and syncs color-scheme + token overrides. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import { API_CONFIG_PATH, PLUGIN_ID, type ThemePresetId } from '../../../shared/constants.js'
import type { AgyThemeConfigSnapshot, UpdateAgyConfigRequest } from '../../../shared/contracts.js'
import type { RuntimeFamily } from '../../../shared/family.js'
import { createState } from '../../state.js'
import type { EngineStore } from '../engine-toggle/store.js'
import { presetTokens } from './presets.js'
import { resolveActiveTheme } from './priority.js'

interface ThemeState {
  available: boolean
  active: ThemePresetId
  family: RuntimeFamily
  colorScheme: 'light' | 'dark'
  config?: AgyThemeConfigSnapshot
  saving: boolean
  saveFailed: boolean
}

function readColorScheme(themeService: unknown): 'light' | 'dark' {
  const svc = themeService as {
    active?: { colorScheme?: string }
    store?: { getSnapshot?: () => { active?: { colorScheme?: string }; colorScheme?: string } }
  } | undefined
  const direct = svc?.active?.colorScheme
  if (direct === 'dark' || direct === 'light') return direct
  const snap = svc?.store?.getSnapshot?.()
  const fromSnap = snap?.active?.colorScheme ?? snap?.colorScheme
  if (fromSnap === 'dark' || fromSnap === 'light') return fromSnap
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark'
  }
  return 'light'
}

export function createThemeController(ctx: Context, engine: EngineStore) {
  const state = createState<ThemeState>({
    available: false,
    active: 'dsh-native',
    family: 'dsh',
    colorScheme: 'light',
    saving: false,
    saveFailed: false,
  })
  const lifetime = new AbortController()
  let installed = false

  function update(patch: Partial<ThemeState> = {}) {
    const previous = state.getSnapshot()
    const { status, family } = engine.getSnapshot()
    const config = patch.config ?? previous.config ?? status?.themeConfig
    const available = installed && status?.themesEnabled === true && config !== undefined
    const active = config ? resolveActiveTheme(available, family === 'agy-acp', config) : 'dsh-native'
    const colorScheme = patch.colorScheme ?? previous.colorScheme
    if (
      config !== previous.config
      || available !== previous.available
      || active !== previous.active
      || family !== previous.family
      || colorScheme !== previous.colorScheme
      || Object.keys(patch).length
    ) {
      state.set({ ...previous, ...patch, config, available, active, family, colorScheme })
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
      const themeSvc = scope.theme as unknown as {
        overrideTokens: (id: string, tokens: typeof presetTokens['gemini-optical']) => () => void
        subscribe?: (fn: () => void) => () => void
        store?: { subscribe?: (fn: () => void) => () => void }
      }

      const syncScheme = () => {
        const scheme = readColorScheme(scope.theme)
        root?.setAttribute('data-agy-scheme', scheme)
        update({ colorScheme: scheme })
      }

      const sync = () => {
        const { active } = state.getSnapshot()
        if (applied === active) return
        const remove = disposeTokens
        disposeTokens = active === 'dsh-native' ? undefined : themeSvc.overrideTokens(PLUGIN_ID, presetTokens[active])
        if (active === 'dsh-native') root?.removeAttribute('data-agy-theme')
        else root?.setAttribute('data-agy-theme', active)
        applied = active
        remove?.()
      }

      const stop = state.subscribe(sync)
      const stopThemeSub = themeSvc.subscribe?.(syncScheme) ?? themeSvc.store?.subscribe?.(syncScheme)
      const media = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : undefined
      media?.addEventListener?.('change', syncScheme)

      installed = true
      syncScheme()
      update()
      return () => {
        stop()
        stopThemeSub?.()
        media?.removeEventListener?.('change', syncScheme)
        disposeTokens?.()
        if (applied !== 'dsh-native' && root?.getAttribute('data-agy-theme') === applied) {
          root.removeAttribute('data-agy-theme')
        }
        root?.removeAttribute('data-agy-scheme')
        installed = false
        update()
      }
    }, 'agy-acp: hybrid token layer')
  })

  async function persist(changes: UpdateAgyConfigRequest) {
    const { config, available, saving } = state.getSnapshot()
    if (!config || !available || saving || lifetime.signal.aborted) return
    const optimistic: AgyThemeConfigSnapshot = {
      ...config,
      ...(changes.dshTheme ? { dshTheme: changes.dshTheme, activeTheme: changes.dshTheme } : {}),
      ...(changes.agyTheme ? { agyTheme: changes.agyTheme, agyAutoTheme: changes.agyTheme } : {}),
    }
    update({ config: optimistic, saving: true, saveFailed: false })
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
    /** Persist theme for whichever engine family is currently active. */
    choose: (preset: ThemePresetId) => {
      const { family } = state.getSnapshot()
      return persist(family === 'agy-acp' ? { agyTheme: preset } : { dshTheme: preset })
    },
    /** Explicitly persist theme for either DSH or AGY (used in Settings). */
    chooseFor: (family: RuntimeFamily, preset: ThemePresetId) =>
      persist(family === 'agy-acp' ? { agyTheme: preset } : { dshTheme: preset }),
  }
}

export type ThemeController = ReturnType<typeof createThemeController>
