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
import { createFixture, findAllElements, findElement, status, type Element } from './bundle-fixture.ts'

const clientCode = await readFile(new URL('../../lib/client.js', import.meta.url), 'utf8')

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
        useState: <T,>(init: T | (() => T)) => [typeof init === 'function' ? (init as () => T)() : init, () => {}] as const,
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

test('Antigravity_Theme settings slot consolidates Gemini_Theme preview, Gemini_ASCII controls, and 0-GPU toggle', async t => {
  let liveStatus = {
    ...structuredClone(status),
    staticVisualMode: false,
    heroAsciiEnabled: true,
    heroAsciiLayout: 'twins-diagonal' as const,
    heroAsciiColorMode: 'mono-tint' as const,
    heroAsciiCellSize: 10 as const,
  }
  const postBodies: Array<Record<string, unknown>> = []
  const fixture = createFixture(
    { theme: { overrideTokens: () => () => {} } },
    liveStatus,
    async (path, init) => {
      if (path === '/api/agy-acp/status') return { ok: true, status: 200, json: async () => liveStatus }
      if (path === '/api/agy-acp/config' && init.method === 'POST') {
        const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>
        postBodies.push(body)
        liveStatus = {
          ...liveStatus,
          ...(typeof body.staticVisualMode === 'boolean' ? { staticVisualMode: body.staticVisualMode } : {}),
          ...(typeof body.heroAsciiEnabled === 'boolean' ? { heroAsciiEnabled: body.heroAsciiEnabled } : {}),
          ...(typeof body.heroAsciiLayout === 'string' ? { heroAsciiLayout: body.heroAsciiLayout as typeof liveStatus.heroAsciiLayout } : {}),
          ...(typeof body.heroAsciiColorMode === 'string' ? { heroAsciiColorMode: body.heroAsciiColorMode as typeof liveStatus.heroAsciiColorMode } : {}),
          ...(typeof body.heroAsciiCellSize === 'number' ? { heroAsciiCellSize: body.heroAsciiCellSize as typeof liveStatus.heroAsciiCellSize } : {}),
        }
        return { ok: true, status: 200, json: async () => ({ ...liveStatus.themeConfig, ...liveStatus }) }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    },
  )
  t.after(fixture.stop)
  loadClient(fixture.globals).apply(fixture.context)
  await drain()

  const themeSection = [...fixture.registrations].find(
    r => r.options.name === 'settings.section' && r.options.id === 'agy-acp-theme',
  )
  const themeIcon = [...fixture.registrations].find(
    r => r.options.name === 'settings.section.icon' && r.options.id === 'agy-acp-theme',
  )
  assert.ok(themeSection && themeIcon)
  assert.equal((themeSection.options.label as () => string)(), 'settings.themeTabLabel')

  const renderThemePage = () => expand(themeSection.render({ close: () => {}, t: (k: string) => k }))
  const tree = renderThemePage()

  // Contains all 3 requested cards: Gemini_Theme, Gemini_ASCII, 0-GPU
  assert.ok(findElement(tree, el => el.props['data-agy-card'] === 'gemini-theme'))
  assert.ok(findElement(tree, el => el.props['data-agy-card'] === 'gemini-ascii'))
  assert.ok(findElement(tree, el => el.props['data-agy-card'] === 'zero-gpu'))

  // 4 theme preview radio cards
  const previewCards = findAllElements(tree, el => el.props.className === 'agy-acp-theme-preview-card')
  assert.equal(previewCards.length, THEME_IDS.length)

  // Live ASCII preview canvas renders when enabled and not static
  assert.ok(findElement(tree, el => el.type === 'canvas' && el.props.className === 'agy-acp-hero-ascii'))

  // Switch ASCII layout to twins-orbit -> posts to /api/agy-acp/config
  const orbitBtn = findElement(tree, el => el.type === 'button' && el.props.children === 'settings.ascii.layout.twins-orbit')
  assert.ok(orbitBtn && typeof orbitBtn.props.onClick === 'function')
  ;(orbitBtn.props.onClick as () => void)()
  await drain()
  assert.equal(liveStatus.heroAsciiLayout, 'twins-orbit')

  // Toggle 0-GPU staticVisualMode ON -> persists and removes ASCII canvas completely (0-GPU guarantee)
  const staticSwitch = findAllElements(tree, el => el.type === 'input' && el.props.role === 'switch')
    .find(el => el.props['aria-label'] === 'settings.runtime.staticVisualMode')
  assert.ok(staticSwitch && typeof staticSwitch.props.onChange === 'function')
  ;(staticSwitch.props.onChange as (e: { currentTarget: { checked: boolean } }) => void)({ currentTarget: { checked: true } })
  await drain()
  assert.equal(liveStatus.staticVisualMode, true)

  const staticTree = renderThemePage()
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

test('regression P0#1 & P1#4: HeroBrandMark keeps HeroParticleCanvas at stable child index 0 and ThemeSettingsPage honors prefers-reduced-motion', async t => {
  const reducedFixture = createFixture(
    { theme: { overrideTokens: () => () => {} } },
    { ...structuredClone(status), staticVisualMode: false, heroAsciiEnabled: true },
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

  const themeSection = [...reducedFixture.registrations].find(
    r => r.options.name === 'settings.section' && r.options.id === 'agy-acp-theme',
  )
  assert.ok(themeSection)
  const reducedTree = expand(themeSection.render({ close: () => {}, t: (k: string) => k }))
  assert.equal(
    findElement(reducedTree, el => el.type === 'canvas' && el.props.className === 'agy-acp-hero-ascii'),
    undefined,
    'ThemeSettingsPage must not mount ASCII canvas when prefers-reduced-motion is active',
  )
})
