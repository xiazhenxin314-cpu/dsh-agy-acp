/** Resolves per-engine persisted themes and subscribes to the `./themes` subpath plugin, which owns every UI/UX setting. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import { API_CONFIG_PATH, API_THEMES_STATUS_PATH, PLUGIN_ID, type ThemePresetId } from '../../../shared/constants.js'
import type {
  AgyThemesConfigSnapshot, AgyThemesStatusResponse, UpdateAgyThemesConfigRequest,
} from '../../../shared/contracts.js'
import type { RuntimeFamily } from '../../../shared/family.js'
import { createState } from '../../state.js'
import type { EngineStore } from '../engine-toggle/store.js'
import { clearThemeBootHint, readThemeBootHint, writeThemeBootHint, type ThemeBootHint } from './boot-hint.js'
import { presetTokens } from './presets.js'
import { resolveActiveTheme } from './priority.js'

interface ThemeState {
  /** True once the `./themes` entry answers `enabled: true`; the Settings theme sub-tab and picker follow this. */
  enabled: boolean
  available: boolean
  active: ThemePresetId
  family: RuntimeFamily
  colorScheme: 'light' | 'dark'
  config?: AgyThemesConfigSnapshot
  saving: boolean
  saveFailed: boolean
}

type ThemePatch = UpdateAgyThemesConfigRequest

/** Bounded cold-boot windows: a hung status response or a tab that never binds must not pin the hint. */
const THEMES_STATUS_TIMEOUT_MS = 3_000
const PROVISIONAL_BOOT_TIMEOUT_MS = 4_000
const BOOT_PENDING_ATTRIBUTE = 'data-agy-theme-boot-pending'

/**
 * DOM-layer view of the resolved theme. Provisional pre-hydration tokens may paint here
 * while `state.available` stays authoritative-only, so React animation consumers never
 * mount from a hint whose config is not authoritative yet.
 */
interface ThemeLayer {
  available: boolean
  active: ThemePresetId
  staticVisualMode: boolean
}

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

function applyOptimisticPatch(base: AgyThemesConfigSnapshot, changes: ThemePatch): AgyThemesConfigSnapshot {
  return {
    ...base,
    ...changes,
    ...(changes.dshTheme ? { activeTheme: changes.dshTheme } : {}),
    ...(changes.agyTheme ? { agyAutoTheme: changes.agyTheme } : {}),
  }
}

function hasPatch(changes: ThemePatch): boolean {
  return Object.keys(changes).length > 0
}

