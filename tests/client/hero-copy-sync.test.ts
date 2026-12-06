/**
 * Cases 10 and 11 of the hero copy sync contract. The subject under test lives in
 * this package: src/client/features/hero-custom/useHeroCopySync.ts.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { setImmediate as drain } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { Window } from 'happy-dom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import ts from 'typescript'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '../..')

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
  // Guard against a vacuous pass: the harness really mounted its markers.
  assert.ok(orphan.container.querySelector('.orphan-mark'))
  assert.ok(orphan.container.querySelector('.unrelated span'))
  assert.equal(orphan.container.querySelector('[data-agy-hero-role]'), null)
  assert.equal(orphan.container.querySelector('.unrelated span')?.textContent, 'Untouched Title')

  // 2. Valid D2 sibling anchor -> sets data-agy-hero-role in agy-acp, restores on dsh, cleans on unmount
  const anchored = dom.mount(
    React.createElement(Harness, { family: 'agy-acp', heroTitle: 'Custom Gemini', heroBadge: 'Lab', staticVisualMode: true, withAnchor: true }),
  )
  const titleSpan = anchored.container.querySelector('.title-span') as unknown as HTMLElement
  const badgeSpan = anchored.container.querySelector('.badge-span') as unknown as HTMLElement
  assert.ok(titleSpan && badgeSpan)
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
  assert.ok(titleGroup)
  assert.equal(titleGroup.querySelector('.title-span')?.textContent, 'Custom Gemini')

  // Host re-render replaces both span nodes while the hook stays mounted.
  await act(async () => {
    titleGroup.innerHTML = '<span class="title-span">新的标题</span><span class="badge-span">新徽章</span>'
    await drain()
  })
  const newTitle = titleGroup.querySelector('.title-span') as unknown as HTMLElement
  const newBadge = titleGroup.querySelector('.badge-span') as unknown as HTMLElement
  assert.ok(newTitle && newBadge)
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
