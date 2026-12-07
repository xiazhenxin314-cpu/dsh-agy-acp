import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { setImmediate as drain } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { Window } from 'happy-dom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import ts from 'typescript'
import { engineCss } from '../../src/client/features/engine-toggle/styles.ts'
import { heroCordisCss } from '../../src/client/features/hero-cordis/styles.ts'
import { modelSelectorCss } from '../../src/client/features/model-selector/styles.ts'
import { settingsPanelCss } from '../../src/client/features/settings-panel/styles.ts'
import { telemetryCss } from '../../src/client/features/telemetry/styles.ts'
import { composerCss } from '../../src/client/features/theme-engine/composer-css.ts'
import {
  COMPOSER_BLUR_RECHECK_MS,
  COMPOSER_IDLE_CLEAR_MS,
  COMPOSER_SUBMITTING_ENTER_MS,
  COMPOSER_WORKING_ENTER_MS,
  COMPOSER_WORKING_EXIT_MS,
  bindComposerEditingIntent,
  buildComposerStateAttributes,
  createComposerStateMachine,
  hasComposerEditingIntent,
  resolveComposerState,
  type ComposerStateFacts,
  type ComposerTimerScheduler,
} from '../../src/client/features/theme-engine/composer-state.ts'
import { glyphCss } from '../../src/client/features/theme-engine/glyph-css.ts'
import {
  evaluateMotionPolicy,
  isMotionStatic,
  observeMotionMedia,
  readDocumentStaticFlag,
  readMotionMediaSnapshot,
} from '../../src/client/features/theme-engine/motion-policy.ts'
import { presetTokens } from '../../src/client/features/theme-engine/presets.ts'
import { themeCss } from '../../src/client/features/theme-engine/styles.ts'
import { surfaceCss } from '../../src/client/features/theme-engine/surface-css.ts'
import { WORKBENCH_STYLES } from '../../src/client/features/workbench/styles.ts'
import { THEME_IDS, type ThemePresetId } from '../../src/shared/constants.ts'
import { createFixture, createThemesStatus, findAllElements, findElement, status } from './bundle-fixture.ts'
import { createAgyFileMentionsResolver, parseAssistantFileMention } from '../../src/client/features/chat-file-mentions/register.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '../..')
const clientBundleCode = await readFile(new URL('../../lib/client.js', import.meta.url), 'utf8')

// ── In-memory TS/TSX loader for client feature modules needing JSX or .js->.ts/.tsx resolution ──

function loadClientModule<T = Record<string, unknown>>(relPathFromRepo: string): T {
  const baseRequire = createRequire(import.meta.url)
  const cache = new Map<string, { exports: unknown }>()

  function resolveModulePath(fromFile: string, specifier: string): string {
    if (!specifier.startsWith('.')) return specifier
    const raw = resolve(dirname(fromFile), specifier)
    const candidates = [
      raw,
      raw.replace(/\.js$/, '.ts'),
      raw.replace(/\.js$/, '.tsx'),
      `${raw}.ts`,
      `${raw}.tsx`,
    ]
    for (const candidate of candidates) {
      try {
        readFileSync(candidate, 'utf8')
        return candidate
      } catch {
        // try next extension
      }
    }
    return raw
  }

  function loadFile(absPath: string): unknown {
    const cached = cache.get(absPath)
    if (cached) return cached.exports
    const source = readFileSync(absPath, 'utf8')
    const transpiled = ts.transpileModule(source, {
      fileName: absPath,
      compilerOptions: {
        target: ts.ScriptTarget.ES2023,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    })
    const mod = { exports: {} as unknown }
    cache.set(absPath, mod)
    const localRequire = (specifier: string) => {
      if (!specifier.startsWith('.')) return baseRequire(specifier)
      return loadFile(resolveModulePath(absPath, specifier))
    }
    const fn = new Function('require', 'module', 'exports', transpiled.outputText)
    fn(localRequire, mod, mod.exports)
    return mod.exports
  }

  return loadFile(resolve(repoRoot, relPathFromRepo)) as T
}

// ── Happy-DOM + React 19 test mount helpers ──

interface MatchMediaRule {
  matches: boolean
  listeners: Set<() => void>
  setMatches: (next: boolean) => void
}

function createDomTestEnv(mediaInitial: Record<string, boolean> = {}) {
  const win = new Window({ url: 'https://localhost:3080/' })
  const mediaRules = new Map<string, MatchMediaRule>()

  const getRule = (query: string): MatchMediaRule => {
    let rule = mediaRules.get(query)
    if (!rule) {
      const listeners = new Set<() => void>()
      rule = {
        matches: Boolean(mediaInitial[query]),
        listeners,
        setMatches(next: boolean) {
          if (rule!.matches === next) return
          rule!.matches = next
          for (const listener of [...listeners]) listener()
        },
      }
      mediaRules.set(query, rule)
    }
    return rule
  }

  const matchMedia = (query: string) => {
    const rule = getRule(query)
    return {
      media: query,
      get matches() { return rule.matches },
      addEventListener: (_type: string, fn: () => void) => { rule.listeners.add(fn) },
      removeEventListener: (_type: string, fn: () => void) => { rule.listeners.delete(fn) },
      addListener: (fn: () => void) => { rule.listeners.add(fn) },
      removeListener: (fn: () => void) => { rule.listeners.delete(fn) },
      dispatchEvent: () => true,
    }
  }

  Object.defineProperty(win, 'matchMedia', { value: matchMedia, configurable: true, writable: true })

  const prev = new Map<string, PropertyDescriptor | undefined>()
  const globalKeys = [
    'IS_REACT_ACT_ENVIRONMENT',
    'window',
    'document',
    'navigator',
    'Node',
    'Element',
    'HTMLElement',
    'SVGElement',
    'MutationObserver',
    'KeyboardEvent',
    'MouseEvent',
    'Event',
    'CustomEvent',
    'getComputedStyle',
  ] as const

  for (const key of globalKeys) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  }

  const assignGlobal = (key: string, value: unknown) => {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  }

  assignGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  assignGlobal('window', win)
  assignGlobal('document', win.document)
  assignGlobal('navigator', win.navigator)
  assignGlobal('Node', win.Node)
  assignGlobal('Element', win.Element)
  assignGlobal('HTMLElement', win.HTMLElement)
  assignGlobal('SVGElement', win.SVGElement)
  assignGlobal('MutationObserver', win.MutationObserver)
  assignGlobal('KeyboardEvent', win.KeyboardEvent)
  assignGlobal('MouseEvent', win.MouseEvent)
  assignGlobal('Event', win.Event)
  assignGlobal('CustomEvent', win.CustomEvent)
  assignGlobal('getComputedStyle', win.getComputedStyle.bind(win))

  const roots: Root[] = []
  const mount = (node: React.ReactNode) => {
    const container = win.document.createElement('div')
    win.document.body.appendChild(container)
    const root = createRoot(container as unknown as globalThis.Element)
    roots.push(root)
    act(() => { root.render(node) })
    return { container, root }
  }

  const cleanup = () => {
    for (const root of roots) {
      act(() => { root.unmount() })
    }
    for (const [key, desc] of prev) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else Reflect.deleteProperty(globalThis, key)
    }
    win.close()
  }

  return { win, document: win.document, getRule, matchMedia, mount, cleanup }
}

// ── WCAG 2.1 contrast helpers ──

