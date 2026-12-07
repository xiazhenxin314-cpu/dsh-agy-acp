/**
 * Pure outer-perimeter SDF dot-matrix comet geometry & 2D Canvas frame renderer.
 *
 * @module client/features/theme-engine/composer-comet
 */
import type { ThemePresetId } from '../../../shared/constants.js'

export interface PerimeterDot {
  readonly x: number
  readonly y: number
  readonly dist: number
  readonly u: number
  readonly hash: number
}

export const COMET_PAD = 18
const COMET_MAX_OUT = 16
const COMET_DOT_SIZE = 2.86
const COMET_STEP = 4

type RgbTriplet = readonly [number, number, number]

const TRIO_PALETTES: Record<
  'prism-titanium' | 'editorial-warm',
  { light: readonly RgbTriplet[]; dark: readonly RgbTriplet[] }
> = {
  'prism-titanium': {
    dark: [[77, 47, 112], [164, 176, 194], [200, 139, 0]],
    light: [[77, 47, 112], [100, 116, 139], [200, 139, 0]],
  },
  'editorial-warm': {
    dark: [[251, 146, 60], [239, 68, 68], [244, 114, 182]],
    light: [[234, 88, 12], [220, 38, 38], [219, 39, 119]],
  },
}

function sdRoundedBox(px: number, py: number, hw: number, hh: number, r: number): number {
  const qx = Math.abs(px) - hw + r
  const qy = Math.abs(py) - hh + r
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r
}

