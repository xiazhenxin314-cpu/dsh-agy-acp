/**
 * Paradigm C Localized Glyph-to-Graphic Flowing Mark for `conversation.hero.brand.mark`.
 * Converges 5 vector geometric glyphs (·, +, ◇) in two lightweight SVG groups over ~480ms
 * using one CSS @keyframes (transform/opacity only) into the Gemini star or DeepSeek whale
 * contour, with a clean 0-GPU static / reduced-motion / high-contrast / forced-colors fallback.
 */
import { useEffect, useId, useState, useSyncExternalStore, type CSSProperties } from 'react'
import type { RuntimeFamily } from '../../../shared/family.js'
import {
  DEEPSEEK_WHALE_PATH,
  DeepSeekWhaleIcon,
  GEMINI_SPARKLE_PATH,
  GeminiAuroraIcon,
} from '../brand-marks/BrandIcons.js'

const MAX_MARK_PX = 38
const STATIC_MEDIA_QUERY =
  '(prefers-reduced-motion: reduce), (prefers-contrast: more), (forced-colors: active)'

export interface GlyphMarkProps {
  engineFamily: RuntimeFamily
  size?: number
  customThemeActive: boolean
  staticMode: boolean
  sessionKey?: string
  spinning?: boolean
  replayNonce?: number
  className?: string
}

function subscribeMediaStatic(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {}
  }
  const mql = window.matchMedia(STATIC_MEDIA_QUERY)
  if (typeof mql?.addEventListener === 'function') {
    mql.addEventListener('change', onStoreChange)
    return () => mql.removeEventListener('change', onStoreChange)
  }
  if (typeof mql?.addListener === 'function') {
    mql.addListener(onStoreChange)
    return () => mql.removeListener(onStoreChange)
  }
  return () => {}
}

function getMediaStaticSnapshot(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return Boolean(window.matchMedia(STATIC_MEDIA_QUERY)?.matches)
}

function glyphVars(vars: Record<string, string>): CSSProperties {
  return vars as CSSProperties
}

function renderLatticeNodes(cx: number, cy: number) {
  return (
    <>
      <circle
        className="agy-acp-glyph-node"
        cx={cx}
        cy={cy}
        r={1.25}
        fill="var(--agy-neon-primary, currentColor)"
        style={glyphVars({
          '--agy-glyph-dx': '-12px',
          '--agy-glyph-dy': '-10px',
          '--agy-glyph-scale-start': '0.95',
          '--agy-glyph-scale-end': '0.35',
          '--agy-glyph-delay': '0ms',
          '--agy-glyph-dur': '420ms',
        })}
      />
      <path
        className="agy-acp-glyph-node"
        d={`M${cx - 1.8} ${cy}H${cx + 1.8}M${cx} ${cy - 1.8}V${cy + 1.8}`}
        stroke="var(--agy-neon-secondary, currentColor)"
        strokeWidth={1.25}
        strokeLinecap="round"
        style={glyphVars({
          '--agy-glyph-dx': '12px',
          '--agy-glyph-dy': '-9px',
          '--agy-glyph-rot-start': '-45deg',
          '--agy-glyph-scale-start': '0.95',
          '--agy-glyph-scale-end': '0.35',
          '--agy-glyph-delay': '25ms',
          '--agy-glyph-dur': '425ms',
        })}
      />
      <polygon
        className="agy-acp-glyph-node"
        points={`${cx},${cy - 2} ${cx + 2},${cy} ${cx},${cy + 2} ${cx - 2},${cy}`}
        fill="none"
        stroke="var(--agy-acp-specular, currentColor)"
        strokeWidth={1.15}
        style={glyphVars({
          '--agy-glyph-dx': '11px',
          '--agy-glyph-dy': '10px',
          '--agy-glyph-rot-start': '35deg',
          '--agy-glyph-scale-start': '0.9',
          '--agy-glyph-scale-end': '0.35',
          '--agy-glyph-delay': '45ms',
          '--agy-glyph-dur': '425ms',
        })}
      />
      <path
        className="agy-acp-glyph-node"
        d={`M${cx - 1.6} ${cy}H${cx + 1.6}M${cx} ${cy - 1.6}V${cy + 1.6}`}
        stroke="var(--agy-neon-primary, currentColor)"
        strokeWidth={1.2}
        strokeLinecap="round"
        style={glyphVars({
          '--agy-glyph-dx': '-11px',
          '--agy-glyph-dy': '9px',
          '--agy-glyph-rot-start': '40deg',
          '--agy-glyph-scale-start': '0.9',
          '--agy-glyph-scale-end': '0.35',
          '--agy-glyph-delay': '35ms',
          '--agy-glyph-dur': '420ms',
        })}
      />
      <circle
        className="agy-acp-glyph-node"
        cx={cx}
        cy={cy}
        r={1.05}
        fill="var(--agy-neon-secondary, currentColor)"
        style={glyphVars({
          '--agy-glyph-dx': '0px',
          '--agy-glyph-dy': '-12px',
          '--agy-glyph-scale-start': '0.9',
          '--agy-glyph-scale-end': '0.3',
          '--agy-glyph-delay': '55ms',
          '--agy-glyph-dur': '425ms',
        })}
      />
    </>
  )
}

