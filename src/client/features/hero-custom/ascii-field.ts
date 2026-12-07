/**
 * High-performance Structure-of-Arrays (SoA) Gemini Twin-Star ASCII field math.
 * Zero DOM dependencies: builds flat TypedArrays for cache-friendly, zero-GC animation
 * frames and maps every cell to a pre-quantized (glyphIndex, colorBucket) atlas tile.
 *
 * @module client/features/hero-custom/ascii-field
 */
import type { HeroAsciiCellSize, HeroAsciiColorMode, HeroAsciiLayout, ThemePresetId } from '../../../shared/constants.js'

export const ASCII_RAMP = ' .,:;!i+*?enmg%#@'
export const ASCII_GLYPH_COUNT = ASCII_RAMP.length
export const ASCII_COLOR_BUCKETS = 4
export const GLITCH_RAMP_INDICES = new Uint8Array([5, 7, 11, 9, 10, 13, 12, 3, 1, 4])

const SIN_LUT_SIZE = 1024
const SIN_LUT_MASK = SIN_LUT_SIZE - 1
const TWO_PI = Math.PI * 2
const RAD_TO_LUT = SIN_LUT_SIZE / TWO_PI
const SIN_LUT = new Float32Array(SIN_LUT_SIZE)
for (let i = 0; i < SIN_LUT_SIZE; i++) SIN_LUT[i] = Math.sin((i / SIN_LUT_SIZE) * TWO_PI)

function fastSin(rad: number): number {
  return SIN_LUT[((rad * RAD_TO_LUT) | 0) & SIN_LUT_MASK]!
}


export interface AsciiStarfieldBuffers {
  readonly count: number
  readonly width: number
  readonly height: number
  readonly cellSize: HeroAsciiCellSize
  readonly x: Float32Array
  readonly y: Float32Array
  readonly lum: Float32Array
  readonly phase: Float32Array
  readonly sx: Float32Array
  readonly sy: Float32Array
  readonly ox: Float32Array
  readonly oy: Float32Array
  readonly jitter: Float32Array
  readonly colorBucket: Uint8Array
  readonly isDust: Uint8Array
}

function hash2(ix: number, iy: number): number {
  const n = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453123
  return n - Math.floor(n)
}

interface StarSample {
  readonly lum: number
  readonly ridge: number
  readonly zone: number
}

function evalGeminiStar(
  px: number,
  py: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rotRad: number,
): StarSample {
  const dx0 = px - cx
  const dy0 = py - cy
  const cos = Math.cos(rotRad)
  const sin = Math.sin(rotRad)
  const lx = (dx0 * cos + dy0 * sin) / rx
  const ly = (-dx0 * sin + dy0 * cos) / ry

  const ax = Math.abs(lx)
  const ay = Math.abs(ly)
  const d = Math.pow(ax + 1e-4, 0.54) + Math.pow(ay + 1e-4, 0.54)
  if (d > 1.24) return { lum: 0, ridge: 0, zone: 0 }

  const inside = Math.max(0, 1 - d)
  const halo = Math.max(0, 1 - Math.abs(d - 0.94) / 0.34) * 0.22
  const nx = Math.sign(lx) * Math.pow(ax + 0.05, 0.35)
  const ny = Math.sign(ly) * Math.pow(ay + 0.05, 0.35)
  const facetLight = 0.68 + 0.34 * (-nx * 0.55 - ny * 0.65)
  const spine = Math.exp(-Math.min(ax, ay) * 7.5) * Math.pow(inside, 0.55)
  const lum = Math.min(1, Math.pow(inside, 0.42) * 1.08 * facetLight + spine * 0.45 + halo * 0.7)
  const zone = (Math.atan2(ly, lx) + Math.PI) / (Math.PI * 2)
  return { lum, ridge: spine, zone }
}