function parseHexRgb(hex: string): [number, number, number] {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim())
  assert.ok(match, `Expected 6-digit hex color, got: ${hex}`)
  const n = Number.parseInt(match[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexRgb(hex).map(channel => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex)
  const l2 = relativeLuminance(bgHex)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

// ── Fake deterministic timer scheduler for FSM hysteresis verification ──

function createFakeScheduler() {
  let now = 0
  let nextId = 1
  const tasks = new Map<number, { at: number; fn: () => void }>()

  const scheduler: ComposerTimerScheduler = {
    setTimeout(fn: () => void, ms: number) {
      const id = nextId++
      tasks.set(id, { at: now + ms, fn })
      return id
    },
    clearTimeout(handle: unknown) {
      if (typeof handle === 'number') tasks.delete(handle)
    },
  }

  function advanceBy(ms: number) {
    const target = now + ms
    while (true) {
      let earliestId: number | undefined
      let earliestAt = Infinity
      for (const [id, task] of tasks) {
        if (task.at <= target && task.at < earliestAt) {
          earliestAt = task.at
          earliestId = id
        }
      }
      if (earliestId === undefined) break
      const task = tasks.get(earliestId)!
      tasks.delete(earliestId)
      now = task.at
      task.fn()
    }
    now = target
  }

  return {
    scheduler,
    advanceBy,
    pendingCount: () => tasks.size,
  }
}

function baseFacts(overrides: Partial<ComposerStateFacts> = {}): ComposerStateFacts {
  return {
    sessionId: 's1',
    customThemeActive: true,
    phase: 'active',
    visible: true,
    inputPhase: 'plain',
    hasDraft: false,
    hasAttachments: false,
    hasClaim: false,
    composing: false,
    editingIntent: false,
    editorFocused: false,
    sessionRunning: false,
    hasError: false,
    isLocked: false,
    ...overrides,
  }
}

function loadBundledClient(globals: object = {}) {
  const declarations: { id: string; factory: (load: (id: string) => unknown) => unknown }[] = []
  const stateSlots: unknown[] = []
  let cursor = 0
  const ALLOWED = new Set(['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis'])
  const jsx = (type: unknown, props: unknown) => ({ type, props })
  const extraWindow = (globals as { window?: object }).window
  runInNewContext(clientBundleCode, {
    AbortController,
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    ...globals,
    window: {
      __ModuleLoader__: { load: (declaration: (typeof declarations)[number]) => declarations.push(declaration) },
      ...(extraWindow ?? {}),
    },
  }, { filename: 'lib/client.js', timeout: 1000 })
  assert.equal(declarations.length, 1)
  const client = declarations[0].factory(id => {
    assert.ok(ALLOWED.has(id), `Unexpected runtime require: ${id}`)
    if (id === 'react') {
      return {
        useSyncExternalStore: (_: unknown, get: () => unknown) => get(),
        useState: <T,>(init: T | (() => T)) => {
          const idx = cursor++
          if (!(idx in stateSlots)) stateSlots[idx] = typeof init === 'function' ? (init as () => T)() : init
          return [stateSlots[idx] as T, (next: T | ((prev: T) => T)) => {
            stateSlots[idx] = typeof next === 'function' ? (next as (prev: T) => T)(stateSlots[idx] as T) : next
          }] as const
        },
        useRef: <T,>(init: T) => ({ current: init }),
        useId: () => 'bundle-test-id',
        useMemo: <T,>(fn: () => T) => fn(),
        useEffect: () => {},
        useLayoutEffect: () => {},
      }
    }
    if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: Symbol('Fragment') }
    return {}
  }) as { apply: (context: unknown) => void; inject: string[] }
  return { ...client, render: (fn: () => unknown) => { cursor = 0; return fn() } }
}

// ============================================================================
// 1. presets.ts: WCAG contrast math, warning lock, D6 menu protection, plugin vars
// ============================================================================

test('presets.ts passes WCAG 2.1 contrast math across all 6 theme modes and protects menu glass tokens', () => {
  const presets = ['gemini-optical', 'prism-titanium', 'editorial-warm'] as const
  const modes = ['light', 'dark'] as const

  const opaqueSurfaces = [
    '--dsw-alias-bg-base',
    '--dsw-specific-sidebar-fill',
    '--dsw-alias-bg-layer-1',
    '--dsw-alias-bg-layer-2',
    '--dsw-alias-bg-layer-3',
    '--dsw-specific-input-major',
    '--dsw-alias-card-fill',
    '--dsw-alias-card-fill-hover',
    '--dsw-alias-bg-overlay',
    '--dsw-specific-bubble',
  ] as const

  const textSurfaces = [
    '--dsw-alias-bg-base',
    '--dsw-alias-bg-layer-1',
    '--dsw-alias-bg-layer-2',
    '--dsw-alias-bg-layer-3',
    '--dsw-alias-card-fill',
    '--dsw-alias-bg-overlay',
  ] as const

  const shikiSyntaxTokens = [
    '--shiki-token-keyword',
    '--shiki-token-function',
    '--shiki-token-string',
    '--shiki-token-constant',
    '--shiki-token-comment',
    '--shiki-token-parameter',
    '--shiki-token-string-expression',
    '--shiki-token-punctuation',
    '--shiki-token-link',
  ] as const

  const stateLabelTokens = [
    '--dsw-alias-state-business-primary',
    '--dsw-alias-state-done-primary',
    '--dsw-alias-state-error-primary',
    '--dsw-alias-state-success-primary',
    '--dsw-alias-state-warn-label',
  ] as const

  const requiredPluginVars = [
    '--agy-neon-primary',
    '--agy-neon-secondary',
    '--agy-neon-working',
    '--agy-neon-error',
    '--agy-neon-locked',
    '--agy-control-border',
    '--agy-acp-specular',
    '--agy-acp-ambient-1',
    '--agy-acp-ambient-2',
    '--agy-hero-title-grad',
    '--agy-hero-badge-border',
    '--agy-hero-badge-bg',
    '--agy-hero-badge-ink',
  ] as const

  for (const presetId of presets) {
    const tokens = presetTokens[presetId]

    // D6: never override host menu glass variables
    assert.equal('--dsw-menu-surface-fill' in tokens, false, `${presetId} must not override --dsw-menu-surface-fill`)
    assert.equal('--dsw-menu-backdrop-filter' in tokens, false, `${presetId} must not override --dsw-menu-backdrop-filter`)

    // Warning lock exact palette check
    assert.equal(tokens['--agy-neon-locked'].light, '#735014', `${presetId} light warning lock`)
    assert.equal(tokens['--agy-neon-locked'].dark, '#e7be7a', `${presetId} dark warning lock`)

    // Presence of plugin neon, optical & hero vars
    for (const varName of requiredPluginVars) {
      assert.ok(tokens[varName]?.light && tokens[varName]?.dark, `${presetId} missing ${varName}`)
    }

    for (const mode of modes) {
      const val = (key: string) => tokens[key][mode]

      // Primary ink >= 7:1 on all opaque surfaces
      const primaryInk = val('--dsw-alias-label-primary')
      for (const surface of opaqueSurfaces) {
        const ratio = contrastRatio(primaryInk, val(surface))
        assert.ok(ratio >= 7.0, `${presetId}/${mode} primary on ${surface}: ${ratio.toFixed(2)} < 7.0`)
      }

      // Shiki foreground >= 7:1 on code surfaces
      const shikiFg = val('--shiki-foreground')
      for (const codeBg of ['--shiki-background', '--dsw-alias-markdown-code-block']) {
        const ratio = contrastRatio(shikiFg, val(codeBg))
        assert.ok(ratio >= 7.0, `${presetId}/${mode} --shiki-foreground on ${codeBg}: ${ratio.toFixed(2)} < 7.0`)
      }

      // Secondary / tertiary / links / caption >= 4.5:1 on surfaces
      for (const fg of ['--dsw-alias-label-secondary', '--dsw-alias-label-tertiary', '--dsw-alias-link', '--dsw-alias-label-caption']) {
        for (const surface of textSurfaces) {
          const ratio = contrastRatio(val(fg), val(surface))
          assert.ok(ratio >= 4.5, `${presetId}/${mode} ${fg} on ${surface}: ${ratio.toFixed(2)} < 4.5`)
        }
      }

      // Shiki syntax & comments >= 4.5:1 on code surfaces
      for (const syntaxTok of shikiSyntaxTokens) {
        for (const codeBg of ['--shiki-background', '--dsw-alias-markdown-code-block']) {
          const ratio = contrastRatio(val(syntaxTok), val(codeBg))
          assert.ok(ratio >= 4.5, `${presetId}/${mode} ${syntaxTok} on ${codeBg}: ${ratio.toFixed(2)} < 4.5`)
        }
      }

      // State labels >= 4.5:1 on card/base surfaces
      for (const stateTok of stateLabelTokens) {
        for (const surface of ['--dsw-alias-bg-base', '--dsw-alias-bg-layer-1', '--dsw-alias-card-fill']) {
          const ratio = contrastRatio(val(stateTok), val(surface))
          assert.ok(ratio >= 4.5, `${presetId}/${mode} ${stateTok} on ${surface}: ${ratio.toFixed(2)} < 4.5`)
        }
      }

      // Button info fill vs white label-on-color: >= 6.8:1 in dark mode, >= 4.5:1 in light mode
      const infoBtnRatio = contrastRatio(val('--dsw-alias-label-on-color'), val('--dsw-alias-button-info-fill'))
      const minBtnRatio = mode === 'dark' ? 6.8 : 4.5
      assert.ok(infoBtnRatio >= minBtnRatio, `${presetId}/${mode} button-info-fill contrast ${infoBtnRatio.toFixed(2)} < ${minBtnRatio}`)

      // P1-6 WCAG upgrades: control borders, ghost active border, state idle, caption on bubble-highlight, deep-diving shimmer
      for (const surface of ['--dsw-alias-bg-layer-1', '--dsw-alias-bg-layer-2', '--dsw-alias-bg-overlay']) {
        const ratio = contrastRatio(val('--agy-control-border'), val(surface))
        assert.ok(ratio >= 3.0, `${presetId}/${mode} --agy-control-border on ${surface}: ${ratio.toFixed(2)} < 3.0`)
      }
      const ghostBorderRatio = contrastRatio(val('--dsw-alias-button-ghost-active-border'), val('--dsw-alias-button-ghost-active-fill'))
      assert.ok(ghostBorderRatio >= 3.0, `${presetId}/${mode} ghost-active-border contrast ${ghostBorderRatio.toFixed(2)} < 3.0`)
      for (const surface of ['--dsw-alias-bg-layer-1', '--dsw-alias-card-fill']) {
        const idleRatio = contrastRatio(val('--dsw-alias-state-idle-primary'), val(surface))
        assert.ok(idleRatio >= 3.0, `${presetId}/${mode} state-idle-primary on ${surface}: ${ratioText(idleRatio)} < 3.0`)
      }
      const captionBubbleRatio = contrastRatio(val('--dsw-alias-label-caption'), val('--dsw-specific-bubble-highlight'))
      assert.ok(captionBubbleRatio >= 4.5, `${presetId}/${mode} caption on bubble-highlight: ${captionBubbleRatio.toFixed(2)} < 4.5`)
      for (const surface of ['--dsw-alias-bg-layer-1', '--dsw-specific-bubble-highlight']) {
        const shimmerRatio = contrastRatio(val('--dsw-alias-label-deep-diving-shimmer'), val(surface))
        assert.ok(shimmerRatio >= 4.5, `${presetId}/${mode} deep-diving-shimmer on ${surface}: ${shimmerRatio.toFixed(2)} < 4.5`)
      }
    }
  }
})

function ratioText(r: number): string {
  return r.toFixed(2)
}

// ============================================================================
// 2. controller.ts: colorScheme authority, loop guard, disposal, resetDefaults()
// ============================================================================

test('controller.ts prioritizes authoritative getTheme().active.colorScheme over contradictory OS media, prevents overrideTokens loops, disposes cleanly, and resets defaults', async t => {
  const dom = createDomTestEnv({ '(prefers-color-scheme: dark)': true })
  t.after(dom.cleanup)

  let hostColorScheme: 'light' | 'dark' = 'light' // Contradicts OS dark media query!
  let overrideCallCount = 0
  let disposeCallCount = 0
  let activeLayerTokenRef: object | null = null
  const themeEventListeners = new Set<(snap?: unknown) => void>()

  const liveStatus = structuredClone(status)
  let liveThemes = createThemesStatus({
    dshTheme: 'editorial-warm' as ThemePresetId,
    agyTheme: 'prism-titanium' as ThemePresetId,
    activeTheme: 'editorial-warm' as ThemePresetId,
  })
  const postBodies: Array<Record<string, unknown>> = []

  const fixture = createFixture(
    {
      theme: {
        getTheme: () => ({ active: { colorScheme: hostColorScheme } }),
        overrideTokens: (_id: string, tokens: object) => {
          overrideCallCount += 1
          activeLayerTokenRef = tokens
          // Simulate host emitting theme/change synchronously when tokens override is applied
          for (const listener of themeEventListeners) listener({ active: { colorScheme: hostColorScheme } })
          return () => {
            disposeCallCount += 1
            if (activeLayerTokenRef === tokens) activeLayerTokenRef = null
          }
        },
      },
    },
    liveStatus,
    async (path, init) => {
      if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => liveStatus }
      if (path === '/api/agy-acp-themes/status') return { ok: true, status: 200, json: async () => liveThemes }
      if (path === '/api/agy-acp/config' && init.method === 'POST') {
        const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>
        postBodies.push(body)
        liveThemes = {
          ...liveThemes,
          ...(body.dshTheme ? { dshTheme: body.dshTheme as ThemePresetId, activeTheme: body.dshTheme as ThemePresetId } : {}),
          ...(body.agyTheme ? { agyTheme: body.agyTheme as ThemePresetId } : {}),
          ...(typeof body.staticVisualMode === 'boolean' ? { staticVisualMode: body.staticVisualMode } : {}),
        }
        return { ok: true, status: 200, json: async () => liveThemes }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    },
  )
  t.after(fixture.stop)

  ;(fixture.context as { on: (ev: string, fn: (snap?: unknown) => void) => () => void }).on = (ev, fn) => {
    if (ev === 'theme/change') themeEventListeners.add(fn)
    return () => { themeEventListeners.delete(fn) }
  }

  // Replace fixture globals documentElement & matchMedia so controller uses dom's window.matchMedia
  ;(fixture.globals as Record<string, unknown>).window = dom.win

  const client = loadBundledClient(fixture.globals)
  client.apply(fixture.context)
  await drain()

  // 1. Contradictory OS dark media query is overridden by getTheme().active.colorScheme ('light')
  assert.equal(fixture.rootAttributes.get('data-agy-scheme'), 'light')
  assert.equal(fixture.rootAttributes.get('data-agy-theme'), 'editorial-warm')
  // 2. Self-emitted theme/change during overrideTokens does NOT re-trigger overrideTokens loop
  assert.equal(overrideCallCount, 1)

  // Firing OS prefers-color-scheme change while getTheme() is authoritative does not override host scheme
  dom.getRule('(prefers-color-scheme: dark)').setMatches(false)
  assert.equal(fixture.rootAttributes.get('data-agy-scheme'), 'light')

  // Inverse contradiction: OS is light, host theme switches to dark
  hostColorScheme = 'dark'
  for (const listener of themeEventListeners) listener({ active: { colorScheme: 'dark' } })
  assert.equal(fixture.rootAttributes.get('data-agy-scheme'), 'dark')
  // Changing colorScheme only must NOT re-call overrideTokens
  assert.equal(overrideCallCount, 1)

  const settingsSection = [...fixture.registrations].find(r => r.options.name === 'settings.section' && r.options.id === 'agy-acp')
  assert.ok(settingsSection)
  const renderTree = () => client.render(() => settingsSection.render({ close: () => {}, t: (k: string) => k }))
  let tree = renderTree()
  const themeTab = findElement(tree, el => el.type === 'button' && el.props.id === 'agy-acp-tab-theme')
  assert.ok(themeTab && typeof themeTab.props.onClick === 'function')
  ;(themeTab.props.onClick as () => void)()

  // 3. Switching to dsh-native disposes token layer cleanly
  tree = renderTree()
  const pickerEl = findElement(tree, el => el.type === 'select' && el.props['aria-label'] === 'theme.dshSkin')
  assert.ok(pickerEl && typeof pickerEl.props.onChange === 'function')
  ;(pickerEl.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: 'dsh-native' } })
  await drain()
  assert.equal(disposeCallCount, 1)
  assert.equal(activeLayerTokenRef, null)
  assert.equal(fixture.rootAttributes.has('data-agy-theme'), false)

  // 4. P1-1 split-brain guard: choose preset via controller, then persist staticVisualMode through
  // the theme controller (never engine.updateConfig) and confirm the chosen skin is not reverted.
  ;(pickerEl.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: 'prism-titanium' } })
  await drain()
  assert.equal(fixture.rootAttributes.get('data-agy-theme'), 'prism-titanium')
  tree = renderTree()
  const staticSwitch = findAllElements(
    tree,
    el => el.type === 'input' && el.props.role === 'switch' && el.props['aria-label'] === 'settings.runtime.staticVisualMode',
  )[0]
  assert.ok(staticSwitch && typeof staticSwitch.props.onChange === 'function')
  ;(staticSwitch.props.onChange as (e: { currentTarget: { checked: boolean } }) => void)({ currentTarget: { checked: true } })
  await drain()
  assert.equal(fixture.rootAttributes.get('data-agy-static'), 'true')
  assert.equal(fixture.rootAttributes.get('data-agy-theme'), 'prism-titanium')
  assert.equal(postBodies.some(body => body.staticVisualMode === true), true)

  // 5. resetDefaults() via the Theme sub-panel Reset button resets { dshTheme: 'dsh-native', agyTheme: 'gemini-optical' }
  tree = renderTree()
  const resetBtn = findElement(tree, el => el.type === 'button' && el.props.children === 'theme.reset')
  assert.ok(resetBtn && typeof resetBtn.props.onClick === 'function')
  ;(resetBtn.props.onClick as () => void)()
  await drain()
  assert.deepEqual(postBodies.at(-1), { dshTheme: 'dsh-native', agyTheme: 'gemini-optical' })
  assert.equal(liveThemes.dshTheme, 'dsh-native')
  assert.equal(liveThemes.agyTheme, 'gemini-optical')

  // 6. A disabled `./themes` entry disposes the token layer, omits data-agy-scheme, and never overrides
  const disabledFixture = createFixture(
    {
      theme: {
        getTheme: () => ({ active: { colorScheme: 'light' } }),
        overrideTokens: () => {
          throw new Error('overrideTokens must not be called while ./themes is disabled')
        },
      },
    },
    liveStatus,
  )
  t.after(disabledFixture.stop)
  loadBundledClient(disabledFixture.globals).apply(disabledFixture.context)
  await drain()
  assert.equal(disabledFixture.rootAttributes.has('data-agy-theme'), false)
  assert.equal(disabledFixture.rootAttributes.has('data-agy-scheme'), false)
  const disabledSection = [...disabledFixture.registrations].find(r => r.options.name === 'settings.section' && r.options.id === 'agy-acp')
  assert.ok(disabledSection)
  const disabledTree = disabledSection.render({ close: () => {}, t: (k: string) => k })
  assert.equal(findAllElements(disabledTree, el => el.type === 'button' && el.props.id === 'agy-acp-tab-theme').length, 0)
})

