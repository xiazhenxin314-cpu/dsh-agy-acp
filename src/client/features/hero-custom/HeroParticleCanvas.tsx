/**
 * On-demand 2D Canvas contour-particle morph for the Hero brand mark.
 * Stays 100% idle (0 CPU / 0 GPU) at rest and animates 26 pre-sampled silhouette
 * points between DeepSeek whale and Gemini 4-point star over ~450ms on theme/engine switches.
 *
 * @module client/features/hero-custom/HeroParticleCanvas
 */
import { useEffect, useRef } from 'react'
import type { ThemePresetId } from '../../../shared/constants.js'
import type { RuntimeFamily } from '../../../shared/family.js'

const CANVAS_CSS_SIZE = 76
const MORPH_DURATION_MS = 450

const STAR_POINTS: ReadonlyArray<readonly [number, number]> = [
  [0, -0.96], [0.16, -0.58], [0.38, -0.38], [0.62, -0.18], [0.96, 0],
  [0.62, 0.18], [0.38, 0.38], [0.16, 0.58], [0, 0.96], [-0.16, 0.58],
  [-0.38, 0.38], [-0.62, 0.18], [-0.96, 0], [-0.62, -0.18], [-0.38, -0.38],
  [-0.16, -0.58], [0, -0.45], [0.45, 0], [0, 0.45], [-0.45, 0],
  [0.24, -0.24], [0.24, 0.24], [-0.24, 0.24], [-0.24, -0.24], [0, 0], [0.08, -0.12],
]

const WHALE_POINTS: ReadonlyArray<readonly [number, number]> = [
  [-0.86, 0.05], [-0.74, -0.34], [-0.46, -0.58], [-0.12, -0.62], [0.18, -0.48],
  [0.44, -0.24], [0.62, -0.56], [0.84, -0.68], [0.94, -0.34], [0.76, -0.02],
  [0.60, 0.24], [0.46, 0.52], [0.62, 0.66], [0.24, 0.62], [-0.06, 0.70],
  [-0.38, 0.66], [-0.66, 0.50], [-0.84, 0.28], [-0.46, -0.10], [-0.18, -0.16],
  [0.10, -0.05], [0.32, 0.12], [0.06, 0.36], [-0.28, 0.32], [-0.52, 0.16], [0.20, -0.26],
]

function paletteFor(family: RuntimeFamily, theme: ThemePresetId): readonly string[] {
  if (family === 'dsh' && theme === 'dsh-native') {
    return ['#4D6BFE', '#60A5FA', '#38BDF8', '#93C5FD']
  }
  if (theme === 'editorial-warm') {
    return ['#FB923C', '#FBBF24', '#F472B6', '#EA580C']
  }
  if (theme === 'prism-titanium') {
    return ['#93C5FD', '#7DD3FC', '#A5B4FC', '#5EEAD4']
  }
  return ['#3186FF', '#A78BFA', '#F472B6', '#34A853', '#FBBC04']
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
}

export interface HeroParticleCanvasProps {
  engineFamily: RuntimeFamily
  activeTheme: ThemePresetId
  staticMode: boolean
  replayNonce?: number
}

export function HeroParticleCanvas({
  engineFamily,
  activeTheme,
  staticMode,
  replayNonce = 0,
}: HeroParticleCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const prevRef = useRef<{ family: RuntimeFamily; theme: ThemePresetId; nonce: number } | null>(null)

  useEffect(() => {
    const prev = prevRef.current
    prevRef.current = { family: engineFamily, theme: activeTheme, nonce: replayNonce }
    if (!prev) return
    if (
      prev.family === engineFamily
      && prev.theme === activeTheme
      && prev.nonce === replayNonce
    ) return
    if (staticMode || typeof requestAnimationFrame !== 'function') return

    const canvas = canvasRef.current
    const ctx = canvas?.getContext?.('2d')
    if (!canvas || !ctx) return

    const dpr = Math.min(typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1, 2)
    canvas.width = CANVAS_CSS_SIZE * dpr
    canvas.height = CANVAS_CSS_SIZE * dpr
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const cx = CANVAS_CSS_SIZE / 2
    const cy = CANVAS_CSS_SIZE / 2
    const radius = 15.5
    const srcPts = prev.family === 'agy-acp' ? STAR_POINTS : WHALE_POINTS
    const dstPts = engineFamily === 'agy-acp' ? STAR_POINTS : WHALE_POINTS
    const colors = paletteFor(engineFamily, activeTheme)

    const particles = srcPts.map((sp, i) => {
      const dp = dstPts[(i * 7 + 3) % dstPts.length] ?? sp
      const angle = Math.atan2(sp[1], sp[0]) + (i % 2 === 0 ? 0.55 : -0.55)
      const burst = 15 + (i % 5) * 3.5
      return {
        sx: cx + sp[0] * radius,
        sy: cy + sp[1] * radius,
        mx: cx + Math.cos(angle) * burst,
        my: cy + Math.sin(angle) * burst,
        dx: cx + dp[0] * radius,
        dy: cy + dp[1] * radius,
        delay: (i % 7) * 0.024,
        size: 1.35 + (i % 3) * 0.55,
        color: colors[i % colors.length] ?? '#60A5FA',
      }
    })

    let cancelled = false
    let rafId = 0
    let lastFrame: number | null = null
    let elapsed = 0

    const tick = (now: number) => {
      if (cancelled) return
      // A theme repaint can stall the first frames. Don’t skip the morph on recovery.
      if (lastFrame !== null) elapsed += Math.min(40, Math.max(0, now - lastFrame))
      lastFrame = now
      const rawT = Math.min(1, elapsed / MORPH_DURATION_MS)
      ctx.clearRect(0, 0, CANVAS_CSS_SIZE, CANVAS_CSS_SIZE)

      for (const pt of particles) {
        const localT = Math.max(0, Math.min(1, (rawT - pt.delay) / (1 - pt.delay * 1.15)))
        const e = easeInOutCubic(localT)
        const inv = 1 - e
        const x = inv * inv * pt.sx + 2 * inv * e * pt.mx + e * e * pt.dx
        const y = inv * inv * pt.sy + 2 * inv * e * pt.my + e * e * pt.dy

        const alpha = localT < 0.18
          ? localT / 0.18
          : localT > 0.72
            ? Math.max(0, 1 - (localT - 0.72) / 0.28)
            : 1
        if (alpha <= 0.01) continue

        ctx.globalAlpha = alpha * 0.30
        ctx.fillStyle = pt.color
        ctx.beginPath()
        ctx.arc(x, y, pt.size * 2.15, 0, Math.PI * 2)
        ctx.fill()

        ctx.globalAlpha = alpha * 0.96
        ctx.beginPath()
        ctx.arc(x, y, pt.size, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.globalAlpha = 1

      if (rawT < 1) {
        rafId = requestAnimationFrame(tick)
      } else {
        ctx.clearRect(0, 0, CANVAS_CSS_SIZE, CANVAS_CSS_SIZE)
      }
    }

    rafId = requestAnimationFrame(tick)
    return () => {
      cancelled = true
      if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
      ctx.clearRect(0, 0, CANVAS_CSS_SIZE, CANVAS_CSS_SIZE)
    }
  }, [engineFamily, activeTheme, staticMode, replayNonce])

  if (staticMode) return null
  return (
    <canvas
      ref={canvasRef}
      className="agy-acp-hero-particles"
      width={CANVAS_CSS_SIZE * 2}
      height={CANVAS_CSS_SIZE * 2}
      aria-hidden="true"
    />
  )
}