export function buildOuterCometDots(cw: number, ch: number, radius = 24): PerimeterDot[] {
  const dots: PerimeterDot[] = []
  const totalW = cw + COMET_PAD * 2
  const totalH = ch + COMET_PAD * 2
  const hw = cw * 0.5
  const hh = ch * 0.5
  const r = Math.min(radius, hw, hh)
  for (let y = COMET_STEP * 0.5; y < totalH; y += COMET_STEP) {
    for (let x = COMET_STEP * 0.5; x < totalW; x += COMET_STEP) {
      const dx = x - COMET_PAD - hw
      const dy = y - COMET_PAD - hh
      const d = sdRoundedBox(dx, dy, hw, hh, r)
      if (d < 1.5 || d > COMET_MAX_OUT) continue
      let ang = Math.atan2(dy, dx) / (Math.PI * 2)
      if (ang < 0) ang += 1
      const hash = Math.abs(Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1
      dots.push({ x, y, dist: Math.max(0, d), u: ang, hash })
    }
  }
  return dots
}

export function renderOuterCometFrame(
  ctx: CanvasRenderingContext2D,
  totalW: number,
  totalH: number,
  dots: readonly PerimeterDot[],
  headAngle: number,
  energy: number,
  timeSec: number,
  preset: ThemePresetId,
  scheme: 'light' | 'dark',
): void {
  if (totalW < 40 || totalH < 40) return
  ctx.clearRect(0, 0, totalW, totalH)
  if (energy <= 0.02) return

  const isDark = scheme === 'dark'
  const trio = preset === 'prism-titanium' || preset === 'editorial-warm'
    ? TRIO_PALETTES[preset][scheme]
    : null

  for (let i = 0; i < dots.length; i++) {
    const dot = dots[i]!
    let trail = headAngle - dot.u
    if (trail < 0) trail += 1
    const headBoost = trail < 0.02 ? 1.0 : Math.exp(-trail * 3.1)
    if (headBoost < 0.04) continue
    const reach = 2.4 + headBoost * (COMET_MAX_OUT - 2.4) * Math.min(1, 0.45 + energy * 0.65)
    if (dot.dist > reach) continue
    const radialFalloff = Math.pow(1 - dot.dist / reach, 1.3)
    const flicker = 0.5 + 0.5 * Math.sin(timeSec * 6.0 + dot.hash * 24.0)
    const densityGate = headBoost * radialFalloff * (0.55 + energy * 0.75)
    if (dot.hash > densityGate * 1.15) continue
    const alpha = Math.min(1, headBoost * radialFalloff * energy * (0.65 + 0.35 * flicker))
    if (alpha < 0.04) continue

    if (trail < 0.015 && dot.dist < 6) {
      ctx.fillStyle = '#ffffff'
    } else if (!trio) {
      const hue = (dot.u * 360 + timeSec * 110 + trail * 240) % 360
      ctx.fillStyle = `hsl(${hue.toFixed(0)}, 96%, ${isDark ? 62 : 48}%)`
    } else {
      const phase = ((dot.u * 2.4 + timeSec * 0.42 + trail * 2.2) % 1) * trio.length
      const i0 = Math.floor(phase) % trio.length
      const i1 = (i0 + 1) % trio.length
      const f = phase - Math.floor(phase)
      const c0 = trio[i0]!
      const c1 = trio[i1]!
      const r = Math.round(c0[0] + (c1[0] - c0[0]) * f)
      const g = Math.round(c0[1] + (c1[1] - c0[1]) * f)
      const b = Math.round(c0[2] + (c1[2] - c0[2]) * f)
      ctx.fillStyle = `rgb(${r},${g},${b})`
    }
    ctx.globalAlpha = alpha
    ctx.fillRect(
      Math.round(dot.x - COMET_DOT_SIZE * 0.5),
      Math.round(dot.y - COMET_DOT_SIZE * 0.5),
      COMET_DOT_SIZE,
      COMET_DOT_SIZE,
    )
  }
  ctx.globalAlpha = 1
}

export interface CometRuntimeSnapshot {
  readonly state: string
  readonly editorFocused: boolean
  readonly preset: ThemePresetId
  readonly scheme: 'light' | 'dark'
  readonly lastTypeTime: number
}

export function mountOuterCometCanvas(
  canvas: HTMLCanvasElement,
  readSnapshot: () => CometRuntimeSnapshot,
): () => void {
  const ctx = canvas.getContext?.('2d')
  if (!ctx || typeof requestAnimationFrame !== 'function') return () => {}

  let disposed = false
  let rafId = 0
  let dots: PerimeterDot[] = []
  let totalW = 0
  let totalH = 0
  let lastW = -1
  let lastH = -1
  let energy = 0.25
  let headAngle = 0.12
  let lastNow = performance.now()

  const syncSize = () => {
    const rect = canvas.getBoundingClientRect()
    const w = Math.floor(rect.width)
    const h = Math.floor(rect.height)
    if (w < 40 || h < 40) return
    if (w === lastW && h === lastH) return
    lastW = w
    lastH = h
    const dpr = Math.min(typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1, 2)
    totalW = w
    totalH = h
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    dots = buildOuterCometDots(w - COMET_PAD * 2, h - COMET_PAD * 2, 28)
  }

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(syncSize) : null
  ro?.observe(canvas)
  syncSize()

  const tick = (now: number) => {
    if (disposed) return
    rafId = requestAnimationFrame(tick)
    const dt = Math.min(0.05, Math.max(0, (now - lastNow) / 1000))
    lastNow = now

    const snap = readSnapshot()
    const working = snap.state === 'model-working' || snap.state === 'submitting'
    const msSinceType = now - snap.lastTypeTime
    const recentlyTyped = snap.lastTypeTime > 0 && msSinceType < 900
    if (working || recentlyTyped) {
      energy += (1.0 - energy) * 0.17
    } else if (snap.state === 'typing-active') {
      // Draft present but the caret went quiet: cool down instead of staying pinned at full charge.
      energy += (0.34 - energy) * 0.05
    } else {
      const rest = snap.editorFocused ? 0.20 : 0.12
      energy += (rest - energy) * 0.035
    }

    const speed = (working ? 0.38 : (0.12 + energy * 0.20)) * 0.8
    headAngle = (headAngle + dt * speed) % 1
    renderOuterCometFrame(ctx, totalW, totalH, dots, headAngle, energy, now * 0.001, snap.preset, snap.scheme)
  }

  rafId = requestAnimationFrame(tick)
  return () => {
    disposed = true
    if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
    ro?.disconnect()
  }
}