function renderCornerTicks(width: number, height: number) {
  return (
    <g className="agy-acp-glyph-ticks" aria-hidden="true">
      <circle cx={3.5} cy={3.5} r={1.1} fill="var(--agy-neon-primary, currentColor)" />
      <polygon
        points={`${width - 3.5},${height - 5.2} ${width - 1.8},${height - 3.5} ${width - 3.5},${height - 1.8} ${width - 5.2},${height - 3.5}`}
        fill="var(--agy-neon-secondary, currentColor)"
      />
    </g>
  )
}

export function GlyphMark({
  engineFamily,
  size = 34,
  customThemeActive,
  staticMode,
  sessionKey,
  spinning = false,
  replayNonce = 0,
  className,
}: GlyphMarkProps) {
  const uid = useId().replace(/:/g, '')
  const mediaStatic = useSyncExternalStore(subscribeMediaStatic, getMediaStaticSnapshot)
  const effectiveStatic = staticMode || mediaStatic
  const [suppressed, setSuppressed] = useState(false)

  useEffect(() => {
    setSuppressed(false)
  }, [customThemeActive, effectiveStatic, sessionKey, engineFamily, replayNonce])

  useEffect(() => {
    if (spinning) setSuppressed(true)
  }, [spinning])

  const agySize = Math.min(MAX_MARK_PX, Math.max(24, size + 2))
  const dshWidth = Math.min(MAX_MARK_PX, Math.max(16, size))
  const dshHeight = Number(((dshWidth * 17.04) / 23.16).toFixed(2))
  const baseClass = engineFamily === 'agy-acp'
    ? 'agy-acp-glyph-mark agy-acp-hero-mark-star'
    : 'agy-acp-glyph-mark agy-acp-hero-whale'
  const svgClass = className ? `${baseClass} ${className}` : baseClass

  if (!customThemeActive) {
    return engineFamily === 'agy-acp'
      ? <GeminiAuroraIcon size={agySize} className={svgClass} />
      : <DeepSeekWhaleIcon size={dshWidth} monochrome className={svgClass} />
  }

  const converging = !effectiveStatic && !spinning && !suppressed
  const cycleKey = `${engineFamily}:${sessionKey ?? ''}:${replayNonce}`
  const endpointClass = converging
    ? 'agy-acp-glyph-endpoint agy-acp-glyph-converging'
    : 'agy-acp-glyph-endpoint'
  const latticeClass = converging
    ? 'agy-acp-glyph-lattice agy-acp-glyph-converging'
    : 'agy-acp-glyph-lattice'
  const glintClass = converging
    ? 'agy-acp-glyph-glint agy-acp-glyph-converging'
    : 'agy-acp-glyph-glint'

  const clipId = `agy-glyph-clip-${uid}`
  const blueId = `agy-glyph-blue-${uid}`
  const redId = `agy-glyph-red-${uid}`
  const goldId = `agy-glyph-gold-${uid}`
  const greenId = `agy-glyph-green-${uid}`
  const glintId = `agy-glyph-glint-${uid}`

  if (engineFamily === 'agy-acp') {
    const vbSize = 36
    const scale = vbSize / 192
    return (
      <svg
        width={agySize}
        height={agySize}
        viewBox={`0 0 ${vbSize} ${vbSize}`}
        fill="none"
        className={svgClass}
        data-spinning={spinning ? 'true' : undefined}
        aria-hidden="true"
      >
        <defs>
          <clipPath id={clipId}>
            <path d={GEMINI_SPARKLE_PATH} />
          </clipPath>
          <radialGradient id={blueId} cx="74%" cy="54%" r="62%" fx="74%" fy="54%">
            <stop offset="0%" stopColor="#3186FF" />
            <stop offset="68%" stopColor="#4285F4" />
            <stop offset="100%" stopColor="#5E9BFF" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={redId} cx="52%" cy="18%" r="48%" fx="52%" fy="18%">
            <stop offset="0%" stopColor="#FF3B30" />
            <stop offset="56%" stopColor="#EA4335" stopOpacity="0.92" />
            <stop offset="100%" stopColor="#EA4335" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={goldId} cx="19%" cy="49%" r="46%" fx="19%" fy="49%">
            <stop offset="0%" stopColor="#FFBA00" />
            <stop offset="58%" stopColor="#FBBC04" stopOpacity="0.95" />
            <stop offset="100%" stopColor="#FBBC04" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={greenId} cx="46%" cy="84%" r="48%" fx="46%" fy="84%">
            <stop offset="0%" stopColor="#00C16A" />
            <stop offset="58%" stopColor="#34A853" stopOpacity="0.92" />
            <stop offset="100%" stopColor="#34A853" stopOpacity="0" />
          </radialGradient>
          {!effectiveStatic && (
            <linearGradient id={glintId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="var(--agy-acp-specular, currentColor)" stopOpacity="0" />
              <stop offset="50%" stopColor="var(--agy-acp-specular, currentColor)" stopOpacity="0.82" />
              <stop offset="100%" stopColor="var(--agy-acp-specular, currentColor)" stopOpacity="0" />
            </linearGradient>
          )}
        </defs>
        <g
          key={converging ? `ep-${cycleKey}` : 'ep-rest'}
          className={endpointClass}
          style={converging ? glyphVars({
            '--agy-glyph-op-start': '0.18',
            '--agy-glyph-op-mid': '1',
            '--agy-glyph-op-end': '1',
            '--agy-glyph-scale-start': '0.76',
            '--agy-glyph-scale-mid': '1.04',
            '--agy-glyph-scale-end': '1',
            '--agy-glyph-rot-start': '-12deg',
            '--agy-glyph-dur': '480ms',
          }) : undefined}
        >
          <g transform={`scale(${scale})`} clipPath={`url(#${clipId})`}>
            <rect width="192" height="192" fill="#3186FF" />
            <rect width="192" height="192" fill={`url(#${blueId})`} />
            <rect width="192" height="192" fill={`url(#${greenId})`} />
            <rect width="192" height="192" fill={`url(#${goldId})`} />
            <rect width="192" height="192" fill={`url(#${redId})`} />
          </g>
        </g>
        {effectiveStatic ? (
          renderCornerTicks(vbSize, vbSize)
        ) : (
          <>
            <g key={converging ? `lat-${cycleKey}` : 'lat-rest'} className={latticeClass}>
              {renderLatticeNodes(18, 18)}
            </g>
            <g
              key={converging ? `gl-${cycleKey}` : 'gl-rest'}
              className={glintClass}
              style={converging ? glyphVars({
                '--agy-glyph-dx': '-7px',
                '--agy-glyph-dy': '-7px',
                '--agy-glyph-dx-end': '7px',
                '--agy-glyph-dy-end': '7px',
                '--agy-glyph-op-start': '0',
                '--agy-glyph-op-mid': '0.9',
                '--agy-glyph-op-end': '0',
                '--agy-glyph-scale-start': '0.85',
                '--agy-glyph-scale-mid': '1.02',
                '--agy-glyph-scale-end': '0.9',
                '--agy-glyph-delay': '160ms',
                '--agy-glyph-dur': '320ms',
              }) : undefined}
            >
              <g transform={`scale(${scale})`} clipPath={`url(#${clipId})`}>
                <polygon points="36,0 112,0 192,80 192,156" fill={`url(#${glintId})`} />
              </g>
            </g>
          </>
        )}
      </svg>
    )
  }

  const vbWidth = 34
  const vbHeight = 25.02
  const whaleScale = vbWidth / 23.16
  return (
    <svg
      width={dshWidth}
      height={dshHeight}
      viewBox={`0 0 ${vbWidth} ${vbHeight}`}
      fill="none"
      className={svgClass}
      aria-hidden="true"
    >
      <defs>
        <clipPath id={clipId}>
          <path d={DEEPSEEK_WHALE_PATH} />
        </clipPath>
        {!effectiveStatic && (
          <linearGradient id={glintId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="var(--agy-acp-specular, currentColor)" stopOpacity="0" />
            <stop offset="50%" stopColor="var(--agy-acp-specular, currentColor)" stopOpacity="0.72" />
            <stop offset="100%" stopColor="var(--agy-acp-specular, currentColor)" stopOpacity="0" />
          </linearGradient>
        )}
      </defs>
      <g
        key={converging ? `ep-${cycleKey}` : 'ep-rest'}
        className={endpointClass}
        style={converging ? glyphVars({
          '--agy-glyph-op-start': '0.2',
          '--agy-glyph-op-mid': '1',
          '--agy-glyph-op-end': '1',
          '--agy-glyph-scale-start': '0.82',
          '--agy-glyph-scale-mid': '1.03',
          '--agy-glyph-scale-end': '1',
          '--agy-glyph-dur': '480ms',
        }) : undefined}
      >
        <g transform={`scale(${whaleScale})`}>
          <path d={DEEPSEEK_WHALE_PATH} fill="currentColor" />
        </g>
      </g>
      {effectiveStatic ? (
        renderCornerTicks(vbWidth, vbHeight)
      ) : (
        <>
          <g key={converging ? `lat-${cycleKey}` : 'lat-rest'} className={latticeClass}>
            {renderLatticeNodes(16.5, 12.5)}
          </g>
          <g
            key={converging ? `gl-${cycleKey}` : 'gl-rest'}
            className={glintClass}
            style={converging ? glyphVars({
              '--agy-glyph-dx': '-6px',
              '--agy-glyph-dy': '-4px',
              '--agy-glyph-dx-end': '6px',
              '--agy-glyph-dy-end': '4px',
              '--agy-glyph-op-start': '0',
              '--agy-glyph-op-mid': '0.82',
              '--agy-glyph-op-end': '0',
              '--agy-glyph-scale-start': '0.88',
              '--agy-glyph-scale-mid': '1.02',
              '--agy-glyph-scale-end': '0.92',
              '--agy-glyph-delay': '160ms',
              '--agy-glyph-dur': '320ms',
            }) : undefined}
          >
            <g transform={`scale(${whaleScale})`} clipPath={`url(#${clipId})`}>
              <polygon points="4,0 13,0 23.16,10 23.16,17.04" fill={`url(#${glintId})`} />
            </g>
          </g>
        </>
      )}
    </svg>
  )
}