test('ThemePicker.tsx enforces ARIA quartet, keyboard navigation, and selection persistence in happy-dom', async t => {
  const dom = createDomTestEnv()
  t.after(dom.cleanup)

  const { ThemePicker } = loadClientModule<{
    ThemePicker: React.FC<{
      themes: {
        subscribe: (fn: () => void) => () => void
        getSnapshot: () => { available: boolean; active: ThemePresetId; family: 'dsh' | 'agy-acp'; saving: boolean; config: { dshTheme: ThemePresetId; agyTheme: ThemePresetId } }
        choose: (preset: ThemePresetId) => Promise<void>
      }
      useDocumentPortal: () => React.FC<{ children: React.ReactNode }>
      t: (key: string) => string
    }>
  }>('src/client/features/theme-engine/ThemePicker.tsx')

  let snapshot = {
    available: true,
    active: 'gemini-optical' as ThemePresetId,
    family: 'agy-acp' as const,
    saving: false,
    config: { dshTheme: 'dsh-native' as ThemePresetId, agyTheme: 'gemini-optical' as ThemePresetId },
  }
  const listeners = new Set<() => void>()
  const chosen: ThemePresetId[] = []
  const themes = {
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    getSnapshot: () => snapshot,
    choose: async (preset: ThemePresetId) => {
      chosen.push(preset)
      snapshot = { ...snapshot, active: preset, config: { ...snapshot.config, agyTheme: preset } }
      for (const fn of listeners) fn()
    },
  }
  const Portal: React.FC<{ children: React.ReactNode }> = ({ children }) => React.createElement(React.Fragment, null, children)

  const { container } = dom.mount(
    React.createElement(ThemePicker, {
      themes,
      useDocumentPortal: () => Portal,
      t: (key: string) => key,
    }),
  )

  const trigger = container.querySelector('button.agy-acp-theme-trigger') as unknown as HTMLButtonElement
  const menu = container.querySelector('div.agy-acp-theme-popover') as unknown as HTMLDivElement
  assert.ok(trigger && menu)

  let showPopoverCalls = 0
  let hidePopoverCalls = 0
  ;(menu as unknown as { showPopover: () => void }).showPopover = () => {
    showPopoverCalls += 1
    const ev = new dom.win.Event('toggle')
    Object.defineProperty(ev, 'newState', { value: 'open' })
    menu.dispatchEvent(ev)
  }
  ;(menu as unknown as { hidePopover: () => void }).hidePopover = () => {
    hidePopoverCalls += 1
    const ev = new dom.win.Event('toggle')
    Object.defineProperty(ev, 'newState', { value: 'closed' })
    menu.dispatchEvent(ev)
  }

  // ARIA quartet on trigger and menu
  assert.equal(trigger.getAttribute('aria-haspopup'), 'menu')
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  const controlsId = trigger.getAttribute('aria-controls')
  assert.ok(controlsId)
  assert.equal(menu.id, controlsId)
  assert.equal(menu.getAttribute('role'), 'menu')

  const options = [...menu.querySelectorAll('button[role="menuitemradio"]')] as unknown as HTMLButtonElement[]
  assert.equal(options.length, THEME_IDS.length)
  assert.deepEqual(options.map(o => o.getAttribute('aria-checked')), ['false', 'true', 'false', 'false'])
  assert.deepEqual(options.map(o => o.tabIndex), [-1, 0, -1, -1])

  // Trigger ArrowDown opens popover & focuses active option
  await act(async () => {
    trigger.dispatchEvent(new dom.win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }) as unknown as Event)
    await drain()
  })
  assert.equal(showPopoverCalls, 1)
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')
  assert.equal(dom.document.activeElement, options[1])

  // ArrowDown -> index 2, End -> index 3, ArrowDown wraps -> index 0, Home -> index 0, ArrowUp wraps -> index 3
  act(() => {
    menu.dispatchEvent(new dom.win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }) as unknown as Event)
  })
  assert.equal(dom.document.activeElement, options[2])

  act(() => {
    menu.dispatchEvent(new dom.win.KeyboardEvent('keydown', { key: 'End', bubbles: true }) as unknown as Event)
  })
  assert.equal(dom.document.activeElement, options[3])

  act(() => {
    menu.dispatchEvent(new dom.win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }) as unknown as Event)
  })
  assert.equal(dom.document.activeElement, options[0])

  act(() => {
    menu.dispatchEvent(new dom.win.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }) as unknown as Event)
  })
  assert.equal(dom.document.activeElement, options[3])

  act(() => {
    menu.dispatchEvent(new dom.win.KeyboardEvent('keydown', { key: 'Home', bubbles: true }) as unknown as Event)
  })
  assert.equal(dom.document.activeElement, options[0])

  // Escape closes popover and returns focus to trigger
  await act(async () => {
    menu.dispatchEvent(new dom.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event)
    await drain()
  })
  assert.equal(hidePopoverCalls, 1)
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  assert.equal(dom.document.activeElement, trigger)

  // Clicking an option chooses preset and updates aria-checked
  await act(async () => {
    options[3].click()
    await drain()
  })
  assert.deepEqual(chosen, ['editorial-warm'])
  assert.deepEqual(options.map(o => o.getAttribute('aria-checked')), ['false', 'false', 'false', 'true'])

  // P1-7: Tab inside open menu prevents default, hides popover, and restores focus to trigger
  await act(async () => {
    trigger.dispatchEvent(new dom.win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }) as unknown as Event)
    await drain()
  })
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')
  const tabEvent = new dom.win.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
  await act(async () => {
    menu.dispatchEvent(tabEvent as unknown as Event)
    await drain()
  })
  assert.equal(tabEvent.defaultPrevented, true)
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  assert.equal(dom.document.activeElement, trigger)

  // P1-7: Outside light-dismiss (activeElement falls back to document.body before toggle=closed) restores focus to trigger
  await act(async () => {
    trigger.dispatchEvent(new dom.win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }) as unknown as Event)
    await drain()
  })
  ;(dom.document.body as unknown as { focus?: () => void }).focus?.()
  await act(async () => {
    ;(menu as unknown as { hidePopover: () => void }).hidePopover()
    await drain()
  })
  assert.equal(dom.document.activeElement, trigger)

  // P1-7: Moving focus to an external interactive control does NOT steal focus back to trigger on close
  const externalBtn = dom.document.createElement('button') as unknown as HTMLButtonElement
  externalBtn.textContent = 'External'
  dom.document.body.appendChild(externalBtn as unknown as Node)
  await act(async () => {
    trigger.dispatchEvent(new dom.win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }) as unknown as Event)
    await drain()
  })
  externalBtn.focus()
  await act(async () => {
    ;(menu as unknown as { hidePopover: () => void }).hidePopover()
    await drain()
  })
  assert.equal(dom.document.activeElement, externalBtn)
})

