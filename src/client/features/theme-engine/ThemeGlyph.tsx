/**
 * Theme-engine glyph: a half-filled contrast orb with a sparkle. Geometry only —
 * strokes follow `currentColor`, the lit half carries the Antigravity gradient.
 *
 * @module client/features/theme-engine/ThemeGlyph
 */
import { useId } from 'react'

export function ThemeGlyph({ size = 16 }: { size?: number; active?: boolean }) {
  const s = size || 16
  // A per-instance gradient id keeps multiple tab/header glyphs from sharing one
  // <defs> node and repainting the wrong instance.
  const gradientId = `agy-acp-theme-orbit-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  return (
    <svg className="agy-acp-theme-glyph" width={s} height={s} viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={gradientId} x1="3" y1="4" x2="12" y2="14" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3B82F6" />
          <stop offset="55%" stopColor="#8B5CF6" />
          <stop offset="100%" stopColor="#D97757" />
        </linearGradient>
      </defs>
      <circle cx="6.5" cy="9" r="5" stroke="currentColor" strokeWidth="1.4" />
      <path d="M6.5 4a5 5 0 0 1 0 10z" fill={`url(#${gradientId})`} />
      <path d="M12.6 1l.62 1.58L14.8 3.2l-1.58.62-.62 1.58-.62-1.58L10.4 3.2l1.58-.62z" fill="currentColor" />
    </svg>
  )
}
