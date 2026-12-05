import { useId, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import { THEME_IDS } from '../../../shared/constants.js'
import type { AgyTranslate } from '../../messages.js'
import { DeepSeekWhaleIcon, GeminiAuroraIcon } from '../brand-marks/BrandIcons.js'
import type { ThemeController } from './controller.js'

interface ThemePickerProps {
  themes: ThemeController
  useDocumentPortal: GlobalStandardProps['useDocumentPortal']
  t: AgyTranslate
}

function ChevronDownIcon() {
  return <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.2 3.6 5 6.4l2.8-2.8" />
  </svg>
}

export function ThemePicker({ themes, useDocumentPortal, t }: ThemePickerProps) {
  const state = useSyncExternalStore(themes.subscribe, themes.getSnapshot)
  const Portal = useDocumentPortal()
  const panel = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()
  const [open, setOpen] = useState(false)
  if (!state.available || !state.config) return null
  const isAgy = state.family === 'agy-acp'
  const heading = t(isAgy ? 'theme.headingAgy' : 'theme.headingDsh')
  const label = t('theme.choose', { theme: t(`theme.${state.active}`) })

  function anchor(event: MouseEvent<HTMLButtonElement>) {
    const node = panel.current
    if (!node) return
    const rect = event.currentTarget.getBoundingClientRect()
    const { clientWidth, clientHeight } = event.currentTarget.ownerDocument.documentElement
    const below = clientHeight - rect.bottom
    const above = rect.top
    const flip = below < 250 && above > below
    node.style.left = `${Math.max(8, Math.min(rect.left, clientWidth - 246))}px`
    node.style.top = flip ? 'auto' : `${rect.bottom + 6}px`
    node.style.bottom = flip ? `${clientHeight - rect.top + 6}px` : 'auto'
    node.style.maxHeight = `${Math.max(0, (flip ? above : below) - 14)}px`
  }

  return <>
    <button
      type="button"
      className="agy-acp-theme-trigger"
      ref={trigger}
      popoverTarget={id}
      aria-controls={id}
      aria-expanded={open}
      aria-label={label}
      title={label}
      onClick={anchor}
    >
      <span className="agy-acp-theme-swatch" data-theme={state.active} aria-hidden="true" />
      <span className="agy-acp-theme-short">{t(`short.${state.active}`)}</span>
      <ChevronDownIcon />
    </button>
    <Portal>
      <div
        ref={panel}
        id={id}
        popover="auto"
        className="agy-acp-theme-popover"
        role="group"
        aria-label={heading}
        onToggle={(e) => {
          const isOpen = (e as unknown as { newState?: string }).newState === 'open'
          setOpen(isOpen)
          if (isOpen) {
            queueMicrotask(() => {
              const pressed = panel.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
              pressed?.focus({ preventScroll: true })
            })
          }
        }}
      >
        <div className="agy-acp-theme-heading">
          {isAgy ? <GeminiAuroraIcon size={13} /> : <DeepSeekWhaleIcon size={15} />}
          <span>{heading}</span>
        </div>
        {THEME_IDS.map(preset => (
          <button key={preset} type="button" className="agy-acp-theme-option" aria-pressed={state.active === preset}
            disabled={state.saving} onClick={() => {
              void themes.choose(preset)
              panel.current?.hidePopover()
              trigger.current?.focus({ preventScroll: true })
            }}>
            <span className="agy-acp-theme-swatch" data-theme={preset} aria-hidden="true" />
            <span>{t(`theme.${preset}`)}</span>
            {state.active === preset && <span className="agy-acp-theme-check" aria-hidden="true">✓</span>}
          </button>
        ))}
        <div className="agy-acp-theme-foot">{t('theme.perEngineHint')}</div>
      </div>
    </Portal>
  </>
}
