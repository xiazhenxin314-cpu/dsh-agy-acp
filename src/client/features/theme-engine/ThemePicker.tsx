import { useId, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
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
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const id = useId()
  const [open, setOpen] = useState(false)
  const activeIndex = Math.max(0, THEME_IDS.indexOf(state.active))
  const [focusedIndex, setFocusedIndex] = useState(activeIndex)

  if (!state.available || !state.config) return null
  const isAgy = state.family === 'agy-acp'
  const heading = t(isAgy ? 'theme.headingAgy' : 'theme.headingDsh')
  const label = t('theme.choose', { theme: t(`theme.${state.active}`) })

  function anchor() {
    const node = panel.current
    const btn = trigger.current
    if (!node || !btn) return
    const rect = btn.getBoundingClientRect()
    const { clientWidth, clientHeight } = btn.ownerDocument.documentElement
    const below = clientHeight - rect.bottom
    const above = rect.top
    const flip = below < 250 && above > below
    node.style.left = `${Math.max(8, Math.min(rect.left, clientWidth - 246))}px`
    node.style.top = flip ? 'auto' : `${rect.bottom + 6}px`
    node.style.bottom = flip ? `${clientHeight - rect.top + 6}px` : 'auto'
    node.style.maxHeight = `${Math.max(0, (flip ? above : below) - 14)}px`
  }

  function focusOption(index: number) {
    const clamped = (index + THEME_IDS.length) % THEME_IDS.length
    setFocusedIndex(clamped)
    optionRefs.current[clamped]?.focus({ preventScroll: true })
  }

  function handleTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      anchor()
      panel.current?.showPopover?.()
    }
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const current = Math.max(0, focusedIndex)
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        focusOption(current + 1)
        break
      case 'ArrowUp':
        event.preventDefault()
        focusOption(current - 1)
        break
      case 'Home':
        event.preventDefault()
        focusOption(0)
        break
      case 'End':
        event.preventDefault()
        focusOption(THEME_IDS.length - 1)
        break
      case 'Escape':
        event.preventDefault()
        panel.current?.hidePopover?.()
        trigger.current?.focus({ preventScroll: true })
        break
      case 'Tab':
        event.preventDefault()
        panel.current?.hidePopover?.()
        trigger.current?.focus({ preventScroll: true })
        break
    }
  }

  return <>
    <button
      type="button"
      className="agy-acp-theme-trigger"
      ref={trigger}
      popoverTarget={id}
      aria-haspopup="menu"
      aria-controls={id}
      aria-expanded={open}
      aria-label={label}
      title={label}
      onClick={() => anchor()}
      onKeyDown={handleTriggerKeyDown}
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
        role="menu"
        aria-label={heading}
        onKeyDown={handleMenuKeyDown}
        onToggle={(e) => {
          const isOpen = (e as unknown as { newState?: string }).newState === 'open'
          setOpen(isOpen)
          if (isOpen) {
            const targetIdx = Math.max(0, THEME_IDS.indexOf(state.active))
            setFocusedIndex(targetIdx)
            queueMicrotask(() => {
              optionRefs.current[targetIdx]?.focus({ preventScroll: true })
            })
          } else {
            const doc = panel.current?.ownerDocument
            const activeEl = doc?.activeElement
            if (
              panel.current
              && (!activeEl || activeEl === doc?.body || activeEl === doc?.documentElement || panel.current.contains(activeEl))
            ) {
              trigger.current?.focus({ preventScroll: true })
            }
          }
        }}
      >
        <div className="agy-acp-theme-heading" role="presentation">
          {isAgy ? <GeminiAuroraIcon size={13} /> : <DeepSeekWhaleIcon size={15} />}
          <span>{heading}</span>
        </div>
        {THEME_IDS.map((preset, index) => {
          const checked = state.active === preset
          return (
            <button
              key={preset}
              ref={el => { optionRefs.current[index] = el }}
              type="button"
              role="menuitemradio"
              aria-checked={checked}
              tabIndex={index === focusedIndex ? 0 : -1}
              className="agy-acp-theme-option"
              disabled={state.saving}
              onFocus={() => setFocusedIndex(index)}
              onClick={() => {
                void themes.choose(preset)
                panel.current?.hidePopover?.()
                trigger.current?.focus({ preventScroll: true })
              }}
            >
              <span className="agy-acp-theme-swatch" data-theme={preset} aria-hidden="true" />
              <span>{t(`theme.${preset}`)}</span>
              {checked && <span className="agy-acp-theme-check" aria-hidden="true">✓</span>}
            </button>
          )
        })}
        <div className="agy-acp-theme-foot" role="presentation">{t('theme.perEngineHint')}</div>
      </div>
    </Portal>
  </>
}
