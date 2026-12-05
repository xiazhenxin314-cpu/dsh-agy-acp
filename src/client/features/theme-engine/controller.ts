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

type ThemePatch = Pick<UpdateAgyConfigRequest, 'dshTheme' | 'agyTheme'>

function readAuthoritativeColorScheme(themeService: unknown): 'light' | 'dark' | undefined {
  const svc = themeService as {
    getTheme?: () => { active?: { colorScheme?: string } }
    active?: { colorScheme?: string }
    store?: { getSnapshot?: () => { active?: { colorScheme?: string }; colorScheme?: string } }
  } | undefined
  const fromGetTheme = svc?.getTheme?.()?.active?.colorScheme
  if (fromGetTheme === 'dark' || fromGetTheme === 'light') return fromGetTheme
  const direct = svc?.active?.colorScheme
  if (direct === 'dark' || direct === 'light') return direct
  const snap = svc?.store?.getSnapshot?.()
  const fromSnap = snap?.active?.colorScheme ?? snap?.colorScheme
  if (fromSnap === 'dark' || fromSnap === 'light') return fromSnap
  return undefined
}

function readColorScheme(themeService: unknown): 'light' | 'dark' {
  const authoritative = readAuthoritativeColorScheme(themeService)
  if (authoritative) return authoritative
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark'
  }
  return 'light'
}

