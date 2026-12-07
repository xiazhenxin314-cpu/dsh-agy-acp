/**
 * Regression tests for frontend perf fixes:
 * 1. syncMarkerAttributes & CSS custom property helpers skip redundant DOM writes.
 * 2. installSidebarOverflowSync coalesces store bursts into a single DOM scan
 *    and rebinds its MutationObserver when [data-slot="sidebar"] is replaced.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Window } from 'happy-dom'
import ts from 'typescript'
import type { ComposerStateSnapshot } from '../../src/client/features/theme-engine/composer-state.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '../..')
const sleep = (ms: number) => new Promise((resolveFn) => setTimeout(resolveFn, ms))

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
    const runner = new Function('require', 'module', 'exports', transpiled.outputText)
    runner(localRequire, mod, mod.exports)
    return mod.exports
  }

  return loadFile(resolve(repoRoot, relPathFromRepo)) as T
}

function installDomGlobals(win: Window) {
  const prev = new Map<string, PropertyDescriptor | undefined>()
  const entries: Record<string, unknown> = {
    window: win,
    document: win.document,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    MutationObserver: win.MutationObserver,
  }
  for (const [k, v] of Object.entries(entries)) {
    prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k))
    Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v })
  }
  return () => {
    for (const [k, desc] of prev) {
      if (desc) Object.defineProperty(globalThis, k, desc)
      else delete (globalThis as Record<string, unknown>)[k]
    }
    win.close()
  }
}

test('syncMarkerAttributes and CSS property helpers are idempotent (zero redundant writes)', () => {
  const {
    removeStylePropertyIfPresent,
    setStylePropertyIfChanged,
    syncMarkerAttributes,
  } = loadClientModule<{
    removeStylePropertyIfPresent: (el: HTMLElement, name: string) => void
    setStylePropertyIfChanged: (el: HTMLElement, name: string, value: string) => void
    syncMarkerAttributes: (
      markerEl: HTMLElement,
      snapshot: ComposerStateSnapshot,
      motionStatic: boolean,
      widthTier: 'wide' | 'compact' | 'narrow',
      workspaceTrigger: boolean,
    ) => void
  }>('src/client/features/theme-engine/composer-dom-bridge.ts')

  const win = new Window({ url: 'http://localhost/' })
  const cleanup = installDomGlobals(win)
  try {
    const marker = win.document.createElement('span') as unknown as HTMLElement
    let setAttrCalls = 0
    let removeAttrCalls = 0
    const origSetAttr = marker.setAttribute.bind(marker)
    const origRemoveAttr = marker.removeAttribute.bind(marker)
    marker.setAttribute = ((name: string, value: string) => {
      setAttrCalls += 1
      return origSetAttr(name, value)
    }) as typeof marker.setAttribute
    marker.removeAttribute = ((name: string) => {
      removeAttrCalls += 1
      return origRemoveAttr(name)
    }) as typeof marker.removeAttribute

    const snapshot: ComposerStateSnapshot = {
      state: 'typing-active',
      runState: 'idle',
      lockKind: null,
      phase: 'active',
      editorFocused: true,
      hasContent: true,
    }

    syncMarkerAttributes(marker, snapshot, false, 'wide', false)
    assert.ok(setAttrCalls > 0, 'initial sync writes attributes')
    assert.equal(removeAttrCalls, 0, 'initial sync skips removeAttribute when lock-kind absent')

    const afterInitialSet = setAttrCalls
    const afterInitialRemove = removeAttrCalls

    // Repeated calls with identical inputs must not trigger any DOM attribute writes.
    syncMarkerAttributes(marker, snapshot, false, 'wide', false)
    syncMarkerAttributes(marker, snapshot, false, 'wide', false)
    assert.equal(setAttrCalls, afterInitialSet, 'identical sync must not call setAttribute')
    assert.equal(removeAttrCalls, afterInitialRemove, 'identical sync must not call removeAttribute')

    // Changing only widthTier writes exactly one attribute.
    syncMarkerAttributes(marker, snapshot, false, 'compact', false)
    assert.equal(setAttrCalls, afterInitialSet + 1, 'single changed field writes exactly once')
    assert.equal(marker.getAttribute('data-agy-card-width'), 'compact')

    // Setting and clearing lock-kind writes once each and stays idempotent afterwards.
    const lockedSnapshot: ComposerStateSnapshot = { ...snapshot, state: 'error-or-locked', lockKind: 'error' }
    syncMarkerAttributes(marker, lockedSnapshot, false, 'compact', false)
    assert.equal(marker.getAttribute('data-agy-lock-kind'), 'error')
    const afterLockSet = setAttrCalls
    syncMarkerAttributes(marker, lockedSnapshot, false, 'compact', false)
    assert.equal(setAttrCalls, afterLockSet)

    syncMarkerAttributes(marker, snapshot, false, 'compact', false)
    assert.equal(marker.hasAttribute('data-agy-lock-kind'), false)
    assert.equal(removeAttrCalls, 1)
    syncMarkerAttributes(marker, snapshot, false, 'compact', false)
    assert.equal(removeAttrCalls, 1, 'subsequent sync with no lock-kind does not call removeAttribute again')

    // CSS custom property helpers skip redundant style writes and removals.
    let setPropCalls = 0
    let removePropCalls = 0
    const origSetProp = marker.style.setProperty.bind(marker.style)
    const origRemoveProp = marker.style.removeProperty.bind(marker.style)
    marker.style.setProperty = ((name: string, value: string) => {
      setPropCalls += 1
      return origSetProp(name, value)
    }) as typeof marker.style.setProperty
    marker.style.removeProperty = ((name: string) => {
      removePropCalls += 1
      return origRemoveProp(name)
    }) as typeof marker.style.removeProperty

    setStylePropertyIfChanged(marker, '--agy-card-ring-h', '84px')
    setStylePropertyIfChanged(marker, '--agy-card-ring-h', '84px')
    assert.equal(setPropCalls, 1)

    removeStylePropertyIfPresent(marker, '--agy-card-ring-h')
    removeStylePropertyIfPresent(marker, '--agy-card-ring-h')
    assert.equal(removePropCalls, 1)
  } finally {
    cleanup()
  }
})

test('overflow-sync coalesces store bursts and rebinds MutationObserver after sidebar replacement', async () => {
  const { installSidebarOverflowSync } = loadClientModule<{
    installSidebarOverflowSync: (ctx: unknown, engine: unknown) => void
  }>('src/client/features/sidebar-sessions/overflow-sync.ts')

  const win = new Window({ url: 'http://localhost/' })
  const cleanup = installDomGlobals(win)
  let disposeEffect: (() => void) | undefined
  try {
    win.document.body.innerHTML = [
      '<div id="shell">',
      '  <div data-slot="sidebar" id="sidebar-old">',
      '    <div data-row-key="session:s-agy-1"></div>',
      '  </div>',
      '</div>',
    ].join('')

    let qsaCount = 0
    const origQsa = win.document.querySelectorAll.bind(win.document)
    win.document.querySelectorAll = ((selector: string) => {
      if (selector === '[data-row-key^="session:"]') qsaCount += 1
      return origQsa(selector)
    }) as typeof win.document.querySelectorAll

    const engineListeners = new Set<() => void>()
    const wsListeners = new Set<() => void>()
    const engineSnap = {
      family: 'agy-acp' as const,
      agySessionIds: new Set(['s-agy-1', 's-agy-2']),
      status: { filterSidebarByEngine: true, agySessionIds: ['s-agy-1', 's-agy-2'] },
      sessionList: {
        byId: {
          's-agy-1': { blank: false },
          's-agy-2': { blank: false },
        },
      },
    }
    const wsSnap = {
      items: [{ workspaceId: 'ws-1', sessionIds: ['s-agy-1', 's-agy-2'] }],
      archivedSessionIds: [] as string[],
    }

    const fakeCtx = {
      inject(_deps: string[], cb: (scope: Record<string, unknown>) => void) {
        cb({
          workspaces: {
            list: {
              getSnapshot: () => wsSnap,
              subscribe: (fn: () => void) => {
                wsListeners.add(fn)
                return () => wsListeners.delete(fn)
              },
            },
          },
          sessions: {
            list: {
              getSnapshot: () => engineSnap.sessionList,
            },
          },
          effect(fn: () => (() => void) | void) {
            const ret = fn()
            if (typeof ret === 'function') disposeEffect = ret
          },
        })
      },
    }

    const fakeEngine = {
      getSnapshot: () => engineSnap,
      subscribe: (fn: () => void) => {
        engineListeners.add(fn)
        return () => engineListeners.delete(fn)
      },
    }

    installSidebarOverflowSync(fakeCtx, fakeEngine)
    const styleEl = win.document.head.querySelector('style[data-plugin-css]')
    assert.ok(styleEl, 'overflow style tag is mounted')
    assert.equal(qsaCount, 1, 'initial sync scans rendered sessions once')
    assert.equal(styleEl.textContent?.includes('overflow:ws-1'), false, 's-agy-2 is not rendered yet')

    // Burst of store notifications in the same tick must coalesce into a single scan (no double sync + 32ms repeat).
    const beforeBurst = qsaCount
    for (const fn of engineListeners) fn()
    for (const fn of wsListeners) fn()
    for (const fn of engineListeners) fn()
    await sleep(60)
    assert.equal(qsaCount, beforeBurst + 1, 'store burst triggers exactly one coalesced scan')

    // Replace [data-slot="sidebar"] completely (simulating host sidebar remount).
    const shell = win.document.getElementById('shell')!
    win.document.getElementById('sidebar-old')!.remove()
    const newSidebar = win.document.createElement('div')
    newSidebar.setAttribute('data-slot', 'sidebar')
    newSidebar.id = 'sidebar-new'
    const row1 = win.document.createElement('div')
    row1.setAttribute('data-row-key', 'session:s-agy-1')
    newSidebar.appendChild(row1)
    shell.appendChild(newSidebar)

    // A store update detects the old sidebar is disconnected and rebinds the observer to newSidebar.
    for (const fn of wsListeners) fn()
    await sleep(20)
    assert.equal(styleEl.textContent?.includes('overflow:ws-1'), false)

    // Now mutating newSidebar by inserting the missing AGY session row must trigger the rebound observer.
    const row2 = win.document.createElement('div')
    row2.setAttribute('data-row-key', 'session:s-agy-2')
    newSidebar.appendChild(row2)
    await sleep(70)
    assert.equal(
      styleEl.textContent?.includes('[data-row-key="overflow:ws-1"]'),
      true,
      'rebound observer on new sidebar detects added session row and hides overflow button',
    )
  } finally {
    disposeEffect?.()
    cleanup()
  }
})
