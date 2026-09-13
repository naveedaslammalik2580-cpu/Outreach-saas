'use client'

/**
 * A keyboard-accessible "More actions" menu.
 *
 * Keeps optional, secondary operations out of the way so the primary outreach
 * action stays obvious. Closes on Escape, on outside click, and after a choice;
 * focus returns to the trigger.
 */
import { useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useAnchoredOverlay } from './useAnchoredOverlay'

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
  const { open, show, close, triggerRef, panelRef, style } = useAnchoredOverlay(224)
  const menuId = useId()
  const initialEnd = useRef(false)
  function focusItem(last = false) {
    const nodes = panelRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
    nodes?.[last ? nodes.length - 1 : 0]?.focus()
  }

  const trigger =
    size === 'sm'
      ? 'px-2.5 py-1.5 text-xs min-h-[32px]'
      : 'px-3 py-2 text-sm min-h-[40px]'

  return (
    <div className="relative inline-block"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        // Portal events still bubble through React's tree. Do not activate a row.
        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
      }}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => { initialEnd.current = false; if (open) close(); else show() }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            initialEnd.current = event.key === 'ArrowUp'
            if (open) focusItem(initialEnd.current); else show()
          }
        }}
        className={`rounded-lg border border-border text-muted hover:text-ink hover:bg-bg3 transition-colors ${trigger}`}
      >
        More <span aria-hidden="true">▾</span>
      </button>

      {open && createPortal(
        <div
          data-transient-overlay
          ref={panelRef}
          style={style}
          tabIndex={-1}
          onFocus={(event) => { if (event.target === event.currentTarget) focusItem(initialEnd.current) }}
          onKeyDown={(event) => {
            const nodes = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
            const index = nodes.indexOf(document.activeElement as HTMLButtonElement)
            let next = index
            if (event.key === 'ArrowDown') next = (index + 1) % nodes.length
            else if (event.key === 'ArrowUp') next = (index - 1 + nodes.length) % nodes.length
            else if (event.key === 'Home') next = 0
            else if (event.key === 'End') next = nodes.length - 1
            else if (event.key === 'Tab') { close(); return }
            else return
            event.preventDefault()
            nodes[next]?.focus()
          }}
          id={menuId}
          role="menu"
          aria-label={label}
          className="z-menu overflow-y-auto rounded-lg border border-border bg-bg2 py-1 shadow-xl"
        >
          {items.map((item, index) => {
            const previous = items[index - 1]
            const needsDivider = item.destructive && previous && !previous.destructive
            return (
              <div key={item.label}>
                {needsDivider && (
                  <div className="my-1 border-t border-border" aria-hidden="true" />
                )}
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  disabled={item.disabled}
                  title={item.hint}
                  onClick={() => {
                    close()
                    item.onSelect()
                  }}
                  className={`block w-full focus-visible:outline-offset-[-2px] focus-visible:bg-bg3 px-3 py-2 text-left text-xs transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                    item.destructive
                      ? 'text-danger hover:bg-[rgba(239,68,68,0.1)]'
                      : 'text-ink hover:bg-bg3'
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
        </div>, document.body
      )}
    </div>
  )
}
