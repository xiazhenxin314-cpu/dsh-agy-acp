/**
 * React-state-driven drag-handle reordering controller using Pointer Events.
 * Never mutates React-managed DOM order directly (no `insertBefore`); instead
 * renders a floating Drag Overlay and emits live preview order callbacks so
 * React reconciles the list and animates sibling reflow via FLIP.
 *
 * @module client/features/bridge-settings/drag-reorder
 */
export interface StartHandleDragOptions {
  readonly pointerEvent: {
    readonly button: number
    readonly pointerId?: number
    readonly pointerType: string
    readonly clientX: number
    readonly clientY: number
    preventDefault: () => void
  }
  readonly itemId: string
  readonly initialIds: readonly string[]
  readonly listEl: HTMLDivElement | null
  readonly getRowEl: (id: string) => HTMLDivElement | undefined
  readonly onPreviewOrder: (orderedIds: readonly string[]) => void
  readonly onCommitOrder: (orderedIds: readonly string[]) => void
  readonly onEnd: () => void
}

export function isDragMotionReduced(): boolean {
  if (typeof document !== 'undefined' && document.documentElement?.getAttribute?.('data-agy-static') === 'true') {
    return true
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }
  return false
}

export function startHandleDragReorder({
  pointerEvent,
  itemId,
  initialIds,
  listEl,
  getRowEl,
  onPreviewOrder,
  onCommitOrder,
  onEnd,
}: StartHandleDragOptions): (() => void) | null {
  if (pointerEvent.button !== 0 && pointerEvent.pointerType === 'mouse') return null
  if (typeof window === 'undefined' || typeof document === 'undefined') return null
  if (typeof window.addEventListener !== 'function') return null
  const rowEl = getRowEl(itemId)
  if (!listEl || !rowEl) return null

  pointerEvent.preventDefault()

  const activePointerId = pointerEvent.pointerId
  const reducedMotion = isDragMotionReduced()
  const rect = rowEl.getBoundingClientRect()
  const offsetY = pointerEvent.clientY - rect.top
  const offsetX = pointerEvent.clientX - rect.left

  const overlay = rowEl.cloneNode(true) as HTMLDivElement
  overlay.removeAttribute('data-drag-placeholder')
  overlay.classList.add('agy-acp-context-drag-overlay')
  overlay.style.width = `${rect.width}px`
  overlay.style.height = `${rect.height}px`
  overlay.style.left = `${rect.left}px`
  overlay.style.top = `${rect.top}px`
  overlay.style.transform = reducedMotion ? 'none' : 'scale(1.015)'
  const overlayHost = listEl.closest?.('.agy-acp-settings') ?? document.body
  overlayHost.appendChild(overlay)

  const prevBodyCursor = document.body.style.cursor
  document.body.style.cursor = 'grabbing'

  let latestIds: readonly string[] = [...initialIds]
  let settled = false
  let cancelled = false
  let settleTimer: ReturnType<typeof setTimeout> | null = null

  const removeListeners = () => {
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('pointercancel', onCancel)
    window.removeEventListener('blur', onCancel)
  }

  const cleanupNow = () => {
    if (settleTimer !== null) {
      clearTimeout(settleTimer)
      settleTimer = null
    }
    removeListeners()
    overlay.remove()
    document.body.style.cursor = prevBodyCursor
  }

  const onPointerMove = (moveEv: globalThis.PointerEvent) => {
    if (settled || cancelled) return
    if (activePointerId !== undefined && moveEv.pointerId !== activePointerId) return

    const top = moveEv.clientY - offsetY
    const left = rect.left + (moveEv.clientX - offsetX - rect.left) * 0.12
    overlay.style.top = `${top}px`
    overlay.style.left = `${left}px`

    const centerY = top + rect.height / 2
    const currentIdx = latestIds.indexOf(itemId)
    if (currentIdx < 0) return

    for (let i = 0; i < latestIds.length; i += 1) {
      const targetId = latestIds[i]
      if (!targetId || targetId === itemId) continue
      const targetEl = getRowEl(targetId)
      if (!targetEl) continue
      const r = targetEl.getBoundingClientRect()
      const mid = r.top + r.height / 2
      if ((i < currentIdx && centerY < mid) || (i > currentIdx && centerY > mid)) {
        const nextIds = [...latestIds]
        nextIds.splice(currentIdx, 1)
        nextIds.splice(i, 0, itemId)
        latestIds = nextIds
        onPreviewOrder(nextIds)
        break
      }
    }
  }

  const finalizeCommit = () => {
    if (cancelled) return
    cleanupNow()
    onEnd()
    const changed = latestIds.length === initialIds.length
      && latestIds.some((id, idx) => initialIds[idx] !== id)
    if (changed) onCommitOrder(latestIds)
  }

  const onPointerUp = (upEv: globalThis.PointerEvent) => {
    if (settled || cancelled) return
    if (activePointerId !== undefined && upEv.pointerId !== activePointerId) return
    settled = true
    removeListeners()
    document.body.style.cursor = prevBodyCursor

    if (reducedMotion) {
      finalizeCommit()
      return
    }

    const currentRow = getRowEl(itemId)
    if (currentRow) {
      const finalRect = currentRow.getBoundingClientRect()
      overlay.style.transition = 'top 170ms cubic-bezier(0.22, 1, 0.36, 1), left 170ms ease-out, transform 170ms ease-out, box-shadow 170ms ease-out'
      overlay.style.top = `${finalRect.top}px`
      overlay.style.left = `${finalRect.left}px`
      overlay.style.transform = 'scale(1)'
    }
    settleTimer = setTimeout(finalizeCommit, 175)
  }

  const onCancel = () => {
    if (cancelled) return
    cancelled = true
    settled = true
    cleanupNow()
    onEnd()
  }

  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onCancel)
  window.addEventListener('blur', onCancel)

  return onCancel
}