test('ThemeSettings.tsx wires per-engine skin selectors and Reset button to resetDefaults()', async t => {
  const dom = createDomTestEnv()
  t.after(dom.cleanup)

  const { ThemeSettings } = loadClientModule<{
    ThemeSettings: React.FC<{
      themes: {
        subscribe: (fn: () => void) => () => void
        getSnapshot: () => { available: boolean; saving: boolean; saveFailed: boolean; config: { dshTheme: ThemePresetId; agyTheme: ThemePresetId } }
        chooseFor: (family: 'dsh' | 'agy-acp', preset: ThemePresetId) => Promise<void>
        resetDefaults: () => Promise<void>
      }
      t: (key: string) => string
    }>
  }>('src/client/features/theme-engine/ThemeSettings.tsx')

  const calls: Array<unknown[]> = []
  let snap = {
    available: true,
    saving: false,
    saveFailed: false,
    config: { dshTheme: 'editorial-warm' as ThemePresetId, agyTheme: 'prism-titanium' as ThemePresetId },
  }
  const listeners = new Set<() => void>()
  const themes = {
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    getSnapshot: () => snap,
    chooseFor: async (family: 'dsh' | 'agy-acp', preset: ThemePresetId) => {
      calls.push(['chooseFor', family, preset])
      snap = {
        ...snap,
        config: {
          ...snap.config,
          ...(family === 'agy-acp' ? { agyTheme: preset } : { dshTheme: preset }),
        },
      }
      for (const fn of listeners) fn()
    },
    resetDefaults: async () => {
      calls.push(['resetDefaults'])
      snap = { ...snap, config: { dshTheme: 'dsh-native', agyTheme: 'gemini-optical' } }
      for (const fn of listeners) fn()
    },
  }

  const { container } = dom.mount(
    React.createElement(ThemeSettings, { themes, t: (key: string) => key }),
  )

  const selects = [...container.querySelectorAll('select')] as unknown as HTMLSelectElement[]
  assert.equal(selects.length, 2)
  assert.equal(selects[0].value, 'prism-titanium')
  assert.equal(selects[1].value, 'editorial-warm')

  const resetBtn = container.querySelector('button.agy-acp-theme-reset') as unknown as HTMLButtonElement
  assert.ok(resetBtn)
  assert.equal(resetBtn.textContent, 'theme.reset')

  act(() => {
    resetBtn.click()
  })
  await drain()

  assert.deepEqual(calls, [['resetDefaults']])
  assert.equal(selects[0].value, 'gemini-optical')
  assert.equal(selects[1].value, 'dsh-native')
})

// ============================================================================
// 4. composer-state.ts & motion-policy.ts: 6-state priority, debounce, WeakSet, static triggers
// ============================================================================

test('composer-state.ts enforces strict priority order and distinct error vs locked lockKind', () => {
  // Priority: hidden > error-or-locked(error) > error-or-locked(locked) > model-working > submitting > typing-active > focused-idle > idle-empty
  const allActive = baseFacts({
    hasError: true,
    isLocked: true,
    sessionRunning: true,
    inputPhase: 'submitting',
    hasDraft: true,
    editorFocused: true,
  })

  // 1. hidden wins over everything (inactive theme, settling phase, or invisible)
  assert.equal(resolveComposerState({ ...allActive, customThemeActive: false }).state, 'hidden')
  assert.equal(resolveComposerState({ ...allActive, phase: 'settling' }).state, 'hidden')
  assert.equal(resolveComposerState({ ...allActive, visible: false }).state, 'hidden')

  // 2. error wins over locked, working, submitting, typing, focused
  const errSnap = resolveComposerState(allActive)
  assert.equal(errSnap.state, 'error-or-locked')
  assert.equal(errSnap.runState, 'error')
  assert.equal(errSnap.lockKind, 'error')

  // 3. locked wins over working, submitting, typing, focused
  const lockSnap = resolveComposerState({ ...allActive, hasError: false })
  assert.equal(lockSnap.state, 'error-or-locked')
  assert.equal(lockSnap.runState, 'locked')
  assert.equal(lockSnap.lockKind, 'locked')

  // 4. model-working wins over submitting, typing, focused
  const workSnap = resolveComposerState({ ...allActive, hasError: false, isLocked: false })
  assert.equal(workSnap.state, 'model-working')
  assert.equal(workSnap.runState, 'working')
  assert.equal(workSnap.lockKind, null)

  // 5. submitting (adjudicating | submitting | sending) wins over typing, focused
  for (const inputPhase of ['adjudicating', 'submitting', 'sending'] as const) {
    const subSnap = resolveComposerState({ ...allActive, hasError: false, isLocked: false, sessionRunning: false, inputPhase })
    assert.equal(subSnap.state, 'submitting')
    assert.equal(subSnap.runState, 'submitting')
  }

  // 6. typing-active wins over focused-idle
  for (const contentOverride of [
    { hasDraft: true },
    { hasAttachments: true },
    { hasClaim: true },
    { composing: true },
    { editingIntent: true },
  ]) {
    const typingSnap = resolveComposerState(baseFacts({ ...contentOverride, editorFocused: true }))
    assert.equal(typingSnap.state, 'typing-active')
    assert.equal(typingSnap.hasContent, true)
  }

  // 7. focused-idle wins over idle-empty
  const focusSnap = resolveComposerState(baseFacts({ editorFocused: true }))
  assert.equal(focusSnap.state, 'focused-idle')
  assert.equal(focusSnap.editorFocused, true)

  // 8. idle-empty baseline
  const idleSnap = resolveComposerState(baseFacts())
  assert.equal(idleSnap.state, 'idle-empty')
  assert.equal(idleSnap.runState, 'idle')
  assert.equal(idleSnap.lockKind, null)

  // Attribute serializer maps lockKind & motion cleanly
  const errAttrs = buildComposerStateAttributes(errSnap, true)
  assert.equal(errAttrs['data-agy-composer-state'], 'error-or-locked')
  assert.equal(errAttrs['data-agy-lock-kind'], 'error')
  assert.equal(errAttrs['data-agy-motion'], 'static')
})

test('composer-state.ts enforces debounce thresholds (60/120/220/100/80ms) and instant 0ms clears on hide/error/session switch', () => {
  assert.equal(COMPOSER_SUBMITTING_ENTER_MS, 60)
  assert.equal(COMPOSER_WORKING_ENTER_MS, 120)
  assert.equal(COMPOSER_WORKING_EXIT_MS, 220)
  assert.equal(COMPOSER_IDLE_CLEAR_MS, 100)
  assert.equal(COMPOSER_BLUR_RECHECK_MS, 80)

  const { scheduler, advanceBy, pendingCount } = createFakeScheduler()
  const history: string[] = []
  const machine = createComposerStateMachine(baseFacts(), snap => { history.push(snap.state) }, scheduler)

  // 1. Submitting: 60ms enter, 0ms instant exit
  machine.update(baseFacts({ inputPhase: 'submitting' }))
  advanceBy(59)
  assert.equal(machine.getSnapshot().state, 'idle-empty')
  advanceBy(1)
  assert.equal(machine.getSnapshot().state, 'submitting')
  machine.update(baseFacts({ inputPhase: 'plain' }))
  assert.equal(machine.getSnapshot().state, 'idle-empty')

  // 2. Working: 120ms enter, unknown sessionRunning doesn't trigger enter or exit, 220ms exit on explicit false
  machine.update(baseFacts({ sessionRunning: true }))
  advanceBy(119)
  assert.equal(machine.getSnapshot().state, 'idle-empty')
  advanceBy(1)
  assert.equal(machine.getSnapshot().state, 'model-working')

  // Undefined sessionRunning keeps model-working without starting exit timer
  machine.update(baseFacts({ sessionRunning: undefined }))
  advanceBy(500)
  assert.equal(machine.getSnapshot().state, 'model-working')

  // Explicit false waits 220ms
  machine.update(baseFacts({ sessionRunning: false }))
  advanceBy(219)
  assert.equal(machine.getSnapshot().state, 'model-working')
  advanceBy(1)
  assert.equal(machine.getSnapshot().state, 'idle-empty')

  // 3. Typing -> idle-empty 100ms clear
  machine.update(baseFacts({ hasDraft: true }))
  assert.equal(machine.getSnapshot().state, 'typing-active')
  machine.update(baseFacts({ hasDraft: false }))
  advanceBy(99)
  assert.equal(machine.getSnapshot().state, 'typing-active')
  advanceBy(1)
  assert.equal(machine.getSnapshot().state, 'idle-empty')

  // 4. Focus immediate enter, 80ms blur recheck
  machine.update(baseFacts({ editorFocused: true }))
  assert.equal(machine.getSnapshot().state, 'focused-idle')
  machine.update(baseFacts({ editorFocused: false }))
  advanceBy(79)
  assert.equal(machine.getSnapshot().state, 'focused-idle')
  advanceBy(1)
  assert.equal(machine.getSnapshot().state, 'idle-empty')

  // 5. Instant 0ms clear on hide, error, and session switch (and pending timers cancelled)
  machine.update(baseFacts({ sessionRunning: true }))
  advanceBy(120)
  assert.equal(machine.getSnapshot().state, 'model-working')
  machine.update(baseFacts({ sessionRunning: false })) // starts 220ms exit timer
  assert.equal(pendingCount(), 1)
  machine.update(baseFacts({ visible: false }))
  assert.equal(machine.getSnapshot().state, 'hidden')
  assert.equal(pendingCount(), 0)

  // Recover & enter working again, then hit error -> 0ms clear
  machine.update(baseFacts({ sessionRunning: true }))
  advanceBy(120)
  assert.equal(machine.getSnapshot().state, 'model-working')
  machine.update(baseFacts({ hasError: true, sessionRunning: true }))
  assert.equal(machine.getSnapshot().state, 'error-or-locked')
  assert.equal(machine.getSnapshot().lockKind, 'error')
  assert.equal(pendingCount(), 0)

  // Recover & enter working on session s1, then switch to s2 -> 0ms clear without waiting 220ms
  machine.update(baseFacts({ sessionId: 's1', sessionRunning: true }))
  advanceBy(120)
  assert.equal(machine.getSnapshot().state, 'model-working')
  machine.update(baseFacts({ sessionId: 's2', sessionRunning: false }))
  assert.equal(machine.getSnapshot().state, 'idle-empty')
  assert.equal(pendingCount(), 0)

  machine.dispose()
  assert.ok(history.length > 0)
})