function applyOptimisticPatch(base: AgyThemeConfigSnapshot, changes: ThemePatch): AgyThemeConfigSnapshot {
  return {
    ...base,
    ...(changes.dshTheme ? { dshTheme: changes.dshTheme, activeTheme: changes.dshTheme } : {}),
    ...(changes.agyTheme ? { agyTheme: changes.agyTheme, agyAutoTheme: changes.agyTheme } : {}),
  }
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
  let lastStatusThemeConfig: AgyThemeConfigSnapshot | undefined
  let committedConfig: AgyThemeConfigSnapshot | undefined
  let inFlightChanges: ThemePatch = {}
  let pendingChanges: ThemePatch = {}
  let flushPromise: Promise<void> | undefined
  let requestGen = 0

  function update(patch: Partial<ThemeState> = {}) {
    const previous = state.getSnapshot()
    const { status, family } = engine.getSnapshot()
    if (status?.themeConfig !== undefined && status.themeConfig !== lastStatusThemeConfig) {
      lastStatusThemeConfig = status.themeConfig
      committedConfig = status.themeConfig
    }
    const optimisticOverlay = { ...inFlightChanges, ...pendingChanges }
    const hasOverlay = optimisticOverlay.dshTheme !== undefined || optimisticOverlay.agyTheme !== undefined
    const derivedConfig = committedConfig
      ? (hasOverlay ? applyOptimisticPatch(committedConfig, optimisticOverlay) : committedConfig)
      : previous.config
    const nextConfig = patch.config !== undefined ? patch.config : derivedConfig
    const available = installed && status?.themesEnabled === true && nextConfig !== undefined
    const active = resolveActiveTheme(available, family === 'agy-acp', nextConfig)
    const colorScheme = patch.colorScheme ?? previous.colorScheme
    const nextSaving = patch.saving ?? previous.saving
    const nextSaveFailed = patch.saveFailed ?? previous.saveFailed
    if (
      nextConfig !== previous.config
      || available !== previous.available
      || active !== previous.active
      || family !== previous.family
      || colorScheme !== previous.colorScheme
      || nextSaving !== previous.saving
      || nextSaveFailed !== previous.saveFailed
    ) {
      state.set({
        ...previous,
        ...patch,
        config: nextConfig,
        available,
        active,
        family,
        colorScheme,
        saving: nextSaving,
        saveFailed: nextSaveFailed,
      })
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
      const scopeEvents = scope as unknown as {
        on?: (event: string, listener: (snapshot?: unknown) => void) => () => void
      }

      const syncScheme = (snapshot?: unknown) => {
        const snapScheme = (snapshot as { active?: { colorScheme?: string } } | undefined)?.active?.colorScheme
        const scheme = (snapScheme === 'dark' || snapScheme === 'light')
          ? snapScheme
          : readColorScheme(scope.theme)
        update({ colorScheme: scheme })
      }

      const sync = () => {
        const { available, active, colorScheme } = state.getSnapshot()
        if (root) {
          if (available) {
            if (root.getAttribute('data-agy-scheme') !== colorScheme) {
              root.setAttribute('data-agy-scheme', colorScheme)
            }
          } else {
            root.removeAttribute('data-agy-scheme')
          }
        }
        const target: ThemePresetId = available ? active : 'dsh-native'
        if (applied === target) return
        const remove = disposeTokens
        applied = target
        root?.setAttribute('data-agy-theme-transitioning', 'true')
        try {
          disposeTokens = target === 'dsh-native' ? undefined : themeSvc.overrideTokens(PLUGIN_ID, presetTokens[target])
          if (target === 'dsh-native') root?.removeAttribute('data-agy-theme')
          else root?.setAttribute('data-agy-theme', target)
        } finally {
          remove?.()
          const clearTransition = () => root?.removeAttribute('data-agy-theme-transitioning')
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(clearTransition)
          } else {
            clearTransition()
          }
        }
      }

      const stop = state.subscribe(sync)
      const stopThemeEvent = scopeEvents.on?.('theme/change', syncScheme)
      const stopThemeSub = themeSvc.subscribe?.(syncScheme) ?? themeSvc.store?.subscribe?.(syncScheme)
      const media = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : undefined
      const onMediaChange = () => {
        if (readAuthoritativeColorScheme(scope.theme) !== undefined) return
        syncScheme()
      }
      media?.addEventListener?.('change', onMediaChange)

      installed = true
      syncScheme()
      update()
      sync()
      return () => {
        stop()
        stopThemeEvent?.()
        stopThemeSub?.()
        media?.removeEventListener?.('change', onMediaChange)
        disposeTokens?.()
        disposeTokens = undefined
        if (applied !== 'dsh-native' && root?.getAttribute('data-agy-theme') === applied) {
          root.removeAttribute('data-agy-theme')
        }
        applied = 'dsh-native'
        root?.removeAttribute('data-agy-scheme')
        installed = false
        update()
      }
    }, 'agy-acp: hybrid token layer')
  })

  async function flushQueue() {
    while (!lifetime.signal.aborted && (pendingChanges.dshTheme !== undefined || pendingChanges.agyTheme !== undefined)) {
      const batch = pendingChanges
      pendingChanges = {}
      inFlightChanges = batch
      const batchGen = requestGen
      try {
        const response = await fetch(API_CONFIG_PATH, {
          method: 'POST', credentials: 'same-origin', signal: lifetime.signal,
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(batch),
        })
        if (!response.ok) throw new Error(`AGY config HTTP ${response.status}`)
        const saved = await response.json() as AgyThemeConfigSnapshot
        inFlightChanges = {}
        if (lifetime.signal.aborted) return
        committedConfig = saved
        lastStatusThemeConfig = saved
        ;(engine as { patchThemeConfig?: (cfg: AgyThemeConfigSnapshot) => void }).patchThemeConfig?.(saved)
        const hasPending = pendingChanges.dshTheme !== undefined || pendingChanges.agyTheme !== undefined
        if (!hasPending && batchGen === requestGen) {
          update({ config: saved, saving: false, saveFailed: false })
        }
      } catch {
        inFlightChanges = {}
        if (lifetime.signal.aborted) return
        const hasPending = pendingChanges.dshTheme !== undefined || pendingChanges.agyTheme !== undefined
        if (!hasPending && batchGen === requestGen) {
          update({ config: committedConfig, saving: false, saveFailed: true })
        }
      }
    }
  }

  function persist(changes: ThemePatch) {
    const { config, available } = state.getSnapshot()
    if (!config || !available || lifetime.signal.aborted) return Promise.resolve()
    committedConfig = committedConfig ?? config
    requestGen += 1
    pendingChanges = { ...pendingChanges, ...changes }
    const optimistic = applyOptimisticPatch(committedConfig, { ...inFlightChanges, ...pendingChanges })
    update({ config: optimistic, saving: true, saveFailed: false })
    if (!flushPromise) {
      flushPromise = flushQueue().finally(() => { flushPromise = undefined })
    }
    return flushPromise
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
    /** Restore both engine themes to defaults (dsh-native / gemini-optical). */
    resetDefaults: () => persist({ dshTheme: 'dsh-native', agyTheme: 'gemini-optical' }),
  }
}

export type ThemeController = ReturnType<typeof createThemeController>
