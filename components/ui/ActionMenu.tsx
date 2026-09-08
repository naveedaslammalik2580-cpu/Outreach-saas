'use client'

/**
 * A keyboard-accessible "More actions" menu.
 *
 * Keeps optional, secondary operations out of the way so the primary outreach
 * action stays obvious. Closes on Escape, on outside click, and after a choice;
 * focus returns to the trigger.
 */
import { useEffect, useId, useRef, useState } from 'react'

export interface ActionMenuItem {
  label: string
  onSelect: () => void
  /** Renders in the danger colour and is separated from the rest. */
  destructive?: boolean
  disabled?: boolean
  /** Shown as a tooltip and announced when the item is unavailable. */
  hint?: string
}

interface Props {
  items: ActionMenuItem[]
  /** Accessible name, e.g. "More actions for Nadia Okafor". */
  label: string
  size?: 'sm' | 'md'
}

export function ActionMenu({ items, label, size = 'sm' }: Props) {
  const [open, setOpen] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuId = useId()

  useEffect(() => {
    if (!open) return

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    const onPointerDown = (event: MouseEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) setOpen(false)
    }

    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onPointerDown)
    }
  }, [open])

  const trigger =
    size === 'sm'
      ? 'px-2.5 py-1.5 text-xs min-h-[32px]'
      : 'px-3 py-2 text-sm min-h-[40px]'

  return (
    <div ref={wrapperRef} className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((v) => !v)}
        className={`rounded-lg border border-[rgba(255,255,255,0.12)] text-muted hover:text-[#f0f0f8] hover:bg-bg3 transition-colors ${trigger}`}
      >
        More <span aria-hidden="true">▾</span>
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={label}
          className="absolute right-0 z-30 mt-1 min-w-[200px] rounded-lg border border-[rgba(255,255,255,0.12)] bg-[#18181f] py-1 shadow-xl"
        >
          {items.map((item, index) => {
            const previous = items[index - 1]
            const needsDivider = item.destructive && previous && !previous.destructive
            return (
              <div key={item.label}>
                {needsDivider && (
                  <div className="my-1 border-t border-[rgba(255,255,255,0.08)]" aria-hidden="true" />
                )}
                <button
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  title={item.hint}
                  onClick={() => {
                    setOpen(false)
                    triggerRef.current?.focus()
                    item.onSelect()
                  }}
                  className={`block w-full px-3 py-2 text-left text-xs transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                    item.destructive
                      ? 'text-danger hover:bg-[rgba(239,68,68,0.1)]'
                      : 'text-[#f0f0f8] hover:bg-bg3'
                  }`}
                >
                  {item.label}
                  {item.disabled && item.hint && (
                    <span className="block text-[10px] text-muted mt-0.5">{item.hint}</span>
                  )}
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