test('composer-state.ts WeakSet editing-intent binding tracks input/IME/focusout and cleans up cleanly', async t => {
  const dom = createDomTestEnv()
  t.after(dom.cleanup)

  const textbox = dom.document.createElement('div') as unknown as HTMLElement
  textbox.setAttribute('data-composer-input', 'true')
  textbox.setAttribute('role', 'textbox')
  textbox.setAttribute('tabindex', '0')
  dom.document.body.appendChild(textbox as unknown as Node)

  const changes: boolean[] = []
  const dispose = bindComposerEditingIntent(textbox, active => changes.push(active))

  assert.equal(hasComposerEditingIntent(textbox), false)

  // beforeinput sets WeakSet intent
  textbox.dispatchEvent(new dom.win.Event('beforeinput') as unknown as Event)
  assert.equal(hasComposerEditingIntent(textbox), true)
  assert.deepEqual(changes, [true])

  // compositionend clears on microtask
  textbox.dispatchEvent(new dom.win.Event('compositionend') as unknown as Event)
  await Promise.resolve()
  assert.equal(hasComposerEditingIntent(textbox), false)
  assert.deepEqual(changes, [true, false])

  // input re-activates, focusout to outside element clears on microtask
  textbox.dispatchEvent(new dom.win.Event('input') as unknown as Event)
  assert.equal(hasComposerEditingIntent(textbox), true)
  textbox.dispatchEvent(new dom.win.Event('focusout') as unknown as Event)
  await Promise.resolve()
  assert.equal(hasComposerEditingIntent(textbox), false)

  // Re-activate then dispose -> removes WeakSet membership and ignores subsequent events
  textbox.dispatchEvent(new dom.win.Event('compositionstart') as unknown as Event)
  assert.equal(hasComposerEditingIntent(textbox), true)
  dispose()
  assert.equal(hasComposerEditingIntent(textbox), false)

  const countBefore = changes.length
  textbox.dispatchEvent(new dom.win.Event('input') as unknown as Event)
  assert.equal(changes.length, countBefore)
  assert.equal(hasComposerEditingIntent(textbox), false)
})

test('motion-policy.ts evaluates all static triggers and observes media/visibility without polling', async t => {
  const dom = createDomTestEnv()
  t.after(dom.cleanup)

  const baseline = evaluateMotionPolicy({
    staticVisualMode: false,
    prefersReducedMotion: false,
    prefersContrastMore: false,
    forcedColors: false,
    documentHidden: false,
    themeActive: true,
    settling: false,
    visible: true,
  })
  assert.equal(baseline.staticMode, false)
  assert.equal(baseline.motionAllowed, true)

  const triggers: Array<[string, Partial<Parameters<typeof evaluateMotionPolicy>[0]>]> = [
    ['staticVisualMode', { staticVisualMode: true }],
    ['prefersReducedMotion', { prefersReducedMotion: true }],
    ['prefersContrastMore', { prefersContrastMore: true }],
    ['forcedColors', { forcedColors: true }],
    ['documentHidden', { documentHidden: true }],
    ['themeActive=false', { themeActive: false }],
    ['settling', { settling: true }],
    ['visible=false', { visible: false }],
  ]

  for (const [label, override] of triggers) {
    assert.equal(isMotionStatic(override), true, `${label} should trigger static mode`)
    const res = evaluateMotionPolicy(override)
    assert.equal(res.staticMode, true, `${label} evaluateMotionPolicy.staticMode`)
    assert.equal(res.motionAllowed, false, `${label} evaluateMotionPolicy.motionAllowed`)
  }

  dom.document.documentElement.setAttribute('data-agy-static', 'true')
  assert.equal(readDocumentStaticFlag(), true)
  dom.document.documentElement.setAttribute('data-agy-static', 'false')
  assert.equal(readDocumentStaticFlag(), false)

  const snapshots: ReturnType<typeof readMotionMediaSnapshot>[] = []
  const stopObserve = observeMotionMedia(snap => snapshots.push(snap))
  dom.getRule('(prefers-reduced-motion: reduce)').setMatches(true)
  dom.getRule('(prefers-contrast: more)').setMatches(true)
  dom.getRule('(forced-colors: active)').setMatches(true)
  assert.equal(snapshots.length, 3)
  assert.deepEqual(snapshots[2], {
    prefersReducedMotion: true,
    prefersContrastMore: true,
    forcedColors: true,
    documentHidden: false,
  })

  stopObserve()
  dom.getRule('(prefers-reduced-motion: reduce)').setMatches(false)
  assert.equal(snapshots.length, 3)
})

// ============================================================================
// 5. GlyphMark.tsx & useHeroCopySync.ts: native mode, contour isolation, 0-GPU ticks, D2=甲 guard
// ============================================================================

test('GlyphMark.tsx isolates AGY 4-point star vs DSH whale, renders clean native mode, and uses 0-GPU static ticks', async t => {
  const dom = createDomTestEnv()
  t.after(dom.cleanup)

  const { GlyphMark } = loadClientModule<{
    GlyphMark: React.FC<{
      engineFamily: 'agy-acp' | 'dsh'
      size?: number
      customThemeActive: boolean
      staticMode: boolean
      sessionKey?: string
      spinning?: boolean
      replayNonce?: number
    }>
  }>('src/client/features/theme-engine/GlyphMark.tsx')
  const { GEMINI_SPARKLE_PATH, DEEPSEEK_WHALE_PATH } = loadClientModule<{
    GEMINI_SPARKLE_PATH: string
    DEEPSEEK_WHALE_PATH: string
  }>('src/client/features/brand-marks/BrandIcons.tsx')

  // 1. Clean native mode (no lattice, no glint, no ticks)
  const nativeAgy = dom.mount(React.createElement(GlyphMark, { engineFamily: 'agy-acp', customThemeActive: false, staticMode: false }))
  assert.equal(nativeAgy.container.querySelector('.agy-acp-glyph-lattice'), null)
  assert.equal(nativeAgy.container.querySelector('.agy-acp-glyph-glint'), null)
  assert.equal(nativeAgy.container.querySelector('.agy-acp-glyph-ticks'), null)
  assert.ok(nativeAgy.container.innerHTML.includes(GEMINI_SPARKLE_PATH))
  assert.equal(nativeAgy.container.innerHTML.includes(DEEPSEEK_WHALE_PATH), false)

  const nativeDsh = dom.mount(React.createElement(GlyphMark, { engineFamily: 'dsh', customThemeActive: false, staticMode: false }))
  assert.equal(nativeDsh.container.querySelector('.agy-acp-glyph-lattice'), null)
  assert.equal(nativeDsh.container.querySelector('.agy-acp-glyph-ticks'), null)
  assert.ok(nativeDsh.container.innerHTML.includes(DEEPSEEK_WHALE_PATH))
  assert.equal(nativeDsh.container.innerHTML.includes(GEMINI_SPARKLE_PATH), false)

  // 2. Dynamic custom theme mode: 5 convergence nodes + glint, zero <animate>/<filter>, strict contour isolation
  const dynAgy = dom.mount(React.createElement(GlyphMark, { engineFamily: 'agy-acp', customThemeActive: true, staticMode: false, sessionKey: 's1' }))
  assert.equal(dynAgy.container.querySelectorAll('.agy-acp-glyph-node').length, 5)
  assert.ok(dynAgy.container.querySelector('.agy-acp-glyph-lattice.agy-acp-glyph-converging'))
  assert.ok(dynAgy.container.querySelector('.agy-acp-glyph-glint.agy-acp-glyph-converging'))
  assert.equal(dynAgy.container.querySelector('.agy-acp-glyph-ticks'), null)
  assert.equal(dynAgy.container.querySelectorAll('animate, animateTransform, filter').length, 0)
  assert.ok(dynAgy.container.innerHTML.includes(GEMINI_SPARKLE_PATH))
  assert.equal(dynAgy.container.innerHTML.includes(DEEPSEEK_WHALE_PATH), false)

  const dynDsh = dom.mount(React.createElement(GlyphMark, { engineFamily: 'dsh', customThemeActive: true, staticMode: false, sessionKey: 's1' }))
  assert.equal(dynDsh.container.querySelectorAll('.agy-acp-glyph-node').length, 5)
  assert.ok(dynDsh.container.querySelector('.agy-acp-glyph-lattice.agy-acp-glyph-converging'))
  assert.equal(dynDsh.container.querySelectorAll('animate, animateTransform, filter').length, 0)
  assert.ok(dynDsh.container.innerHTML.includes(DEEPSEEK_WHALE_PATH))
  assert.equal(dynDsh.container.innerHTML.includes(GEMINI_SPARKLE_PATH), false)

  // 3. 0-GPU static tick fallback (via staticMode=true and via reduced-motion media query)
  const staticAgy = dom.mount(React.createElement(GlyphMark, { engineFamily: 'agy-acp', customThemeActive: true, staticMode: true }))
  assert.ok(staticAgy.container.querySelector('.agy-acp-glyph-ticks'))
  assert.equal(staticAgy.container.querySelector('.agy-acp-glyph-lattice'), null)
  assert.equal(staticAgy.container.querySelector('.agy-acp-glyph-glint'), null)
  assert.equal(staticAgy.container.querySelector('.agy-acp-glyph-converging'), null)
  assert.equal(staticAgy.container.querySelectorAll('animate, animateTransform, filter').length, 0)

  // Also check HeroBrandMark halo isolation in native vs custom mode via bundle
  const { services, defaultModel } = createFixture ? { ...(() => {
    const nav = { next: { provider: 'agy-acp', model: 'gemini' } }
    return {
      services: {
        sessions: {
          list: { getSnapshot: () => ({ byId: { source: { id: 'source', blank: true, retainedBy: { mainView: 1 } } } }), subscribe: () => () => {} },
          binding: () => ({ session: { projections: { faceOf: () => ({ getSnapshot: () => ({ next: nav.next }), subscribe: () => () => {} }) } } }),
        },
        theme: { overrideTokens: () => () => {} },
      },
      defaultModel: nav,
    }
  })() } : { services: {}, defaultModel: {} }
  void defaultModel

  const nativeThemes = createThemesStatus({ dshTheme: 'dsh-native', agyTheme: 'dsh-native' })
  const nativeHeroFix = createFixture(services, status, async path => path === '/api/agy-acp/status'
    ? { ok: true, status: 200, json: async () => status }
    : path === '/api/agy-acp-themes/status'
      ? { ok: true, status: 200, json: async () => nativeThemes }
      : { ok: false, status: 404, json: async () => ({}) })
  t.after(nativeHeroFix.stop)
  loadBundledClient(nativeHeroFix.globals).apply(nativeHeroFix.context)
  await drain()
  const nativeBrandSlot = [...nativeHeroFix.registrations].find(r => r.options.name === 'conversation.hero.brand.mark')
  const nativeBrandTree = nativeBrandSlot?.render({ size: 34 })
  assert.equal(findElement(nativeBrandTree, el => el.props.className === 'agy-acp-hero-mark-halo'), undefined)

  const customThemes = createThemesStatus({ dshTheme: 'dsh-native', agyTheme: 'gemini-optical' })
  const customHeroFix = createFixture(services, status, async path => path === '/api/agy-acp/status'
    ? { ok: true, status: 200, json: async () => status }
    : path === '/api/agy-acp-themes/status'
      ? { ok: true, status: 200, json: async () => customThemes }
      : { ok: false, status: 404, json: async () => ({}) })
  t.after(customHeroFix.stop)
  loadBundledClient(customHeroFix.globals).apply(customHeroFix.context)
  await drain()
  const customBrandSlot = [...customHeroFix.registrations].find(r => r.options.name === 'conversation.hero.brand.mark')
  const customBrandTree = customBrandSlot?.render({ size: 34 })
  assert.ok(findElement(customBrandTree, el => el.props.className === 'agy-acp-hero-mark-halo'))
})