function evalTwinBridge(
  px: number,
  py: number,
  s1x: number,
  s1y: number,
  s2x: number,
  s2y: number,
): number {
  const vx = s2x - s1x
  const vy = s2y - s1y
  const len2 = vx * vx + vy * vy || 1
  const len = Math.sqrt(len2)
  const t = Math.max(0, Math.min(1, ((px - s1x) * vx + (py - s1y) * vy) / len2))
  const midArc = Math.sin(t * Math.PI) * 34
  const bx = s1x + vx * t - (vy / len) * midArc
  const by = s1y + vy * t + (vx / len) * midArc
  const dist = Math.hypot(px - bx, py - by)
  return Math.exp(-(dist * dist) / (2 * 26 * 26)) * Math.sin(t * Math.PI) * 0.24
}

/** Resolve the 4 discrete sprite-atlas palette buckets for a given theme, scheme, and colorMode. */
export function resolveAtlasPalette(
  preset: ThemePresetId,
  scheme: 'light' | 'dark',
  colorMode: HeroAsciiColorMode,
): readonly [string, string, string, string] {
  const isDark = scheme === 'dark'
  if (colorMode === 'pure-mono') {
    return isDark
      ? ['#9aa4b8', '#bcc5d6', '#dce3ef', '#f4f7fc']
      : ['#64748b', '#475569', '#334155', '#0f172a']
  }
  const isWarm = preset === 'editorial-warm'
  const isPrism = preset === 'prism-titanium'
  if (colorMode === 'mono-tint') {
    if (isDark) {
      if (isWarm) return ['#b9b0a2', '#d7cbb9', '#ebb08a', '#fbbf74']
      if (isPrism) return ['#4d2f70', '#94a3b8', '#a4b0c2', '#c88b00']
      return ['#a3b3cf', '#cbd7ec', '#8ec0ff', '#c4b5fd']
    }
    if (isWarm) return ['#78716c', '#57534e', '#b45309', '#c2410c']
    if (isPrism) return ['#4d2f70', '#64748b', '#94a3b8', '#c88b00']
    return ['#64748b', '#475569', '#2563eb', '#6d28d9']
  }
  // Full aurora palette mapped to the 4 star quadrants
  if (isWarm) {
    return isDark
      ? ['#fb923c', '#fbbf24', '#f472b6', '#f8e0c2']
      : ['#b43e18', '#d97706', '#be185d', '#78350f']
  }
  if (isPrism) {
    return isDark
      ? ['#4d2f70', '#a4b0c2', '#c88b00', '#704d99']
      : ['#4d2f70', '#64748b', '#c88b00', '#5d4b82']
  }
  return isDark
    ? ['#60a5fa', '#a78bfa', '#f472b6', '#38bdf8']
    : ['#1d4ed8', '#6d28d9', '#be185d', '#0284c7']
}

