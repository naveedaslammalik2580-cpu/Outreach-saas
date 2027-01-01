'use client'

import { useEffect, useRef } from 'react'

interface Props<T extends string> {
  label: string
  tabs: readonly { id: T; label: string }[]
  active: T
  onSelect: (id: T) => void
}

// Manual activation keeps keyboard navigation from fetching every panel on the way.
export function TabStrip<T extends string>({ label, tabs, active, onSelect }: Props<T>) {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const container = list.current
    const selected = container?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!container || !selected || container.scrollWidth <= container.clientWidth) return
    const bounds = container.getBoundingClientRect()
    const item = selected.getBoundingClientRect()
    if (item.left < bounds.left || item.right > bounds.right) {
      container.scrollLeft += item.left - bounds.left - (bounds.width - item.width) / 2
    }
  }, [active])

  return (
    <div ref={list} role="tablist" aria-label={label}
      className="flex min-w-0 max-w-full gap-1 overflow-x-auto rounded-xl border border-border bg-bg2 p-1 shadow-sm">
      {tabs.map(({ id, label }, index) => (
        <button key={id} type="button" role="tab" id={'tab-' + id}
          aria-selected={active === id} aria-controls={'tabpanel-' + id}
          tabIndex={active === id ? 0 : -1}
          onClick={() => onSelect(id)}
          onKeyDown={event => {
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
              : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
              : event.key === 'ArrowRight' ? (index + 1) % tabs.length : null
            if (next === null) return
            event.preventDefault()
            list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
          }}
          className={'min-h-10 whitespace-nowrap rounded-lg px-3 text-sm transition-colors focus-visible:outline-offset-[-2px] sm:px-4 ' +
            (active === id ? 'bg-[#efecff] font-semibold text-accent' : 'font-medium text-muted hover:bg-bg3 hover:text-ink')}>
          {label}
        </button>
      ))}
    </div>
  )
}