test('useHeroCopySync.ts enforces D2=甲 sibling guard (safe no-op when anchor missing) and clean data-agy-hero-role lifecycle', async t => {
  const dom = createDomTestEnv()
  t.after(dom.cleanup)

  const { useHeroCopySync } = loadClientModule<{
    useHeroCopySync: (
      markRef: React.RefObject<HTMLElement | null>,
      family: 'dsh' | 'agy-acp',
      heroTitle: string,
      heroBadge: string,
      staticVisualMode: boolean,
    ) => void
  }>('src/client/features/hero-custom/useHeroCopySync.ts')

  function Harness({
    family,
    heroTitle,
    heroBadge,
    staticVisualMode,
    withAnchor,
  }: {
    family: 'dsh' | 'agy-acp'
    heroTitle: string
    heroBadge: string
    staticVisualMode: boolean
    withAnchor: boolean
  }) {
    const ref = React.useRef<HTMLSpanElement | null>(null)
    useHeroCopySync(ref, family, heroTitle, heroBadge, staticVisualMode)
    if (!withAnchor) {
      return React.createElement('div', null,
        React.createElement('span', { ref, className: 'orphan-mark' }),
        React.createElement('div', { className: 'unrelated' },
          React.createElement('span', null, 'Untouched Title'),
        ),
      )
    }
    return React.createElement('div', { className: 'hero-row' },
      React.createElement('div', { className: 'hitbox' },
        React.createElement('div', { 'data-slot': 'conversation.hero.brand.mark' },
          React.createElement('span', { ref, className: 'agy-acp-hero-mark' }),
        ),
      ),
      React.createElement('div', { className: 'title-group' },
        React.createElement('span', { className: 'title-span' }, '探索未至之境'),
        React.createElement('span', { className: 'badge-span' }, '预览版'),
      ),
    )
  }

  // 1. Missing D2 sibling anchor -> safe no-op, unrelated text untouched
  const orphan = dom.mount(
    React.createElement(Harness, { family: 'agy-acp', heroTitle: 'Custom', heroBadge: 'Beta', staticVisualMode: true, withAnchor: false }),
  )
  assert.equal(orphan.container.querySelector('[data-agy-hero-role]'), null)
  assert.equal(orphan.container.querySelector('.unrelated span')?.textContent, 'Untouched Title')

  // 2. Valid D2 sibling anchor -> sets data-agy-hero-role in agy-acp, restores on dsh, cleans on unmount
  const anchored = dom.mount(
    React.createElement(Harness, { family: 'agy-acp', heroTitle: 'Custom Gemini', heroBadge: 'Lab', staticVisualMode: true, withAnchor: true }),
  )
  const titleSpan = anchored.container.querySelector('.title-span') as unknown as HTMLElement
  const badgeSpan = anchored.container.querySelector('.badge-span') as unknown as HTMLElement
  assert.equal(titleSpan.dataset.agyHeroRole, 'title')
  assert.equal(badgeSpan.dataset.agyHeroRole, 'badge')
  assert.equal(titleSpan.textContent, 'Custom Gemini')
  assert.equal(badgeSpan.textContent, 'Lab')

  // Switch back to DSH -> deletes data-agy-hero-role and restores native copy
  act(() => {
    anchored.root.render(
      React.createElement(Harness, { family: 'dsh', heroTitle: 'Custom Gemini', heroBadge: 'Lab', staticVisualMode: true, withAnchor: true }),
    )
  })
  assert.equal(titleSpan.dataset.agyHeroRole, undefined)
  assert.equal(badgeSpan.dataset.agyHeroRole, undefined)
  assert.equal(titleSpan.textContent, '探索未至之境')
  assert.equal(badgeSpan.textContent, '预览版')

  // Re-activate AGY then unmount -> cleanup restores native text and deletes role & custom markers
  act(() => {
    anchored.root.render(
      React.createElement(Harness, { family: 'agy-acp', heroTitle: 'Custom Gemini', heroBadge: 'Lab', staticVisualMode: true, withAnchor: true }),
    )
  })
  assert.equal(titleSpan.dataset.agyHeroRole, 'title')
  assert.equal(titleSpan.textContent, 'Custom Gemini')

  act(() => {
    anchored.root.unmount()
  })
  assert.equal(titleSpan.dataset.agyHeroRole, undefined)
  assert.equal(badgeSpan.dataset.agyHeroRole, undefined)
  assert.equal(titleSpan.dataset.agyCustomApplied, undefined)
  assert.equal(badgeSpan.dataset.agyCustomApplied, undefined)
  assert.equal(titleSpan.textContent, '探索未至之境')
  assert.equal(badgeSpan.textContent, '预览版')
})

test('useHeroCopySync re-resolves host-replaced headline spans and restores their native copy', async t => {
  const dom = createDomTestEnv()
  t.after(dom.cleanup)

  const { useHeroCopySync } = loadClientModule<{
    useHeroCopySync: (
      markRef: React.RefObject<HTMLElement | null>,
      family: 'dsh' | 'agy-acp',
      heroTitle: string,
      heroBadge: string,
      staticVisualMode: boolean,
    ) => void
  }>('src/client/features/hero-custom/useHeroCopySync.ts')

  function Harness({ family, heroTitle, heroBadge }: { family: 'dsh' | 'agy-acp'; heroTitle: string; heroBadge: string }) {
    const ref = React.useRef<HTMLSpanElement | null>(null)
    useHeroCopySync(ref, family, heroTitle, heroBadge, true)
    return React.createElement('div', { className: 'hero-row' },
      React.createElement('div', { className: 'hitbox' },
        React.createElement('div', { 'data-slot': 'conversation.hero.brand.mark' },
          React.createElement('span', { ref, className: 'agy-acp-hero-mark' }),
        ),
      ),
      React.createElement('div', { className: 'title-group' },
        React.createElement('span', { className: 'title-span' }, '原始标题'),
        React.createElement('span', { className: 'badge-span' }, '原始徽章'),
      ),
    )
  }

  const mounted = dom.mount(React.createElement(Harness, { family: 'agy-acp', heroTitle: 'Custom Gemini', heroBadge: 'Lab' }))
  const titleGroup = mounted.container.querySelector('.title-group') as unknown as HTMLElement
  assert.equal(titleGroup.querySelector('.title-span')?.textContent, 'Custom Gemini')

  // Host re-render replaces both span nodes while the hook stays mounted.
  await act(async () => {
    titleGroup.innerHTML = '<span class="title-span">新的标题</span><span class="badge-span">新徽章</span>'
    await drain()
  })
  const newTitle = titleGroup.querySelector('.title-span') as unknown as HTMLElement
  const newBadge = titleGroup.querySelector('.badge-span') as unknown as HTMLElement
  assert.equal(newTitle.textContent, 'Custom Gemini')
  assert.equal(newBadge.textContent, 'Lab')
  assert.equal(newTitle.dataset.agyHeroRole, 'title')
  assert.equal(newTitle.dataset.agyNativeText, '新的标题')
  assert.equal(newBadge.dataset.agyNativeText, '新徽章')

  // Switching to DSH restores the replaced nodes' own host copy, not our custom text.
  await act(async () => {
    mounted.root.render(React.createElement(Harness, { family: 'dsh', heroTitle: 'Custom Gemini', heroBadge: 'Lab' }))
    await drain()
  })
  assert.equal(newTitle.textContent, '新的标题')
  assert.equal(newBadge.textContent, '新徽章')
  assert.equal(newTitle.dataset.agyCustomApplied, undefined)
})

// ============================================================================
// 6. CSS Boundary Rules across all 8 stylesheets
// ============================================================================