/** Build flat TypedArray buffers for the Gemini Twin-Star ASCII grid. */
export function buildAsciiStarfield(
  rawWidth: number,
  rawHeight: number,
  layout: HeroAsciiLayout,
  colorMode: HeroAsciiColorMode,
  cellSize: HeroAsciiCellSize,
): AsciiStarfieldBuffers {
  const width = Math.max(0, Math.min(4096, Math.floor(Number.isFinite(rawWidth) ? rawWidth : 0)))
  const height = Math.max(0, Math.min(4096, Math.floor(Number.isFinite(rawHeight) ? rawHeight : 0)))
  if (width < 48 || height < 48) {
    return {
      count: 0,
      width,
      height,
      cellSize,
      x: new Float32Array(0),
      y: new Float32Array(0),
      lum: new Float32Array(0),
      phase: new Float32Array(0),
      sx: new Float32Array(0),
      sy: new Float32Array(0),
      ox: new Float32Array(0),
      oy: new Float32Array(0),
      jitter: new Float32Array(0),
      colorBucket: new Uint8Array(0),
      isDust: new Uint8Array(0),
    }
  }

  const cols = Math.ceil(width / cellSize)
  const rows = Math.ceil(height / cellSize)
  const maxCells = cols * rows
  const minDim = Math.min(width, height)

  const starA = layout === 'twins-diagonal'
    ? { x: width * 0.17, y: height * 0.24, r: minDim * 0.52, rot: 0.12 }
    : { x: width * 0.80, y: height * 0.72, r: minDim * 0.62, rot: 0.06 }
  const starB = layout === 'twins-diagonal'
    ? { x: width * 0.83, y: height * 0.78, r: minDim * 0.46, rot: -0.10 }
    : { x: width * 0.17, y: height * 0.24, r: minDim * 0.26, rot: 0.24 }

  const tmpX = new Float32Array(maxCells)
  const tmpY = new Float32Array(maxCells)
  const tmpLum = new Float32Array(maxCells)
  const tmpPhase = new Float32Array(maxCells)
  const tmpSx = new Float32Array(maxCells)
  const tmpSy = new Float32Array(maxCells)
  const tmpBucket = new Uint8Array(maxCells)
  const tmpDust = new Uint8Array(maxCells)

  let count = 0
  const invCenterRx = 1 / (width * 0.30)
  const invCenterRy = 1 / (height * 0.28)
  const halfW = width * 0.5
  const halfH = height * 0.5

  for (let r = 0; r < rows; r++) {
    const y = r * cellSize + cellSize * 0.5
    const nyCenter = (y - halfH) * invCenterRy
    const ny2 = nyCenter * nyCenter

    for (let c = 0; c < cols; c++) {
      const x = c * cellSize + cellSize * 0.5
      const rnd = hash2(c, r)

      const a = evalGeminiStar(x, y, starA.x, starA.y, starA.r, starA.r, starA.rot)
      const b = evalGeminiStar(x, y, starB.x, starB.y, starB.r, starB.r, starB.rot)
      const bridge = evalTwinBridge(x, y, starA.x, starA.y, starB.x, starB.y)

      let lum = a.lum >= b.lum ? a.lum : b.lum
      const ridge = a.ridge >= b.ridge ? a.ridge : b.ridge
      const zone = a.lum >= b.lum ? a.zone : b.zone
      let dust = 0

      if (lum < 0.08 && bridge > 0.07 && rnd > 0.64) {
        lum = bridge * (0.65 + rnd * 0.7)
        dust = 1
      } else if (lum < 0.05 && rnd > 0.986) {
        lum = 0.14 + (rnd - 0.986) * 18
        dust = 1
      }
      if (lum < 0.06) continue

      const nxCenter = (x - halfW) * invCenterRx
      const centerDist = nxCenter * nxCenter + ny2
      if (centerDist < 1.15) {
        const mask = Math.max(0.08, (centerDist - 0.25) / 0.90)
        lum *= mask
      }
      if (lum < 0.055) continue

      const clampedLum = Math.min(1, Math.max(0, lum))
      let bucket: number
      if (colorMode === 'aurora') {
        bucket = Math.min(3, Math.floor(zone * 4))
      } else {
        const score = colorMode === 'mono-tint'
          ? Math.min(1, ridge * 1.15 + clampedLum * 0.65)
          : clampedLum
        bucket = Math.min(3, Math.floor(score * 3.99))
      }

      const scatterAngle = rnd * Math.PI * 2
      const scatterDist = 26 + hash2(r, c) * 86

      tmpX[count] = x
      tmpY[count] = y
      tmpLum[count] = clampedLum
      tmpPhase[count] = rnd * Math.PI * 2
      tmpSx[count] = Math.cos(scatterAngle) * scatterDist
      tmpSy[count] = Math.sin(scatterAngle) * scatterDist
      tmpBucket[count] = bucket
      tmpDust[count] = dust
      count += 1
    }
  }

  return {
    count,
    width,
    height,
    cellSize,
    x: tmpX.slice(0, count),
    y: tmpY.slice(0, count),
    lum: tmpLum.slice(0, count),
    phase: tmpPhase.slice(0, count),
    sx: tmpSx.slice(0, count),
    sy: tmpSy.slice(0, count),
    ox: new Float32Array(count),
    oy: new Float32Array(count),
    jitter: new Float32Array(count),
    colorBucket: tmpBucket.slice(0, count),
    isDust: tmpDust.slice(0, count),
  }
}

