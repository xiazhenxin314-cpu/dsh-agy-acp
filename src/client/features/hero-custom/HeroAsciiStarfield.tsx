/**
 * Offscreen sprite-atlas 2D Canvas renderer for the Gemini Twin-Star ASCII Hero background.
 * Pre-rasterizes the 16x4 monospace glyph atlas once per theme/density change and blits
 * tiles via drawImage() with zero per-frame font shaping or CSS color string allocations.
 * Suspends completely (0 CPU / 0 GPU) in staticVisualMode, hidden tabs, or DSH mode.
 *
 * @module client/features/hero-custom/HeroAsciiStarfield
 */
import { useEffect, useRef } from 'react'
import type { HeroAsciiCellSize, HeroAsciiColorMode, HeroAsciiLayout, ThemePresetId } from '../../../shared/constants.js'
import {
  ASCII_COLOR_BUCKETS,
  ASCII_GLYPH_COUNT,
  ASCII_RAMP,
  buildAsciiStarfield,
  resolveAtlasPalette,
  stepAsciiStarfield,
  type AsciiStarfieldBuffers,
} from './ascii-field.js'

export interface HeroAsciiStarfieldProps {
  active: boolean
  preset: ThemePresetId
  scheme: 'light' | 'dark'
  layout: HeroAsciiLayout
  colorMode: HeroAsciiColorMode
  cellSize: HeroAsciiCellSize
  /** Optional class override for compact settings preview vs full-bleed Hero. */
  className?: string
  /** Optional interactive pointer scattering (enabled on Hero, optional on mini preview). */
  interactive?: boolean
}

function buildGlyphAtlas(
  preset: ThemePresetId,
  scheme: 'light' | 'dark',
  colorMode: HeroAsciiColorMode,
  cellSize: HeroAsciiCellSize,
  dpr: number,
): { canvas: HTMLCanvasElement; tilePx: number; tileCss: number } | null {
  if (typeof document === 'undefined') return null
  const atlas = document.createElement('canvas')
  const tileCss = cellSize + 2
  const tilePx = Math.ceil(tileCss * dpr)
  atlas.width = ASCII_GLYPH_COUNT * tilePx
  atlas.height = ASCII_COLOR_BUCKETS * tilePx
  const actx = atlas.getContext?.('2d')
  if (!actx) return null

  actx.setTransform(dpr, 0, 0, dpr, 0, 0)
  const fontPx = Math.max(8, cellSize - 1)
  actx.font = `500 ${fontPx}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`
  actx.textAlign = 'center'
  actx.textBaseline = 'middle'

  const palette = resolveAtlasPalette(preset, scheme, colorMode)
  for (let row = 0; row < ASCII_COLOR_BUCKETS; row++) {
    actx.fillStyle = palette[row]!
    const cy = row * tileCss + tileCss * 0.5
    for (let col = 1; col < ASCII_GLYPH_COUNT; col++) {
      const cx = col * tileCss + tileCss * 0.5
      actx.fillText(ASCII_RAMP[col]!, cx, cy)
    }
  }
  return { canvas: atlas, tilePx, tileCss }
}