test('CSS boundary rules hold across all stylesheets and zero body[data-ds-dark-theme] exists in src/client/', () => {
  const sheets = {
    surfaceCss,
    composerCss,
    glyphCss,
    themeCss,
    telemetryCss,
    settingsPanelCss,
    WORKBENCH_STYLES,
    engineCss,
    heroCordisCss,
    modelSelectorCss,
  } as const

  for (const [name, css] of Object.entries(sheets)) {
    const uncommented = css.replace(/\/\*[\s\S]*?\*\//g, '')

    // Zero forbidden host theme selectors
    assert.equal(uncommented.includes('body[data-ds-dark-theme]'), false, `${name} must not contain body[data-ds-dark-theme]`)
    assert.equal(uncommented.includes('html[data-ds-theme-source]'), false, `${name} must not contain html[data-ds-theme-source]`)

    // Zero blanket canvas opacity/hiding rules (allow CSS system color CanvasText)
    assert.equal(/(^|[\s,{>+~])canvas\b(?![a-zA-Z0-9_-])/m.test(uncommented), false, `${name} must not target <canvas>`)

    // Zero menu glass variable overrides
    assert.equal(uncommented.includes('--dsw-menu-surface-fill'), false, `${name} must not touch --dsw-menu-surface-fill`)
    assert.equal(uncommented.includes('--dsw-menu-backdrop-filter'), false, `${name} must not touch --dsw-menu-backdrop-filter`)

    // Zero @property declarations or @keyframes animating @property (--agy-beam-angle)
    assert.equal(uncommented.includes('@property'), false, `${name} must not declare @property`)
    assert.equal(uncommented.includes('--agy-beam-angle'), false, `${name} must not animate --agy-beam-angle`)

    // Presence of html[data-agy-static="true"] override
    assert.equal(uncommented.includes('html[data-agy-static="true"]'), true, `${name} must support html[data-agy-static="true"]`)

    // Functional weights <= 500
    assert.equal(/font-weight\s*:\s*(bold|bolder)\b/i.test(uncommented), false, `${name} must not use bold/bolder font-weight`)
    for (const m of uncommented.matchAll(/font-weight\s*:\s*(\d+)/g)) {
      assert.ok(Number(m[1]) <= 500, `${name} has font-weight ${m[1]} > 500`)
    }
    for (const m of uncommented.matchAll(/font\s*:\s*(\d{3})\b/g)) {
      assert.ok(Number(m[1]) <= 500, `${name} has font shorthand weight ${m[1]} > 500`)
    }
  }

  // P0-1: WORKBENCH_STYLES waiting pill uses --dsw-alias-state-warn-label (>= 4.5:1)
  const waitingMatch = WORKBENCH_STYLES.match(/\.agy-wb-pill\[data-tone="waiting"\]\s*\{[^}]+\}/)
  assert.ok(waitingMatch, 'missing .agy-wb-pill[data-tone="waiting"] rule')
  assert.equal(waitingMatch[0].includes('var(--dsw-alias-state-warn-label'), true)

  // Zero broken direct-child '> [data-composer-overlay] >' assumptions (DSH scoped-slots wraps items in <div data-slot-item="">)
  assert.equal(
    composerCss.includes('> [data-composer-overlay] >'),
    false,
    'composerCss must match through host data-slot-item wrappers rather than requiring a direct child of [data-composer-overlay]',
  )
  assert.equal(
    composerCss.includes(':has(> [data-composer-overlay] [data-agy-composer-state="idle-empty"]'),
    true,
    'composerCss must style idle-empty through > [data-composer-overlay] descendant combinator',
  )

  // Theme-engine visual layers also enforce prefers-contrast: more and forced-colors: active
  for (const name of ['surfaceCss', 'composerCss', 'glyphCss', 'heroCordisCss'] as const) {
    const css = sheets[name]
    assert.equal(css.includes('prefers-contrast: more'), true, `${name} must include prefers-contrast: more`)
    assert.equal(css.includes('forced-colors: active'), true, `${name} must include forced-colors: active`)
  }

  // Scan all files under src/client/ for zero body[data-ds-dark-theme] / html[data-ds-theme-source]
  const clientFiles: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = resolve(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(ts|tsx)$/.test(entry.name)) clientFiles.push(full)
    }
  }
  walk(resolve(repoRoot, 'src/client'))
  assert.ok(clientFiles.length > 0)
  for (const file of clientFiles) {
    const content = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    assert.equal(content.includes('body[data-ds-dark-theme]'), false, `${file} contains body[data-ds-dark-theme]`)
    assert.equal(content.includes('html[data-ds-theme-source]'), false, `${file} contains html[data-ds-theme-source]`)
  }
})

// ============================================================================
// 7. conversation.input.overlay slot: primitive selectors, keyed ring, data-agy-card-width, !cardEl fail-open
// ============================================================================

test('conversation.input.overlay uses primitive Object.is selectors, persistent comet canvas, data-agy-card-width, and !cardEl fail-open', async t => {
  const dom = createDomTestEnv()
  t.after(dom.cleanup)

  const resizeCallbacks: Array<() => void> = []
  class FakeResizeObserver {
    private cb: () => void
    constructor(cb: () => void) {
      this.cb = cb
      resizeCallbacks.push(cb)
    }
    observe() {}
    disconnect() {}
  }
  const prevRO = (globalThis as Record<string, unknown>).ResizeObserver
  ;(globalThis as Record<string, unknown>).ResizeObserver = FakeResizeObserver
  t.after(() => {
    if (prevRO === undefined) Reflect.deleteProperty(globalThis, 'ResizeObserver')
    else (globalThis as Record<string, unknown>).ResizeObserver = prevRO
  })

  const { registerInputSlot } = loadClientModule<{
    registerInputSlot: (ctx: unknown, themes?: unknown) => void
  }>('src/client/slots/conversation-input/register.tsx')
  const { resolveComposerAnchors } = loadClientModule<{
    resolveComposerAnchors: (markerEl: HTMLElement | null) => { cardEl: HTMLElement | null; contentEl: HTMLElement | null; textboxEl: HTMLElement | null }
  }>('src/client/features/theme-engine/composer-dom-bridge.ts')

  const slotsMap = new Map<string, React.FC<Record<string, unknown>>>()
  const strictCtx = new Proxy({
    effect: (fn: () => () => void) => fn(),
    inject: (deps: readonly string[], cb: (scoped: Record<string, unknown>) => void) => {
      assert.ok(deps.includes('conversation'))
      cb({
        effect: (fn: () => () => void) => fn(),
        conversation: { blocks: { storeFor: () => ({ getSnapshot: () => undefined, subscribe: () => () => {} }) } },
      })
      return () => {}
    },
    slots: {
      inject: (_name: string, fn: () => () => void) => fn(),
      register: (opts: { name: string }, render: React.FC<Record<string, unknown>>) => {
        slotsMap.set(opts.name, render)
        return () => { slotsMap.delete(opts.name) }
      },
    },
  }, {
    get(target, prop, receiver) {
      if (prop === 'conversation') {
        throw new Error('cannot get property "conversation" without inject')
      }
      return Reflect.get(target, prop, receiver)
    },
  })
  const themes = {
    subscribe: () => () => {},
    getSnapshot: () => ({ available: true, active: 'gemini-optical' }),
  }

  registerInputSlot(strictCtx, themes)
  const renderOverlay = slotsMap.get('conversation.input.overlay')
  assert.ok(renderOverlay)

  let inputSnap = { draft: '', attachmentIds: [] as string[], phase: 'plain' as const, claim: undefined as unknown }
  let sessionSnap = { running: false, removed: false, openState: 'ready', openError: null, promptError: null }
  const selectorReturnValues: unknown[] = []

  const useInput = (sel: (s: typeof inputSnap) => unknown) => {
    const val = sel(inputSnap)
    selectorReturnValues.push(val)
    return val
  }
  const useSession = (sel: (s: typeof sessionSnap) => unknown) => {
    const val = sel(sessionSnap)
    selectorReturnValues.push(val)
    return val
  }

  // 1. Mount inside full composer card hierarchy
  let cardWidth = 640
  const CardHarness = ({ version: _version }: { version: number }) => {
    const cardRef = React.useRef<HTMLDivElement | null>(null)
    React.useLayoutEffect(() => {
      if (cardRef.current) {
        Object.defineProperty(cardRef.current, 'offsetWidth', { configurable: true, get: () => cardWidth })
        Object.defineProperty(cardRef.current, 'offsetHeight', { configurable: true, get: () => 56 })
      }
    })
    return React.createElement('div', { 'data-conversation-content': 'true', 'data-content-phase': 'active' },
      React.createElement('div', { ref: cardRef, 'data-composer-card': 'true' },
        React.createElement('div', { 'data-composer-input': 'true', role: 'textbox', tabIndex: 0 }),
        React.createElement('div', { 'data-composer-overlay': 'true' },
          React.createElement('div', { 'data-slot-item': '', style: { display: 'contents' } },
            React.createElement(renderOverlay, { sessionId: 's1', useInput, useSession }),
          ),
        ),
      ),
    )
  }

  const mounted = dom.mount(React.createElement(CardHarness, { version: 1 }))
  const marker = mounted.container.querySelector('[data-agy-composer-overlay-marker]') as unknown as HTMLElement
  assert.ok(marker)
  assert.equal(marker.getAttribute('data-agy-composer-state'), 'idle-empty')
  assert.equal(marker.getAttribute('data-agy-card-width'), 'wide')
  assert.equal(marker.getAttribute('data-agy-workspace-trigger'), 'false')

  // P1-2: All selector return values must be primitives (never objects/arrays)
  for (const val of selectorReturnValues) {
    assert.ok(
      val === undefined || val === null || typeof val === 'boolean' || typeof val === 'number' || typeof val === 'string',
      `Selector returned non-primitive: ${typeof val}`,
    )
  }

  // P1-4: ResizeObserver updates data-agy-card-width to compact (<=560) and narrow (<=460)
  cardWidth = 520
  act(() => { for (const cb of resizeCallbacks) cb() })
  assert.equal(marker.getAttribute('data-agy-card-width'), 'compact')
  cardWidth = 420
  act(() => { for (const cb of resizeCallbacks) cb() })
  assert.equal(marker.getAttribute('data-agy-card-width'), 'narrow')

  // P1-3: the outer dot-matrix comet canvas persists across idle -> focused -> typing
  // (no rebuild), and the retired ring/aura/sparks stay deleted.
  const cometIdle = mounted.container.querySelector('.agy-acp-composer-comet')
  assert.ok(cometIdle, 'the comet canvas must render alongside the marker')
  assert.equal(mounted.container.querySelector('.agy-acp-composer-ring'), null)
  assert.equal(mounted.container.querySelector('.agy-acp-composer-aura'), null)
  assert.equal(mounted.container.querySelector('.agy-acp-composer-sparks'), null)

  const textbox = mounted.container.querySelector('[data-composer-input]') as unknown as HTMLElement
  act(() => {
    textbox.focus()
    textbox.dispatchEvent(new dom.win.Event('focusin', { bubbles: true }) as unknown as Event)
  })
  assert.equal(marker.getAttribute('data-agy-composer-state'), 'focused-idle')
  const cometFocused = mounted.container.querySelector('.agy-acp-composer-comet')
  assert.equal(cometFocused, cometIdle, 'canvas must NOT be rebuilt when transitioning idle-empty -> focused-idle')

  inputSnap = { ...inputSnap, draft: 'hello' }
  act(() => { mounted.root.render(React.createElement(CardHarness, { version: 2 })) })
  assert.equal(marker.getAttribute('data-agy-composer-state'), 'typing-active')
  const cometTyping1 = mounted.container.querySelector('.agy-acp-composer-comet')
  assert.equal(cometTyping1, cometIdle, 'canvas must NOT be rebuilt when transitioning focused-idle -> typing-active')

  inputSnap = { ...inputSnap, draft: 'hello world' }
  act(() => { mounted.root.render(React.createElement(CardHarness, { version: 3 })) })
  assert.equal(marker.getAttribute('data-agy-composer-state'), 'typing-active')
  const cometTyping2 = mounted.container.querySelector('.agy-acp-composer-comet')
  assert.equal(cometTyping2, cometIdle, 'canvas must stay stable while staying in typing-active')

  // Pinned InputBar.ts: the workspace trigger is an inert recovery surface, not a lock.
  textbox.setAttribute('aria-haspopup', 'menu')
  await act(async () => {
    mounted.root.render(React.createElement(CardHarness, { version: 4 }))
    await drain()
  })
  assert.equal(marker.getAttribute('data-agy-workspace-trigger'), 'true')
  assert.notEqual(marker.getAttribute('data-agy-composer-state'), 'error-or-locked')

  // P2-04: the host may replace the composer card and re-parent the overlay;
  // anchors, focus listeners and the ResizeObserver must rebind to the new card.
  const contentEl = mounted.container.querySelector('[data-conversation-content]') as unknown as HTMLElement
  const oldCard = mounted.container.querySelector('[data-composer-card]') as unknown as HTMLElement
  const oldOverlay = oldCard.querySelector('[data-composer-overlay]') as unknown as HTMLElement
  const replacement = dom.document.createElement('div') as unknown as HTMLElement
  replacement.setAttribute('data-composer-card', '')
  replacement.innerHTML = '<div data-composer-input="" role="textbox" tabindex="0"></div><div data-composer-overlay=""></div>'
  const newOverlay = replacement.querySelector('[data-composer-overlay]') as unknown as HTMLElement
  await act(async () => {
    newOverlay.appendChild(oldOverlay as unknown as Node)
    contentEl.appendChild(replacement as unknown as Node)
    oldCard.remove()
    await drain()
  })
  const newTextbox = replacement.querySelector('[data-composer-input]') as unknown as HTMLTextAreaElement
  await act(async () => {
    newTextbox.focus()
    newTextbox.dispatchEvent(new dom.win.Event('focusin', { bubbles: true }) as unknown as Event)
    await drain()
  })
  assert.equal(resolveComposerAnchors(marker).cardEl, replacement)
  assert.equal(marker.getAttribute('data-agy-editor-focused'), 'true', 'rebound listeners must read the replacement textbox')

  // Restore the React-owned parent chain so unmount can detach its own nodes.
  await act(async () => {
    oldCard.appendChild(oldOverlay as unknown as Node)
    contentEl.appendChild(oldCard as unknown as Node)
    replacement.remove()
    await drain()
  })

  // P2-1: !cardEl fail-open produces hidden state
  const orphanOverlay = dom.mount(
    React.createElement('div', null, React.createElement(renderOverlay, { sessionId: 's1', useInput, useSession })),
  )
  const orphanMarker = orphanOverlay.container.querySelector('[data-agy-composer-overlay-marker]') as unknown as HTMLElement
  assert.equal(orphanMarker.getAttribute('data-agy-composer-state'), 'hidden')
})

