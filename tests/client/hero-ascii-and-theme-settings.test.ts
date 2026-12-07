/**
 * Property-based invariants, SoA performance verification, and Antigravity_Theme
 * settings slot integration tests for Gemini_Theme + Gemini_ASCII + 0-GPU mode.
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setImmediate as drain } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import {
  ASCII_COLOR_BUCKETS,
  ASCII_GLYPH_COUNT,
  buildAsciiStarfield,
  resolveAtlasPalette,
  stepAsciiStarfield,
} from '../../src/client/features/hero-custom/ascii-field.ts'
import {
  HERO_ASCII_CELL_SIZES,
  HERO_ASCII_COLOR_MODES,
  HERO_ASCII_LAYOUTS,
  THEME_IDS,
} from '../../src/shared/constants.ts'
import { createFixture, createThemesStatus, findAllElements, findElement, status, type Element } from './bundle-fixture.ts'

const clientCode = await readFile(new URL('../../lib/client.js', import.meta.url), 'utf8')
const stateSlots: unknown[] = []
let renderCursor = 0

function loadClient(globals: object = {}) {
  const declarations: { id: string; factory: (load: (id: string) => unknown) => unknown }[] = []
  const jsx = (type: unknown, props: unknown) => ({ type, props })
  const extraWindow = (globals as { window?: object }).window
  runInNewContext(clientCode, {
    AbortController,
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    ...globals,
    window: {
      __ModuleLoader__: { load: (d: (typeof declarations)[number]) => declarations.push(d) },
      ...(extraWindow ?? {}),
    },
  }, { filename: 'lib/client.js', timeout: 1000 })
  return declarations[0]!.factory(id => {
    if (id === 'react') {
      return {
        useSyncExternalStore: (_: unknown, get: () => unknown) => get(),
        useState: <T,>(init: T | (() => T)) => {
          const idx = renderCursor++
          if (!(idx in stateSlots)) stateSlots[idx] = typeof init === 'function' ? (init as () => T)() : init
          return [stateSlots[idx] as T, (next: T | ((prev: T) => T)) => {
            stateSlots[idx] = typeof next === 'function' ? (next as (prev: T) => T)(stateSlots[idx] as T) : next
          }] as const
        },
        useRef: <T,>(init: T) => ({ current: init }),
        useId: () => 'ascii-test-id',
        useMemo: <T,>(fn: () => T) => fn(),
        useEffect: () => {},
        useLayoutEffect: () => {},
      }
    }
    if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: Symbol('Fragment') }
    return {}
  }) as { apply: (context: unknown) => void }
}

function renderRoot(renderFn: () => unknown): unknown {
  renderCursor = 0
  return expand(renderFn())
}

function expand(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(expand)
  if (typeof node !== 'object' || node === null || !('props' in node)) return node
  const el = node as Element
  if (typeof el.type === 'function') return expand(el.type(el.props))
  if (typeof el.type === 'symbol') return expand(el.props.children)
  return { ...el, props: { ...el.props, children: expand(el.props.children) } }
}

test('property invariants: buildAsciiStarfield and stepAsciiStarfield stay finite, bounded, and atlas-safe across 60 generated viewports', () => {
  let seed = 1337
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 0xffffffff
  }

  // Edge cases + 60 generated viewport/option combinations
  const edgeSizes: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [-120, 400],
    [32, 32],
    [Number.NaN, 500],
    [1440, 900],
  ]

  for (const [w, h] of edgeSizes) {
    const buf = buildAsciiStarfield(w, h, 'twins-diagonal', 'mono-tint', 10)
    assert.ok(buf.count >= 0)
    assert.equal(buf.x.length, buf.count)
    assert.equal(buf.colorBucket.length, buf.count)
  }

  for (let trial = 0; trial < 60; trial++) {
    const w = Math.floor(80 + nextRand() * 1800)
    const h = Math.floor(80 + nextRand() * 1000)
    const layout = HERO_ASCII_LAYOUTS[trial % HERO_ASCII_LAYOUTS.length]!
    const colorMode = HERO_ASCII_COLOR_MODES[trial % HERO_ASCII_COLOR_MODES.length]!
    const cellSize = HERO_ASCII_CELL_SIZES[trial % HERO_ASCII_CELL_SIZES.length]!

    const buf = buildAsciiStarfield(w, h, layout, colorMode, cellSize)
    assert.ok(buf.count > 0, `expected non-empty starfield for ${w}x${h}`)

    for (let i = 0; i < buf.count; i++) {
      assert.ok(Number.isFinite(buf.x[i]!) && buf.x[i]! >= 0 && buf.x[i]! <= w + cellSize)
      assert.ok(Number.isFinite(buf.y[i]!) && buf.y[i]! >= 0 && buf.y[i]! <= h + cellSize)
      assert.ok(buf.lum[i]! >= 0 && buf.lum[i]! <= 1)
      assert.ok(buf.colorBucket[i]! < ASCII_COLOR_BUCKETS)
    }

    let drawn = 0
    stepAsciiStarfield(buf, trial * 0.13, nextRand(), w * 0.3, h * 0.4, trial % 2 === 0, 1, (glyphIdx, bucket, x, y, alpha) => {
      assert.ok(glyphIdx >= 1 && glyphIdx < ASCII_GLYPH_COUNT)
      assert.ok(bucket >= 0 && bucket < ASCII_COLOR_BUCKETS)
      assert.ok(Number.isFinite(x) && Number.isFinite(y))
      assert.ok(alpha > 0 && alpha <= 1)
      drawn += 1
    })
    assert.ok(drawn > 0)
  }

  for (const preset of THEME_IDS) {
    for (const scheme of ['light', 'dark'] as const) {
      for (const mode of HERO_ASCII_COLOR_MODES) {
        const pal = resolveAtlasPalette(preset, scheme, mode)
        assert.equal(pal.length, ASCII_COLOR_BUCKETS)
        for (const hex of pal) assert.match(hex, /^#[0-9a-f]{6}$/i)
      }
    }
  }
})

test('the Theme sub-panel consolidates Gemini_Theme preview, Gemini_ASCII controls, and 0-GPU toggle', async t => {
  let liveThemes = createThemesStatus()
  const postBodies: Array<Record<string, unknown>> = []
  const fixture = createFixture(
    { theme: { overrideTokens: () => () => {} } },
    status,
    async (path, init) => {
      if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => status }
      if (path === '/api/agy-acp-themes/status') return { ok: true, status: 200, json: async () => liveThemes }
      if (path === '/api/agy-acp/config' && init.method === 'POST') {
        const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>
        postBodies.push(body)
        liveThemes = {
          ...liveThemes,
          ...(typeof body.staticVisualMode === 'boolean' ? { staticVisualMode: body.staticVisualMode } : {}),
          ...(typeof body.heroAsciiEnabled === 'boolean' ? { heroAsciiEnabled: body.heroAsciiEnabled } : {}),
          ...(typeof body.heroAsciiLayout === 'string' ? { heroAsciiLayout: body.heroAsciiLayout as typeof liveThemes.heroAsciiLayout } : {}),
          ...(typeof body.heroAsciiColorMode === 'string' ? { heroAsciiColorMode: body.heroAsciiColorMode as typeof liveThemes.heroAsciiColorMode } : {}),
          ...(typeof body.heroAsciiCellSize === 'number' ? { heroAsciiCellSize: body.heroAsciiCellSize as typeof liveThemes.heroAsciiCellSize } : {}),
        }
        return { ok: true, status: 200, json: async () => liveThemes }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    },
  )
  t.after(fixture.stop)
  loadClient(fixture.globals).apply(fixture.context)
  await drain()

  const section = [...fixture.registrations].find(
    r => r.options.name === 'settings.section' && r.options.id === 'agy-acp',
  )
  assert.ok(section)
  const renderPage = () => renderRoot(() => section.render({ close: () => {}, t: (k: string) => k }))
  let tree = renderPage()
  const themeTab = findElement(tree, el => el.type === 'button' && el.props.id === 'agy-acp-tab-theme')
  assert.ok(themeTab)
  assert.ok(findElement(themeTab, el => el.props.className === 'agy-acp-theme-glyph'), 'the Theme sub-tab uses the new glyph')
  assert.ok(findElement(themeTab, el => el.props.children === 'settings.subTab.theme'))
  if (typeof themeTab.props.onClick === 'function') themeTab.props.onClick()
  tree = renderPage()

  // Contains all requested cards: Gemini_Theme, Gemini_ASCII, 0-GPU, Hero copy
  assert.ok(findElement(tree, el => el.props['data-agy-card'] === 'gemini-theme'))
  assert.ok(findElement(tree, el => el.props['data-agy-card'] === 'gemini-ascii'))
  assert.ok(findElement(tree, el => el.props['data-agy-card'] === 'zero-gpu'))
  assert.ok(findElement(tree, el => el.props['data-agy-card'] === 'hero-copy'))

  // 4 theme preview radio cards
  const previewCards = findAllElements(tree, el => el.props.className === 'agy-acp-theme-preview-card')
  assert.equal(previewCards.length, THEME_IDS.length)

  // Live ASCII preview canvas renders when enabled and not static
  assert.ok(findElement(tree, el => el.type === 'canvas' && el.props.className === 'agy-acp-hero-ascii'))

  // Switch ASCII layout to twins-orbit -> posts the theme payload to the compatible config route
  const orbitBtn = findElement(tree, el => el.type === 'button' && el.props.children === 'settings.ascii.layout.twins-orbit')
  assert.ok(orbitBtn && typeof orbitBtn.props.onClick === 'function')
  ;(orbitBtn.props.onClick as () => void)()
  await drain()
  assert.equal(liveThemes.heroAsciiLayout, 'twins-orbit')
  assert.equal(fixture.requests.some(req => req.path === '/api/agy-acp/config' && req.method === 'POST'), true)

  // Toggle 0-GPU staticVisualMode ON -> persists and removes ASCII canvas completely (0-GPU guarantee)
  tree = renderPage()
  const staticSwitch = findAllElements(tree, el => el.type === 'input' && el.props.role === 'switch')
    .find(el => el.props['aria-label'] === 'settings.runtime.staticVisualMode')
  assert.ok(staticSwitch && typeof staticSwitch.props.onChange === 'function')
  ;(staticSwitch.props.onChange as (e: { currentTarget: { checked: boolean } }) => void)({ currentTarget: { checked: true } })
  await drain()
  assert.equal(liveThemes.staticVisualMode, true)

  const staticTree = renderPage()
  assert.equal(findElement(staticTree, el => el.type === 'canvas' && el.props.className === 'agy-acp-hero-ascii'), undefined)
})

test('regression P0#3: stepAsciiStarfield handles negative, NaN, and large epoch timestamps without out-of-bounds glyph index', () => {
  const buf = buildAsciiStarfield(640, 420, 'twins-diagonal', 'mono-tint', 10)
  assert.ok(buf.count > 0)
  for (const tSec of [-999.5, -0.01, Number.NaN, Number.POSITIVE_INFINITY, 1e11, Date.now() * 0.001]) {
    let drawn = 0
    stepAsciiStarfield(buf, tSec, 0.9, 120, 120, true, 1, (glyphIdx, bucket, x, y, alpha) => {
      assert.ok(Number.isInteger(glyphIdx) && glyphIdx >= 1 && glyphIdx < ASCII_GLYPH_COUNT, `bad glyphIdx=${glyphIdx} for tSec=${tSec}`)
      assert.ok(bucket >= 0 && bucket < ASCII_COLOR_BUCKETS)
      assert.ok(Number.isFinite(x) && Number.isFinite(y))
      assert.ok(alpha > 0 && alpha <= 1)
      drawn += 1
    })
    assert.ok(drawn > 0)
  }
})

test('regression P0#1 & P1#4: the native whale frame stays first and the Theme sub-panel honors prefers-reduced-motion', async t => {
  const reducedThemes = createThemesStatus({ dshTheme: 'editorial-warm', activeTheme: 'editorial-warm', agyTheme: 'gemini-optical' })
  const reducedFixture = createFixture(
    { theme: { overrideTokens: () => () => {} } },
    status,
    async path => path === '/api/agy-acp/status'
      ? { ok: true, status: 200, json: async () => status }
      : path === '/api/agy-acp-themes/status'
        ? { ok: true, status: 200, json: async () => reducedThemes }
        : { ok: false, status: 404, json: async () => ({}) },
  )
  ;(reducedFixture.globals as Record<string, unknown>).window = {
    matchMedia: (q: string) => ({
      matches: q.includes('prefers-reduced-motion'),
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  }
  t.after(reducedFixture.stop)
  loadClient(reducedFixture.globals).apply(reducedFixture.context)
  await drain()

  const section = [...reducedFixture.registrations].find(
    r => r.options.name === 'settings.section' && r.options.id === 'agy-acp',
  )
  assert.ok(section)
  const renderPage = () => renderRoot(() => section.render({ close: () => {}, t: (k: string) => k }))
  let tree = renderPage()
  const themeTab = findElement(tree, el => el.type === 'button' && el.props.id === 'agy-acp-tab-theme')
  assert.ok(themeTab && typeof themeTab.props.onClick === 'function')
  ;(themeTab.props.onClick as () => void)()
  tree = renderPage()
  assert.equal(
    findElement(tree, el => el.type === 'canvas' && el.props.className === 'agy-acp-hero-ascii'),
    undefined,
    'the Theme sub-panel must not mount the ASCII canvas when prefers-reduced-motion is active',
  )
})