export function HeroAsciiStarfield({
  active,
  preset,
  scheme,
  layout,
  colorMode,
  cellSize,
  className = 'agy-acp-hero-ascii',
  interactive = true,
}: HeroAsciiStarfieldProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    if (!active || typeof requestAnimationFrame !== 'function') return
    const canvas = canvasRef.current
    const ctx = canvas?.getContext?.('2d')
    if (!canvas || !ctx) return

    const dpr = Math.min(typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1, 2)
    const atlas = buildGlyphAtlas(preset, scheme, colorMode, cellSize, dpr)
    if (!atlas) return

    let buf: AsciiStarfieldBuffers = buildAsciiStarfield(0, 0, layout, colorMode, cellSize)
    let scatterImpulse = 0.85
    let pointerX = -9999
    let pointerY = -9999
    let pointerActive = false
    let rafId = 0
    let resizeRafId = 0
    let lastW = -1
    let lastH = -1
    let lastFrame = 0
    let disposed = false

    const stopLoop = () => {
      if (rafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
    }

    const resize = () => {
      const host = canvas.parentElement
      const rect = host?.getBoundingClientRect?.()
      const w = Math.floor(rect?.width ?? 0)
      const h = Math.floor(rect?.height ?? 0)
      if (w === lastW && h === lastH) return
      lastW = w
      lastH = h
      if (w < 48 || h < 48) {
        buf = buildAsciiStarfield(0, 0, layout, colorMode, cellSize)
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        stopLoop()
        return
      }
      canvas.width = w * dpr
      canvas.height = h * dpr
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      buf = buildAsciiStarfield(w, h, layout, colorMode, cellSize)
      if (buf.count > 0 && rafId === 0) startLoop()
    }

    const scheduleResize = () => {
      if (disposed || resizeRafId !== 0) return
      resizeRafId = requestAnimationFrame(() => {
        resizeRafId = 0
        if (!disposed) resize()
      })
    }

    const tilePx = atlas.tilePx
    const tileCss = atlas.tileCss
    const halfTile = tileCss * 0.5
    const atlasCanvas = atlas.canvas

    const blitTile = (glyphIdx: number, colorBucket: number, x: number, y: number, alpha: number) => {
      ctx.globalAlpha = alpha
      ctx.drawImage(
        atlasCanvas,
        glyphIdx * tilePx,
        colorBucket * tilePx,
        tilePx,
        tilePx,
        x - halfTile,
        y - halfTile,
        tileCss,
        tileCss,
      )
    }

    const tick = (now: number) => {
      if (disposed) return
      if (typeof document !== 'undefined' && document.hidden) {
        rafId = 0
        return
      }
      rafId = requestAnimationFrame(tick)

      const highRate = pointerActive || scatterImpulse > 0.015
      const minDelta = highRate ? 16 : 38
      if (now - lastFrame < minDelta) return
      lastFrame = now

      scatterImpulse *= 0.90
      if (scatterImpulse < 0.004) scatterImpulse = 0

      if (buf.count === 0) { stopLoop(); return }
      ctx.clearRect(0, 0, buf.width, buf.height)
      stepAsciiStarfield(buf, now * 0.001, scatterImpulse, pointerX, pointerY, pointerActive, 1, blitTile)
      ctx.globalAlpha = 1
    }

    function startLoop() {
      if (disposed || rafId !== 0 || buf.count === 0) return
      if (typeof document !== 'undefined' && document.hidden) return
      rafId = requestAnimationFrame(tick)
    }

    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        if (rafId && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafId)
          rafId = 0
        }
      } else {
        lastFrame = 0
        startLoop()
      }
    }

    const hostEl = canvas.parentElement
    const onPointerMove = (e: PointerEvent) => {
      const rect = hostEl?.getBoundingClientRect?.()
      if (!rect) return
      pointerX = e.clientX - rect.left
      pointerY = e.clientY - rect.top
      pointerActive = true
    }
    const onPointerLeave = () => { pointerActive = false }

    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleResize) : null
    if (ro && hostEl) ro.observe(hostEl)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    if (interactive && hostEl) {
      hostEl.addEventListener('pointermove', onPointerMove, { passive: true })
      hostEl.addEventListener('pointerleave', onPointerLeave, { passive: true })
    }

    // The first sizing must run after `tick` exists: `resize()` may call
    // `startLoop()`, and a hoisted early call would hit the temporal dead zone.
    resize()
    startLoop()

    return () => {
      disposed = true
      stopLoop()
      if (resizeRafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(resizeRafId)
      ro?.disconnect()
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
      if (interactive && hostEl) {
        hostEl.removeEventListener('pointermove', onPointerMove)
        hostEl.removeEventListener('pointerleave', onPointerLeave)
      }
      ctx.clearRect(0, 0, buf.width || canvas.width, buf.height || canvas.height)
    }
  }, [active, preset, scheme, layout, colorMode, cellSize, interactive])

  if (!active) return null
  return <canvas ref={canvasRef} className={className} aria-hidden="true" />
}
