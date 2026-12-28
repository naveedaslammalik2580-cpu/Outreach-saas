'use client'

import { createPortal } from 'react-dom'
import { OVERLAY_OPEN } from './useAnchoredOverlay'
import { useEffect, useId, useRef } from 'react'

interface ModalProps {
  isOpen: boolean
  onClose: () => void
  title: string
  children: React.ReactNode
  size?: 'sm' | 'md' | 'lg'
  busy?: boolean
  confirmation?: boolean
}

const sizeClasses: Record<string, string> = {
  sm: 'max-w-sm',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
}

export function Modal({ isOpen, onClose, title, children, size = 'md', busy = false, confirmation = false }: ModalProps) {
  const titleId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)

  useEffect(() => { onCloseRef.current = busy ? () => {} : onClose }, [onClose, busy])

  useEffect(() => {
    if (!isOpen) return
    document.dispatchEvent(new Event(OVERLAY_OPEN))
    openerRef.current = document.activeElement as HTMLElement | null
    const dialog = dialogRef.current
    const focusable = () => Array.from(dialog?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ) ?? [])
    window.requestAnimationFrame(() => focusable()[0]?.focus())
    const onKey = (e: KeyboardEvent) => {
      const dialogs = document.querySelectorAll('[aria-modal="true"]')
      if (dialogs[dialogs.length - 1] !== dialog) return
      if (document.querySelector('[data-transient-overlay]')) return
      if (e.key === 'Escape') { e.preventDefault(); onCloseRef.current(); return }
      if (e.key !== 'Tab') return
      const nodes = focusable()
      if (nodes.length === 0) { e.preventDefault(); dialog?.focus(); return }
      const first = nodes[0]!
      const last = nodes[nodes.length - 1]!
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
      if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey)
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = previousOverflow
      openerRef.current?.focus()
    }
  }, [isOpen])

  if (!isOpen) return null

  return createPortal(
    <div className={`fixed inset-0 ${confirmation ? 'z-confirmation' : 'z-modal'} flex items-center justify-center p-4`}>
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
        onClick={busy ? undefined : onClose}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-busy={busy}
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`
          relative w-full ${sizeClasses[size]}
          bg-bg2 border border-border
          rounded-card shadow-2xl max-h-[calc(100dvh-2rem)] overflow-y-auto
        `}
      >
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-border">
          <h2 id={titleId} className="min-w-0 break-words text-lg font-semibold text-ink">{title}</h2>
          <button
            onClick={onClose}
            disabled={busy}
            aria-label="Close dialog"
            className="size-9 shrink-0 rounded-lg text-muted hover:bg-bg3 hover:text-ink transition-colors text-xl leading-none"
          >
            ×
          </button>
        </div>
        <div className="px-4 sm:px-6 py-5">{children}</div>
      </div>
    </div>, document.body
  )
}
