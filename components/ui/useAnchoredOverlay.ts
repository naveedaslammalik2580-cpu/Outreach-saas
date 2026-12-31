'use client'

import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { usePathname } from 'next/navigation'

// A single transient overlay is active. Modals dismiss it before taking focus.
export const OVERLAY_OPEN = 'outreach:overlay-open'

export function useAnchoredOverlay(width: number) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [style, setStyle] = useState<CSSProperties>({ visibility: 'hidden' })
  const pathname = usePathname()
  const close = useCallback(() => {
    setOpen(false)
    triggerRef.current?.focus({ preventScroll: true })
  }, [])
  const show = useCallback(() => {
    document.dispatchEvent(new Event(OVERLAY_OPEN))
    setStyle({ visibility: 'hidden' })
    setOpen(true)
  }, [])

  const [previousPath, setPreviousPath] = useState(pathname)
  if (previousPath !== pathname) {
    setPreviousPath(pathname)
    setOpen(false)
  }
  useLayoutEffect(() => {
    if (!open) return
    const trigger = triggerRef.current
    const panel = panelRef.current
    if (!trigger || !panel) return
    const position = () => {
      const rect = trigger.getBoundingClientRect()
      const viewport = window.visualViewport
      const vw = viewport?.width ?? window.innerWidth
      const vh = viewport?.height ?? window.innerHeight
      const x = viewport?.offsetLeft ?? 0
      const y = viewport?.offsetTop ?? 0
      if (rect.bottom < y || rect.top > y + vh || rect.right < x || rect.left > x + vw) { setOpen(false); return }
      const gap = 8
      const w = Math.min(width, vw - gap * 2)
      const below = y + vh - rect.bottom - gap * 2
      const above = rect.top - y - gap * 2
      const desired = Math.min(panel.scrollHeight, vh * .7)
      const goesAbove = below < desired && above > below
      const maxHeight = Math.max(0, Math.min(vh * .7, goesAbove ? above : below))
      const height = Math.min(panel.scrollHeight, maxHeight)
      setStyle({ position: 'fixed', width: w, maxHeight,
        zIndex: trigger.closest('[aria-modal="true"]') ? 'var(--overlay-modal-menu)' : undefined,
        left: Math.max(x + gap, Math.min(rect.right - w, x + vw - w - gap)),
        top: Math.max(y + gap, goesAbove ? rect.top - height - gap : rect.bottom + gap),
      })
    }
    position()
    const focusFrame = window.requestAnimationFrame(() => panel.focus({ preventScroll: true }))
    const outside = (event: PointerEvent) => {
      if (!panel.contains(event.target as Node) && !trigger.contains(event.target as Node)) close()
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
    }
    const focus = (event: FocusEvent) => {
      if (!panel.contains(event.target as Node) && !trigger.contains(event.target as Node)) setOpen(false)
    }
    const observer = new ResizeObserver(position)
    observer.observe(panel)
    document.addEventListener(OVERLAY_OPEN, close)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', key)
    document.addEventListener('focusin', focus)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    window.visualViewport?.addEventListener('resize', position)
    window.visualViewport?.addEventListener('scroll', position)
    return () => {
      window.cancelAnimationFrame(focusFrame)
      observer.disconnect()
      document.removeEventListener(OVERLAY_OPEN, close)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', key)
      document.removeEventListener('focusin', focus)
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
      window.visualViewport?.removeEventListener('resize', position)
      window.visualViewport?.removeEventListener('scroll', position)
    }
  }, [open, width, close])
  return { open, show, close, triggerRef, panelRef, style }
}