/**
 * Advance one animation frame across flat TypedArrays in-place.
 * Calls `drawTile(glyphIdx, colorBucket, x, y, alpha)` with zero heap allocations.
 */
export function stepAsciiStarfield(
  buf: AsciiStarfieldBuffers,
  tSec: number,
  scatterImpulse: number,
  pointerX: number,
  pointerY: number,
  pointerActive: boolean,
  visibility: number,
  drawTile: (glyphIdx: number, colorBucket: number, x: number, y: number, alpha: number) => void,
): void {
  const { count, x, y, lum, phase, sx, sy, ox, oy, jitter, colorBucket, isDust } = buf
  const hoverRadius = 92
  const hoverRadius2 = hoverRadius * hoverRadius
  const rampMax = ASCII_GLYPH_COUNT - 1
  const glitchLen = GLITCH_RAMP_INDICES.length
  const scatterDim = 1 - scatterImpulse * 0.38

  const safeT = Number.isFinite(tSec) ? tSec : 0
  const tWave = safeT * 1.45
  const tDust = safeT * 2.2
  const tGlitch = safeT * 18
  const tPush = safeT * 14
  const halfPi = Math.PI * 0.5
  const visScale = visibility * scatterDim

  for (let i = 0; i < count; i++) {
    const cx = x[i]!
    const cy = y[i]!
    const ph = phase[i]!
    const wave = fastSin(tWave - (cx + cy) * 0.0085 + ph) * 0.11
    let curLum = lum[i]! + wave
    if (curLum < 0.04) curLum = 0.04
    else if (curLum > 1) curLum = 1

    let targetOx = sx[i]! * scatterImpulse
    let targetOy = sy[i]! * scatterImpulse
    let targetJitter = scatterImpulse

    if (pointerActive) {
      const dx = cx - pointerX
      const dy = cy - pointerY
      const d2 = dx * dx + dy * dy
      if (d2 < hoverRadius2) {
        const dist = Math.sqrt(d2) || 1
        const force = 1 - dist / hoverRadius
        const push = force * force * 30
        const invDist = 1 / dist
        targetOx += dx * invDist * push + fastSin(ph + tPush) * force * 6
        targetOy += dy * invDist * push + fastSin(ph + tPush + halfPi) * force * 6
        if (force > targetJitter) targetJitter = force
      }
    }

    const nextOx = ox[i]! + (targetOx - ox[i]!) * 0.18
    const nextOy = oy[i]! + (targetOy - oy[i]!) * 0.18
    const nextJitter = jitter[i]! + (targetJitter - jitter[i]!) * 0.22
    ox[i] = nextOx
    oy[i] = nextOy
    jitter[i] = nextJitter

    let glyphIdx: number
    if (nextJitter > 0.24) {
      glyphIdx = GLITCH_RAMP_INDICES[((tGlitch + ph * 10) >>> 0) % glitchLen]!
    } else {
      glyphIdx = (curLum * rampMax) | 0
      if (glyphIdx < 1) glyphIdx = 1
      else if (glyphIdx > rampMax) glyphIdx = rampMax
    }

    const baseAlpha = isDust[i] === 1
      ? 0.34 + fastSin(tDust + ph) * 0.22
      : 0.26 + curLum * 0.74
    const alpha = baseAlpha * visScale
    if (alpha <= 0.02) continue

    drawTile(glyphIdx, colorBucket[i]!, cx + nextOx, cy + nextOy, alpha > 1 ? 1 : alpha)
  }
}