test('file mentions preserve UNC authority and keep stock resolution authoritative', () => {
  assert.deepEqual(parseAssistantFileMention('file://server/share/a.ts:7', '/workspace'), { path: '//server/share/a.ts', line: 7 })
  assert.deepEqual(parseAssistantFileMention('file:///workspace/src/app.ts#L42', '/workspace'), { path: '/workspace/src/app.ts', line: 42 })
  assert.deepEqual(parseAssistantFileMention('file://localhost/workspace/b.ts', '/workspace'), { path: '/workspace/b.ts' })

  const stockMatch = { open: () => {}, label: 'stock' }
  const stock = { resolve: (value: string) => value === 'stock-target' ? stockMatch : undefined }
  const opened: Array<{ path: string; line?: number }> = []
  const resolver = createAgyFileMentionsResolver(
    { openFile: ((path: string, options?: { line?: number }) => {
      opened.push({ path, ...(options?.line ? { line: options.line } : {}) })
    }) as (path: string) => void },
    stock,
    undefined,
  )
  assert.equal(resolver.resolve('stock-target'), stockMatch)
  assert.equal(resolver.resolve('plain prose'), undefined)
  const unc = resolver.resolve('file://server/share/a.ts:7')
  assert.ok(unc)
  assert.equal(unc.label, '//server/share/a.ts')
  unc.open()
  assert.deepEqual(opened, [{ path: '//server/share/a.ts', line: 7 }])
})

test('AgySettingsPage keeps dirty hero drafts across theme refreshes and reverts only explicitly', async t => {
  const dom = createDomTestEnv()
  t.after(dom.cleanup)
  const { AgySettingsPage } = loadClientModule<{ AgySettingsPage: React.FC<Record<string, unknown>> }>('src/client/features/settings-panel/AgySettingsPage.tsx')

  const live = { ...status, filterSidebarByEngine: true, hideHeroPresetInAgy: true, forwardWorkspaceInstructions: false, turboAutoApprove: false }
  const engineListeners = new Set<() => void>()
  const engineSnap: Record<string, unknown> = {
    family: 'dsh', switching: false, cordisSaving: false, cordisError: false,
    configSaving: false, configError: false, agySessionIds: new Set<string>(),
    imageGenPluginEnabled: false, telemetryPluginEnabled: false, swarmPluginEnabled: false,
    forwardWorkspaceInstructions: false, status: live,
  }
  const notifyEngine = () => { for (const fn of engineListeners) fn() }
  const engine = {
    subscribe: (fn: () => void) => { engineListeners.add(fn); return () => { engineListeners.delete(fn) } },
    getSnapshot: () => engineSnap,
    refreshStatus: async () => {},
    updateConfig: async () => true,
  }
  const posts: Array<Record<string, unknown>> = []
  let themeConfig = createThemesStatus({ heroTitle: 'Alpha', heroBadge: 'Beta' })
  const themeListeners = new Set<() => void>()
  let themesSnapshot = {
    enabled: true, available: true, active: 'gemini-optical' as ThemePresetId, family: 'agy-acp' as const,
    colorScheme: 'dark' as const, saving: false, saveFailed: false, config: themeConfig,
  }
  const notifyThemes = () => {
    themesSnapshot = { ...themesSnapshot, config: themeConfig }
    for (const fn of themeListeners) fn()
  }
  const themes = {
    subscribe: (fn: () => void) => { themeListeners.add(fn); return () => { themeListeners.delete(fn) } },
    getSnapshot: () => themesSnapshot,
    refresh: async () => {},
    updateConfig: async (changes: Record<string, unknown>) => {
      posts.push(changes)
      themeConfig = { ...themeConfig, ...changes } as typeof themeConfig
      notifyThemes()
      return true
    },
    choose: async () => true,
    chooseFor: async () => true,
    resetDefaults: async () => true,
  }
  const authSnap = {
    busyAction: 'idle', pollingActive: false, actionError: null, errorDetail: null,
    logoutConfirming: false, copiedCli: false, authStatus: live.authStatus,
  }
  const auth = {
    subscribe: () => () => {},
    getSnapshot: () => authSnap,
    setPollingActive: () => {},
    refresh: async () => {},
    login: async () => {},
    requestLogout: () => {},
    confirmLogout: async () => {},
    cancelLogout: async () => {},
    copyLoginCommand: async () => {},
    submitCallback: async () => true,
  }

  const page = dom.mount(React.createElement(AgySettingsPage, { engine, themes, auth, t: (key: string) => key }))
  assert.ok(page.container.querySelector('[data-agy-strict-lock][data-readonly="true"]'))
  const themeTab = page.container.querySelector('#agy-acp-tab-theme') as unknown as HTMLButtonElement
  assert.ok(themeTab)
  await act(async () => { themeTab.click(); await drain() })
  const input = page.container.querySelector('#agy-acp-hero-title-input') as unknown as HTMLInputElement
  assert.ok(input)
  assert.equal(input.value, 'Alpha')

  // React's per-node props mirror the real handler; happy-dom does not synthesize
  // React's onChange from a raw input event, so call the mounted handler directly.
  const reactProps = (el: Element) => (el as unknown as Record<string, Record<string, (event: unknown) => void>>)[
    Object.keys(el).find(key => key.startsWith('__reactProps')) as string
  ]
  const setInputValue = (value: string) => reactProps(input).onChange({ currentTarget: { value } })

  await act(async () => { setInputValue('Draft title'); await drain() })
  assert.equal(input.value, 'Draft title')
  assert.ok(page.container.querySelector('[data-agy-revert="title"]'))

  // A theme-config refresh arrives while the field is dirty: the draft must survive.
  await act(async () => {
    themeConfig = { ...themeConfig, heroTitle: 'Server title' }
    notifyThemes()
    await drain()
  })
  assert.equal(input.value, 'Draft title')

  // Escape is the explicit revert: adopt the latest saved value and clear dirty.
  await act(async () => {
    reactProps(input).onKeyDown({ key: 'Escape', keyCode: 27, nativeEvent: {}, currentTarget: { value: input.value } })
    await drain()
  })
  assert.equal(input.value, 'Server title')
  assert.equal(page.container.querySelector('[data-agy-revert="title"]'), null)

  // Saving resets dirty only after the theme write succeeds.
  await act(async () => { setInputValue('Saved title'); await drain() })
  const saveButton = [...page.container.querySelectorAll('button')].find(button => button.textContent === 'settings.runtime.heroSave') as unknown as HTMLButtonElement
  assert.ok(saveButton)
  await act(async () => { reactProps(saveButton).onClick({}); await drain(); await drain() })
  assert.deepEqual(posts.at(-1), { heroTitle: 'Saved title' })
  assert.equal(input.value, 'Saved title')
  assert.equal(page.container.querySelector('[data-agy-revert="title"]'), null)
})