export function createThemeController(ctx: Context, engine: EngineStore) {
  const state = createState<ThemeState>({
    enabled: false,
    available: false,
    active: 'dsh-native',
    family: 'dsh',
    colorScheme: 'light',
    saving: false,
    saveFailed: false,
  })
  const lifetime = new AbortController()
  let installed = false
  let provisionalHint: ThemeBootHint | undefined = readThemeBootHint()
  let provisionalExpired = false
  let bootTimer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  const layer: ThemeLayer = { available: false, active: 'dsh-native', staticVisualMode: true }
  let committedConfig: AgyThemesConfigSnapshot | undefined
  let inFlightChanges: ThemePatch = {}
  let pendingChanges: ThemePatch = {}
  let pendingWaiters: Array<(ok: boolean) => void> = []
  let flushPromise: Promise<void> | undefined
  let statusRequest: Promise<void> | undefined

  function clearBootDeadline() {
    if (bootTimer === undefined) return
    clearTimeout(bootTimer)
    bootTimer = undefined
  }

  /** Hide the fallback Hero only while an AGY engine is still expected to bind. */
  function syncBootPendingMarker(pending: boolean) {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    if (!root) return
    if (pending) {
      if (root.getAttribute(BOOT_PENDING_ATTRIBUTE) !== 'true') root.setAttribute(BOOT_PENDING_ATTRIBUTE, 'true')
    } else if (root.getAttribute(BOOT_PENDING_ATTRIBUTE) !== null) {
      root.removeAttribute(BOOT_PENDING_ATTRIBUTE)
    }
  }

  function update(patch: Partial<ThemeState> & { resetConfig?: boolean } = {}) {
    const previous = state.getSnapshot()
    const snapshot = engine.getSnapshot()
    const engineBound = snapshot.handoff !== true && snapshot.sessionId !== undefined
    const boundFamily: RuntimeFamily | undefined = engineBound ? snapshot.family : undefined
    const familyMatchesHint = boundFamily !== undefined
      && provisionalHint !== undefined && boundFamily === provisionalHint.family
    const configReady = committedConfig !== undefined
    // The hint keeps the pre-hydration theme only until the retained engine settles it:
    // the engine disagrees with the hinted family, or the hinted family's authoritative
    // config is known. A status reply that arrives first must never end it.
    const bindingSettlesProvisional = boundFamily !== undefined && (!familyMatchesHint || configReady)
    const usingProvisional = installed
      && provisionalHint !== undefined
      && !provisionalExpired
      && !bindingSettlesProvisional
    // A main-view handoff has no session: hold the theme instead of flashing native.
    const family = usingProvisional
      ? provisionalHint!.family
      : snapshot.handoff ? previous.family : snapshot.family
    const optimisticOverlay = { ...inFlightChanges, ...pendingChanges }
    const derivedConfig = committedConfig
      ? (hasPatch(optimisticOverlay) ? applyOptimisticPatch(committedConfig, optimisticOverlay) : committedConfig)
      : previous.config
    const nextConfig = patch.resetConfig
      ? undefined
      : patch.config !== undefined ? patch.config : derivedConfig
    const enabled = patch.enabled ?? previous.enabled
    const authoritativeAvailable = installed && enabled && nextConfig !== undefined && !usingProvisional
    const available = authoritativeAvailable
    const active = authoritativeAvailable
      ? resolveActiveTheme(true, family === 'agy-acp', nextConfig)
      : usingProvisional
        ? provisionalHint!.active
        : 'dsh-native'
    layer.available = usingProvisional || authoritativeAvailable
    layer.active = active
    layer.staticVisualMode = usingProvisional
      ? provisionalHint!.staticVisualMode
      : nextConfig ? Boolean(nextConfig.staticVisualMode) : true
    const provisionalPending = usingProvisional
      && provisionalHint!.family === 'agy-acp'
      && !engineBound
    if (installed && !usingProvisional && provisionalHint !== undefined) {
      provisionalHint = undefined
      clearBootDeadline()
      // Disposal is not a status failure: keep the last written hint for this tab.
      if (!authoritativeAvailable && !disposed) clearThemeBootHint()
    }
    if (authoritativeAvailable) {
      if (active !== 'dsh-native') {
        writeThemeBootHint({ active, family, staticVisualMode: Boolean(nextConfig?.staticVisualMode) })
      } else {
        clearThemeBootHint()
      }
    }
    if (usingProvisional && bootTimer === undefined && !provisionalExpired) {
      bootTimer = setTimeout(() => {
        bootTimer = undefined
        if (provisionalHint === undefined) return
        provisionalExpired = true
        update()
      }, PROVISIONAL_BOOT_TIMEOUT_MS)
    }
    // Provisional config stays internal: React only sees an authoritative config.
    const stateConfig = usingProvisional ? undefined : nextConfig
    const colorScheme = patch.colorScheme ?? previous.colorScheme
    const nextSaving = patch.saving ?? previous.saving
    const nextSaveFailed = patch.saveFailed ?? previous.saveFailed
    if (
      stateConfig !== previous.config
      || enabled !== previous.enabled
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
        enabled,
        config: stateConfig,
        available,
        active,
        family,
        colorScheme,
        saving: nextSaving,
        saveFailed: nextSaveFailed,
      })
    }
    syncBootPendingMarker(provisionalPending)
  }
  function refresh() {
    return statusRequest ??= loadThemes().finally(() => { statusRequest = undefined })
  }

  async function loadThemes() {
    const startConfig = committedConfig
    const dropProvisionalOnFailure = () => {
      if (committedConfig === undefined && provisionalHint !== undefined) {
        provisionalHint = undefined
        clearBootDeadline()
        clearThemeBootHint()
        update({ enabled: false, resetConfig: true, saving: false, saveFailed: false })
      }
    }
    // A hung status request must not pin the provisional window, and the deadline also
    // releases `statusRequest` so a later refresh can retry the endpoint.
    const request = new AbortController()
    const abortOnDispose = () => request.abort()
    lifetime.signal.addEventListener('abort', abortOnDispose, { once: true })
    const deadline = setTimeout(() => request.abort(), THEMES_STATUS_TIMEOUT_MS)
    try {
      const response = await fetch(API_THEMES_STATUS_PATH, { signal: request.signal, credentials: 'same-origin' })
      if (!response.ok && response.status !== 404) {
        if (!lifetime.signal.aborted) dropProvisionalOnFailure()
        return
      }
      const data = response.ok ? await response.json() as AgyThemesStatusResponse : undefined
      if (lifetime.signal.aborted || flushPromise || committedConfig !== startConfig) return
      if (data?.enabled !== true) {
        provisionalHint = undefined
        clearBootDeadline()
        clearThemeBootHint()
        committedConfig = undefined
        update({ enabled: false, resetConfig: true, saving: false, saveFailed: false })
        return
      }
      // Keep the hint: `update` decides whether the retained engine already settled it.
      committedConfig = data
      update({ enabled: true, config: data, saving: false, saveFailed: false })
    } catch {
      // A teardown abort is not a status failure. A transient error on an already
      // committed theme stays quiet, but a cold-boot hint must fail closed.
      if (!lifetime.signal.aborted) dropProvisionalOnFailure()
    } finally {
      clearTimeout(deadline)
      lifetime.signal.removeEventListener('abort', abortOnDispose)
    }
  }

  ctx.effect(() => {
    const root = typeof document === 'undefined' ? undefined : document.documentElement
    const syncStatic = () => {
      const value = String(layer.available && layer.staticVisualMode)
      if (root && root.getAttribute('data-agy-static') !== value) root.setAttribute('data-agy-static', value)
    }
    const stop = engine.subscribe(() => update())
    const stopStatic = state.subscribe(syncStatic)
    syncStatic()
    update()
    void refresh()
    return () => {
      stop()
      stopStatic()
      clearBootDeadline()
      lifetime.abort()
      root?.removeAttribute('data-agy-static')
      root?.removeAttribute(BOOT_PENDING_ATTRIBUTE)
    }
  }, 'agy-acp: theme status subscription and static flag')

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

      const disposeLayer = () => {
        const remove = disposeTokens
        disposeTokens = undefined
        applied = 'dsh-native'
        root?.removeAttribute('data-agy-theme')
        root?.removeAttribute('data-agy-theme-transitioning')
        remove?.()
      }

      const sync = () => {
        const { colorScheme } = state.getSnapshot()
        if (root) {
          if (layer.available) {
            if (root.getAttribute('data-agy-scheme') !== colorScheme) root.setAttribute('data-agy-scheme', colorScheme)
          } else {
            root.removeAttribute('data-agy-scheme')
          }
        }
        const target: ThemePresetId = layer.available ? layer.active : 'dsh-native'
        // Native/disabled themes keep zero token overrides and no transition rAF.
        if (target === 'dsh-native') {
          if (applied !== 'dsh-native' || disposeTokens !== undefined) disposeLayer()
          return
        }
        if (applied === target) return
        const remove = disposeTokens
        applied = target
        root?.setAttribute('data-agy-theme-transitioning', 'true')
        try {
          disposeTokens = themeSvc.overrideTokens(PLUGIN_ID, presetTokens[target])
          root?.setAttribute('data-agy-theme', target)
        } finally {
          remove?.()
          const clearTransition = () => root?.removeAttribute('data-agy-theme-transitioning')
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(clearTransition)
          else clearTransition()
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
        applied = 'dsh-native'
        disposed = true
        clearBootDeadline()
        root?.removeAttribute('data-agy-theme')
        root?.removeAttribute('data-agy-theme-transitioning')
        root?.removeAttribute('data-agy-scheme')
        root?.removeAttribute(BOOT_PENDING_ATTRIBUTE)
        installed = false
        update()
      }
    }, 'agy-acp: hybrid token layer')
  })

  async function flushQueue() {
    while (!lifetime.signal.aborted && hasPatch(pendingChanges)) {
      const batch = pendingChanges
      const batchWaiters = pendingWaiters
      pendingChanges = {}
      pendingWaiters = []
      inFlightChanges = batch
      try {
        const response = await fetch(API_CONFIG_PATH, {
          method: 'POST', credentials: 'same-origin', signal: lifetime.signal,
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(batch),
        })
        if (!response.ok) throw new Error(`AGY themes config HTTP ${response.status}`)
        const saved = await response.json() as Partial<AgyThemesConfigSnapshot>
        inFlightChanges = {}
        if (lifetime.signal.aborted) {
          for (const resolve of batchWaiters) resolve(false)
          return
        }
        const base = committedConfig ?? state.getSnapshot().config
        const merged = { ...(base ?? ({} as AgyThemesConfigSnapshot)), ...saved } as AgyThemesConfigSnapshot
        committedConfig = merged
        const hasPending = hasPatch(pendingChanges)
        if (!hasPending) update({ config: merged, saving: false, saveFailed: false })
        for (const resolve of batchWaiters) resolve(true)
      } catch {
        inFlightChanges = {}
        if (lifetime.signal.aborted) {
          for (const resolve of batchWaiters) resolve(false)
          return
        }
        const hasPending = hasPatch(pendingChanges)
        if (!hasPending) update({ config: committedConfig, saving: false, saveFailed: true })
        for (const resolve of batchWaiters) resolve(false)
      }
    }
    for (const resolve of pendingWaiters) resolve(false)
    pendingWaiters = []
    if (!lifetime.signal.aborted && state.getSnapshot().saving) update({ saving: false })
  }

  function persist(changes: ThemePatch): Promise<boolean> {
    const { config, available } = state.getSnapshot()
    if (!config || !available || lifetime.signal.aborted) return Promise.resolve(false)
    committedConfig = committedConfig ?? config
    pendingChanges = { ...pendingChanges, ...changes }
    // A flush claims its batch synchronously, so register the receipt first.
    const receipt = new Promise<boolean>(resolve => { pendingWaiters.push(resolve) })
    const optimistic = applyOptimisticPatch(committedConfig, { ...inFlightChanges, ...pendingChanges })
    update({ config: optimistic, saving: true, saveFailed: false })
    if (!flushPromise) flushPromise = flushQueue().finally(() => { flushPromise = undefined })
    return receipt
  }

  return {
    getSnapshot: state.getSnapshot,
    subscribe: state.subscribe,
    /** Re-read the `./themes` status endpoint once; callers mount-time refresh without polling. */
    refresh,
    /** Persist one visual/Hero setting optimized for the active engine family. */
    choose: (preset: ThemePresetId) => {
      const { family } = state.getSnapshot()
      return persist(family === 'agy-acp' ? { agyTheme: preset } : { dshTheme: preset })
    },
    /** Explicitly persist a theme for either DSH or AGY (used in Settings). */
    chooseFor: (family: RuntimeFamily, preset: ThemePresetId) =>
      persist(family === 'agy-acp' ? { agyTheme: preset } : { dshTheme: preset }),
    /** Restore both engine themes to defaults (dsh-native / gemini-optical). */
    resetDefaults: () => persist({ dshTheme: 'dsh-native', agyTheme: 'gemini-optical' }),
    /** Persist any `./themes`-owned setting (Hero copy, ASCII backdrop, 0-GPU static mode). */
    updateConfig: (changes: ThemePatch) => persist(changes),
  }
}

export type ThemeController = ReturnType<typeof createThemeController>
